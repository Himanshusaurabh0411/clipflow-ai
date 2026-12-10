"""YouTube OAuth, peak-time slot engine, and scheduled uploads."""
import json
import logging
import tempfile
import threading
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import Flow
from googleapiclient.discovery import build
from googleapiclient.http import MediaFileUpload

from config import (
    CLIENT_SECRETS_FILE, GOOGLE_CLIENT_SECRETS_JSON, TOKEN_FILE,
    YOUTUBE_REDIRECT_URI, YOUTUBE_SCOPES, resolve_clip_path,
)
from database import SessionLocal
from models import AppKV, Clip, Job
from utils import iso_utc, utc_now_naive

log = logging.getLogger("clipflow.youtube")

IST = ZoneInfo("Asia/Kolkata")
PEAK_SLOTS_IST = [time(12, 30), time(18, 0), time(21, 0)]
MIN_LEAD_MINUTES = 20  # YouTube needs publishAt comfortably in the future

_upload_lock = threading.Lock()
_channel_cache: dict[str, dict[str, str | None]] = {}

_TOKEN_KV_KEY = "youtube_oauth_token"
_STATE_KV_PREFIX = "youtube_oauth_state:"


# --------------------------------------------------------------------------- DB KV helpers
def _kv_get(key: str) -> str | None:
    try:
        with SessionLocal() as db:
            row = db.get(AppKV, key)
            return row.value if row is not None else None
    except Exception as exc:
        log.warning("KV get(%s) failed: %s", key, exc)
        return None


def _kv_set(key: str, value: str) -> None:
    with SessionLocal() as db:
        row = db.get(AppKV, key)
        if row is None:
            db.add(AppKV(key=key, value=value, updated_at=utc_now_naive()))
        else:
            row.value = value
            row.updated_at = utc_now_naive()
        db.commit()


def _kv_pop(key: str) -> str | None:
    with SessionLocal() as db:
        row = db.get(AppKV, key)
        if row is None:
            return None
        val = row.value
        db.delete(row)
        db.commit()
        return val


def _save_token_json(token_json: str) -> None:
    try:
        _kv_set(_TOKEN_KV_KEY, token_json)
    except Exception as exc:
        log.warning("Failed to save token to DB: %s", exc)
    try:
        TOKEN_FILE.write_text(token_json, encoding="utf-8")
    except Exception:
        pass


def _load_token_json() -> str | None:
    val = _kv_get(_TOKEN_KV_KEY)
    if val:
        return val
    if TOKEN_FILE.exists():
        return TOKEN_FILE.read_text(encoding="utf-8")
    return None


# --------------------------------------------------------------------------- OAuth
def has_client_secrets() -> bool:
    return CLIENT_SECRETS_FILE.exists() or bool(GOOGLE_CLIENT_SECRETS_JSON)


def _new_flow() -> Flow:
    if GOOGLE_CLIENT_SECRETS_JSON:
        return Flow.from_client_config(
            json.loads(GOOGLE_CLIENT_SECRETS_JSON),
            scopes=YOUTUBE_SCOPES,
            redirect_uri=YOUTUBE_REDIRECT_URI,
        )
    if not CLIENT_SECRETS_FILE.exists():
        raise FileNotFoundError(
            f"Missing {CLIENT_SECRETS_FILE} (or GOOGLE_CLIENT_SECRETS_JSON env var)."
        )
    return Flow.from_client_secrets_file(
        str(CLIENT_SECRETS_FILE), scopes=YOUTUBE_SCOPES, redirect_uri=YOUTUBE_REDIRECT_URI
    )


def start_login() -> str:
    flow = _new_flow()
    url, state = flow.authorization_url(
        access_type="offline", prompt="consent", include_granted_scopes="true"
    )
    _kv_set(f"{_STATE_KV_PREFIX}{state}", json.dumps({"code_verifier": flow.code_verifier}))
    return url


def finish_login(state: str, authorization_response: str) -> None:
    raw_state = _kv_pop(f"{_STATE_KV_PREFIX}{state}")
    if raw_state is None:
        raise ValueError("Unknown or expired OAuth state. Start the login again.")
    saved = json.loads(raw_state)
    flow = _new_flow()
    flow.code_verifier = saved.get("code_verifier")
    flow.fetch_token(authorization_response=authorization_response)
    _save_token_json(flow.credentials.to_json())
    _channel_cache.clear()


def get_credentials() -> Credentials | None:
    raw = _load_token_json()
    if not raw:
        return None
    creds = Credentials.from_authorized_user_info(json.loads(raw), YOUTUBE_SCOPES)
    if creds.valid:
        return creds
    if creds.refresh_token:
        try:
            creds.refresh(Request())
            _save_token_json(creds.to_json())
            return creds
        except Exception as exc:
            log.warning("Token refresh failed: %s", exc)
    return None


def is_authenticated() -> bool:
    return get_credentials() is not None


def get_channel_info(creds: Credentials | None = None) -> dict[str, str | None] | None:
    """Return the authenticated channel's title and thumbnail URL, or None."""
    if creds is None:
        creds = get_credentials()
    if creds is None:
        return None
    cache_key = creds.refresh_token or creds.token or ""
    if cache_key and cache_key in _channel_cache:
        return _channel_cache[cache_key]
    try:
        youtube = build("youtube", "v3", credentials=creds, cache_discovery=False)
        resp = youtube.channels().list(part="snippet", mine=True).execute()
        items = resp.get("items") or []
        if not items:
            return None
        snippet = items[0].get("snippet", {})
        thumbs = snippet.get("thumbnails") or {}
        thumb_url = (
            (thumbs.get("medium") or {}).get("url")
            or (thumbs.get("default") or {}).get("url")
            or (thumbs.get("high") or {}).get("url")
        )
        info = {"title": snippet.get("title"), "thumbnail": thumb_url}
        if cache_key:
            _channel_cache[cache_key] = info
        return info
    except Exception as exc:
        log.warning("Failed to fetch YouTube channel info: %s", exc)
        return None


def logout() -> None:
    try:
        _kv_pop(_TOKEN_KV_KEY)
    except Exception:
        pass
    TOKEN_FILE.unlink(missing_ok=True)
    _channel_cache.clear()


# --------------------------------------------------------------------------- slot engine
def next_peak_slots(taken: set[datetime], count: int) -> list[datetime]:
    """Next `count` free 12:30 / 18:00 / 21:00 IST slots, returned as naive UTC datetimes."""
    now_ist = datetime.now(IST) + timedelta(minutes=MIN_LEAD_MINUTES)
    day = now_ist.date()
    out: list[datetime] = []
    while len(out) < count:
        for t in PEAK_SLOTS_IST:
            slot_ist = datetime.combine(day, t, tzinfo=IST)
            slot_utc = slot_ist.astimezone(timezone.utc).replace(tzinfo=None)
            if slot_ist >= now_ist and slot_utc not in taken:
                out.append(slot_utc)
                taken.add(slot_utc)
                if len(out) == count:
                    break
        day += timedelta(days=1)
    return out


def assign_peak_slots(db, clip_ids: list[int], force: bool = False) -> None:
    """Give clips without a valid future time the next free peak slots (in order)."""
    clips = db.query(Clip).filter(Clip.id.in_(clip_ids)).order_by(Clip.id).all()
    now_utc = utc_now_naive() + timedelta(minutes=MIN_LEAD_MINUTES)
    needing = [c for c in clips if force or c.scheduled_publish_at is None or c.scheduled_publish_at < now_utc]
    if not needing:
        return
    need_ids = {c.id for c in needing}
    taken = {
        row[0].replace(microsecond=0)
        for row in db.query(Clip.scheduled_publish_at)
        .filter(Clip.scheduled_publish_at.is_not(None), Clip.id.not_in(need_ids))
        .all()
    }
    for clip, slot in zip(needing, next_peak_slots(taken, len(needing))):
        clip.scheduled_publish_at = slot
    db.commit()


# --------------------------------------------------------------------------- upload
def _upload_one(creds: Credentials, clip: Clip, publish_now: bool = False) -> str:
    from blob_storage import download_to_file

    youtube = build("youtube", "v3", credentials=creds, cache_discovery=False)
    tags = [h.lstrip("#") for h in (clip.hashtags or [])]
    hashtag_line = " ".join(h if h.startswith("#") else f"#{h}" for h in (clip.hashtags or []))
    description = f"{clip.description.strip()}\n\n{hashtag_line}".strip()
    if "#shorts" not in description.lower():
        description += " #Shorts"

    status_body: dict = {"selfDeclaredMadeForKids": False}
    if publish_now:
        status_body["privacyStatus"] = "public"
    else:
        status_body["privacyStatus"] = "private"
        status_body["publishAt"] = iso_utc(clip.scheduled_publish_at)

    body = {
        "snippet": {
            "title": clip.title[:100],
            "description": description[:4900],
            "tags": tags,
            "categoryId": "22",
        },
        "status": status_body,
    }

    tmp_file: Path | None = None
    if clip.output_path and clip.output_path.startswith(("http://", "https://")):
        tmp_dir = Path(tempfile.gettempdir())
        tmp_file = tmp_dir / f"yt_upload_{clip.id}.mp4"
        download_to_file(clip.output_path, tmp_file)
        local_path = tmp_file
    else:
        resolved = resolve_clip_path(clip.output_path)
        if resolved is None or not resolved.exists():
            raise RuntimeError("Rendered clip file is missing.")
        local_path = resolved

    try:
        media = MediaFileUpload(
            str(local_path), mimetype="video/mp4",
            chunksize=8 * 1024 * 1024, resumable=True,
        )
        request = youtube.videos().insert(part="snippet,status", body=body, media_body=media)
        response = None
        while response is None:
            _status, response = request.next_chunk()
        return response["id"]
    finally:
        if tmp_file is not None:
            tmp_file.unlink(missing_ok=True)


def schedule_clips(clip_ids: list[int], publish_now: bool = False) -> None:
    """Upload clips to YouTube (scheduled private+publishAt, or immediate public). Runs in background thread."""
    with _upload_lock:
        creds = get_credentials()
        for clip_id in clip_ids:
            with SessionLocal() as db:
                clip = db.get(Clip, clip_id)
                if clip is None or clip.upload_status in ("scheduled", "uploaded"):
                    continue
                job = db.get(Job, clip.job_id)
                try:
                    if creds is None:
                        raise RuntimeError("YouTube is not connected.")
                    if not clip.output_path:
                        raise RuntimeError("Clip has not been rendered.")
                    if not publish_now:
                        assign_peak_slots(db, [clip_id])
                        db.refresh(clip)
                    else:
                        clip.scheduled_publish_at = utc_now_naive()
                    clip.youtube_video_id = _upload_one(creds, clip, publish_now=publish_now)
                    clip.upload_status = "uploaded" if publish_now else "scheduled"
                    db.commit()
                except Exception as exc:
                    log.exception("Upload failed for clip %s", clip_id)
                    clip.upload_status = "failed"
                    if job is not None:
                        job.error_message = f"Upload failed for clip {clip_id}: {str(exc)[:500]}"
                    db.commit()
