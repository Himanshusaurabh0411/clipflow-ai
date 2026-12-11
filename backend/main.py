import logging
import re
import secrets
import shutil
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import (
    BackgroundTasks, Body, Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from sqlalchemy.orm import Session

import youtube_service as yt
from blob_storage import delete_urls
from config import (
    CLIPS_DIR, CORS_ORIGINS, FRONTEND_URL, INTERNAL_JOB_SECRET, ON_VERCEL,
    RAW_DIR, SUBS_DIR, TRANSCRIPTS_DIR, YOUTUBE_REDIRECT_URI, resolve_clip_path,
)
from database import IS_SQLITE, SessionLocal, get_db, init_db
from models import Clip, Job
from pipeline import (
    extract_clip_cover_jpeg, get_clip_transcript_lines, get_job_cache_key, mark_job_failed,
    rerender_single_clip, rewrite_clip_with_ai, run_pipeline, step_analyze, step_download,
    step_finalize, step_render_clip, step_transcribe,
)
from schemas import (
    AiRewriteRequest, BatchScheduleRequest, BlobJobCreate, ClipOut, ClipRerenderRequest,
    ClipTranscriptOut, ClipUpdate, JobCreate, JobOut, ScheduleClipOut, ScheduleClipRequest,
    StorageStatsOut,
)
from utils import extract_youtube_id, to_naive_utc

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")

YT_URL_RE = re.compile(r"^(https?://)?(www\.|m\.)?(youtube\.com|youtu\.be)/", re.I)
ACTIVE = ("queued", "downloading", "transcribing", "analyzing", "rendering")
ALLOWED_VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".webm", ".m4v"}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    if not ON_VERCEL:
        with SessionLocal() as db:  # local jobs interrupted by a restart can never finish
            db.query(Job).filter(Job.status.in_(ACTIVE)).update(
                {"status": "failed", "error_message": "Interrupted by a server restart."},
                synchronize_session=False,
            )
            db.commit()
    yield


app = FastAPI(title="ClipFlow AI", lifespan=lifespan)
_allowed_origins = list({
    FRONTEND_URL,
    "https://clipflow-ai-ten.vercel.app",
    "https://clipflow-ai-dopa18.vercel.app",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    *CORS_ORIGINS,
})
app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_origin_regex=r"^https://.*\.vercel\.app$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.mount("/media/clips", StaticFiles(directory=CLIPS_DIR), name="clips")


# --------------------------------------------------------------------------- jobs
@app.post("/api/jobs", response_model=JobOut)
def create_job(body: JobCreate, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    url = body.youtube_url.strip()
    if not YT_URL_RE.match(url):
        raise HTTPException(422, "Please provide a valid YouTube URL.")
    job = Job(
        youtube_url=url,
        source_video_id=extract_youtube_id(url),
        clip_count=body.clip_count,
        framing_mode=body.framing_mode,
        caption_style=body.caption_style,
        hook_overlay=body.hook_overlay,
        custom_prompt=body.custom_prompt.strip() if body.custom_prompt else None,
        min_duration=body.min_duration,
        max_duration=body.max_duration,
        auto_schedule=body.auto_schedule,
    )
    db.add(job)
    db.commit()
    db.refresh(job)
    if not ON_VERCEL:
        tasks.add_task(run_pipeline, job.id, body.youtube_cookies)
    return JobOut.model_validate(job)


@app.post("/api/jobs/upload-blob", response_model=JobOut)
def create_blob_job(body: BlobJobCreate, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    if not body.blob_url.startswith(("http://", "https://")):
        raise HTTPException(422, "Invalid blob_url.")
    orig_name = Path(body.filename or "upload.mp4").name
    ext = Path(orig_name).suffix.lower() or ".mp4"
    if ext not in ALLOWED_VIDEO_EXTS:
        raise HTTPException(422, f"Unsupported video format '{ext}'. Use MP4, MOV, MKV, or WebM.")

    job = Job(
        youtube_url=f"local://{orig_name}",
        video_title=Path(orig_name).stem[:500] or "Local Video",
        clip_count=body.clip_count,
        framing_mode=body.framing_mode,
        caption_style=body.caption_style,
        hook_overlay=body.hook_overlay,
        custom_prompt=body.custom_prompt.strip() if body.custom_prompt else None,
        min_duration=body.min_duration,
        max_duration=body.max_duration,
        auto_schedule=body.auto_schedule,
        raw_blob_url=body.blob_url,
    )
    db.add(job)
    db.commit()
    db.refresh(job)
    job.source_video_id = f"local_{job.id}"
    db.commit()
    db.refresh(job)
    if not ON_VERCEL:
        tasks.add_task(run_pipeline, job.id, body.youtube_cookies)
    return JobOut.model_validate(job)


@app.post("/api/jobs/upload", response_model=JobOut)
def upload_local_job(
    tasks: BackgroundTasks,
    file: UploadFile = File(...),
    clip_count: int = Form(3, ge=1, le=5),
    framing_mode: str = Form("center_crop"),
    caption_style: str = Form("bold_yellow"),
    hook_overlay: bool = Form(True),
    custom_prompt: str | None = Form(None),
    min_duration: float = Form(30.0, ge=10.0, le=50.0),
    max_duration: float = Form(58.0, ge=15.0, le=59.0),
    auto_schedule: bool = Form(False),
    db: Session = Depends(get_db),
):
    if framing_mode not in ("center_crop", "blurred_background"):
        raise HTTPException(422, "Invalid framing_mode.")
    if caption_style not in ("bold_yellow", "neon_green", "clean_white", "none"):
        raise HTTPException(422, "Invalid caption_style.")
    if max_duration < min_duration + 5.0:
        raise HTTPException(422, "max_duration must be at least 5 seconds greater than min_duration.")

    orig_name = Path(file.filename or "upload.mp4").name
    ext = Path(orig_name).suffix.lower() or ".mp4"
    if ext not in ALLOWED_VIDEO_EXTS:
        raise HTTPException(422, f"Unsupported video format '{ext}'. Use MP4, MOV, MKV, or WebM.")

    job = Job(
        youtube_url=f"local://{orig_name}",
        video_title=Path(orig_name).stem[:500] or "Local Video",
        clip_count=clip_count,
        framing_mode=framing_mode,
        caption_style=caption_style,
        hook_overlay=hook_overlay,
        custom_prompt=custom_prompt.strip() if custom_prompt else None,
        min_duration=min_duration,
        max_duration=max_duration,
        auto_schedule=auto_schedule,
    )
    db.add(job)
    db.commit()
    db.refresh(job)

    dest = RAW_DIR / f"local_{job.id}{ext}"
    try:
        with dest.open("wb") as out_fp:
            shutil.copyfileobj(file.file, out_fp)
    except Exception as exc:
        dest.unlink(missing_ok=True)
        db.delete(job)
        db.commit()
        raise HTTPException(500, f"Failed to save uploaded video: {exc}") from exc
    finally:
        file.file.close()

    job.source_video_id = f"local_{job.id}"
    db.commit()
    db.refresh(job)
    if not ON_VERCEL:
        tasks.add_task(run_pipeline, job.id, body.youtube_cookies)
    return JobOut.model_validate(job)


@app.get("/api/jobs", response_model=list[JobOut])
def list_jobs(limit: int = Query(20, ge=1, le=100), db: Session = Depends(get_db)):
    jobs = db.query(Job).order_by(Job.id.desc()).limit(limit).all()
    return [JobOut.model_validate(j) for j in jobs]


@app.get("/api/jobs/{job_id}", response_model=JobOut)
def get_job(job_id: int, db: Session = Depends(get_db)):
    job = db.get(Job, job_id)
    if job is None:
        raise HTTPException(404, "Job not found")
    return JobOut.model_validate(job)


@app.post("/api/jobs/{job_id}/retry", response_model=JobOut)
def retry_job(job_id: int, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    job = db.get(Job, job_id)
    if job is None:
        raise HTTPException(404, "Job not found")
    if job.status in ACTIVE:
        raise HTTPException(409, "Job is already running.")
    job.status = "queued"
    job.progress_percent = 0
    job.error_message = None
    db.commit()
    db.refresh(job)
    if not ON_VERCEL:
        tasks.add_task(run_pipeline, job.id, body.youtube_cookies)
    return JobOut.model_validate(job)


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: int, db: Session = Depends(get_db)):
    job = db.get(Job, job_id)
    if job is None:
        raise HTTPException(404, "Job not found")
    if job.status in ACTIVE:
        raise HTTPException(409, "Cannot delete a job while it is still processing.")

    cache_key = get_job_cache_key(job)
    blob_urls_to_delete: list[str] = []
    for clip in job.clips:
        if clip.output_path and clip.output_path.startswith(("http://", "https://")):
            blob_urls_to_delete.append(clip.output_path)
        else:
            clip_path = resolve_clip_path(clip.output_path)
            if clip_path is not None:
                clip_path.unlink(missing_ok=True)
        (SUBS_DIR / f"clip_{clip.id}.ass").unlink(missing_ok=True)

    other_refs = (
        db.query(Job)
        .filter(Job.id != job_id, Job.source_video_id == job.source_video_id)
        .count()
        if job.source_video_id
        else 0
    )
    if other_refs == 0:
        if job.raw_blob_url:
            blob_urls_to_delete.append(job.raw_blob_url)
        if job.transcript_blob_url:
            blob_urls_to_delete.append(job.transcript_blob_url)

    db.delete(job)
    db.commit()
    delete_urls(blob_urls_to_delete)

    if other_refs == 0:
        (RAW_DIR / f"{cache_key}.mp4").unlink(missing_ok=True)
        (RAW_DIR / f"{job_id}.mp4").unlink(missing_ok=True)
        for p in RAW_DIR.glob(f"local_{job_id}.*"):
            p.unlink(missing_ok=True)
        (TRANSCRIPTS_DIR / f"{cache_key}.json").unlink(missing_ok=True)

    return {"deleted": True, "job_id": job_id}


# --------------------------------------------------------------------------- clips
def _get_clip(db: Session, clip_id: int) -> Clip:
    clip = db.get(Clip, clip_id)
    if clip is None:
        raise HTTPException(404, "Clip not found")
    return clip


@app.patch("/api/clips/{clip_id}", response_model=ClipOut)
def update_clip(clip_id: int, body: ClipUpdate, db: Session = Depends(get_db)):
    clip = _get_clip(db, clip_id)
    if clip.upload_status in ("scheduled", "uploaded"):
        raise HTTPException(409, "This clip is already on YouTube and can no longer be edited here.")
    data = body.model_dump(exclude_unset=True)
    if "scheduled_publish_at" in data:
        clip.scheduled_publish_at = to_naive_utc(data["scheduled_publish_at"])
    for field in ("title", "description", "hashtags", "hook_banner", "pinned_comment"):
        if field in data and data[field] is not None:
            setattr(clip, field, data[field])
    if "ai_insights" in data and isinstance(data["ai_insights"], dict):
        merged = dict(clip.ai_insights or {})
        patch_ai = data["ai_insights"]
        if isinstance(patch_ai.get("ig_caption"), str):
            merged["ig_caption"] = patch_ai["ig_caption"].strip()[:600]
        if isinstance(patch_ai.get("ig_hashtags"), list):
            tags: list[str] = []
            for raw_tag in patch_ai["ig_hashtags"]:
                clean = "".join(str(raw_tag).split())
                if not clean:
                    continue
                clean = clean if clean.startswith("#") else f"#{clean}"
                if clean.lower() not in [t.lower() for t in tags]:
                    tags.append(clean)
            merged["ig_hashtags"] = tags[:12]
        if isinstance(patch_ai.get("cover_text"), str):
            merged["cover_text"] = " ".join(patch_ai["cover_text"].split())[:40].upper()
        if isinstance(patch_ai.get("music_vibe"), str):
            merged["music_vibe"] = patch_ai["music_vibe"].strip()[:80]
        clip.ai_insights = merged
    db.commit()
    db.refresh(clip)
    return ClipOut.model_validate(clip)


@app.post("/api/clips/{clip_id}/ai-rewrite", response_model=ClipOut)
def ai_rewrite_clip(clip_id: int, body: AiRewriteRequest):
    try:
        updated = rewrite_clip_with_ai(clip_id, tone=body.tone, instruction=body.instruction)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc
    except PermissionError as exc:
        raise HTTPException(409, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(502, f"AI rewrite failed: {exc}") from exc
    return ClipOut.model_validate(updated)


@app.get("/api/clips/{clip_id}/transcript", response_model=ClipTranscriptOut)
def get_clip_transcript(clip_id: int):
    try:
        return get_clip_transcript_lines(clip_id)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc


@app.get("/api/clips/{clip_id}/cover.jpg")
def download_clip_cover(
    clip_id: int,
    offset: float | None = Query(default=None, ge=0.0, le=60.0),
):
    try:
        jpeg_bytes, filename = extract_clip_cover_jpeg(clip_id, offset_sec=offset)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(409, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(500, f"Cover frame extraction failed: {exc}") from exc
    return Response(
        content=jpeg_bytes,
        media_type="image/jpeg",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@app.post("/api/clips/{clip_id}/rerender", response_model=ClipOut)
def rerender_clip(clip_id: int, body: ClipRerenderRequest, db: Session = Depends(get_db)):
    clip = _get_clip(db, clip_id)
    if clip.upload_status in ("scheduled", "uploaded"):
        raise HTTPException(409, "This clip is already on YouTube and cannot be re-rendered.")

    new_start = body.start_time if body.start_time is not None else clip.start_time
    new_end = body.end_time if body.end_time is not None else clip.end_time
    if new_end <= new_start or (new_end - new_start) < 5.0 or (new_end - new_start) > 60.0:
        raise HTTPException(422, "Clip duration after trimming must be between 5 and 60 seconds.")

    clip.start_time = round(new_start, 2)
    clip.end_time = round(new_end, 2)
    if body.caption_style is not None:
        clip.caption_style = body.caption_style
    if body.framing_mode is not None:
        clip.framing_mode = body.framing_mode
    if body.hook_overlay is not None:
        clip.hook_overlay = body.hook_overlay
    if body.hook_banner is not None:
        clip.hook_banner = body.hook_banner.strip()[:45].upper()
    db.commit()

    try:
        updated = rerender_single_clip(clip_id)
    except FileNotFoundError as exc:
        raise HTTPException(409, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(500, f"Re-render failed: {exc}") from exc
    return ClipOut.model_validate(updated)


def _queue_schedule(
    db: Session,
    clip_ids: list[int],
    tasks: BackgroundTasks,
    publish_now: bool = False,
) -> list[Clip]:
    if not yt.is_authenticated():
        raise HTTPException(401, "Connect your YouTube channel first.")
    clips = db.query(Clip).filter(Clip.id.in_(clip_ids)).order_by(Clip.id).all()
    if len(clips) != len(set(clip_ids)):
        raise HTTPException(404, "One or more clips were not found.")
    todo = []
    for c in clips:
        if c.upload_status in ("scheduled", "uploaded"):
            continue
        if not c.output_path:
            raise HTTPException(409, f"Clip {c.id} has no rendered video file.")
        if not c.output_path.startswith(("http://", "https://")):
            clip_path = resolve_clip_path(c.output_path)
            if clip_path is None or not clip_path.exists():
                raise HTTPException(409, f"Clip {c.id} has no rendered video file.")
        todo.append(c.id)
    if todo:
        if not publish_now:
            yt.assign_peak_slots(db, todo)
        if ON_VERCEL:
            yt.schedule_clips(todo, publish_now)
        else:
            tasks.add_task(yt.schedule_clips, todo, publish_now)
    return clips


@app.post("/api/clips/{clip_id}/schedule", response_model=ClipOut, status_code=202)
def schedule_clip(
    clip_id: int,
    tasks: BackgroundTasks,
    body: ScheduleClipRequest | None = Body(default=None),
    db: Session = Depends(get_db),
):
    publish_now = bool(body and body.publish_now)
    clips = _queue_schedule(db, [clip_id], tasks, publish_now=publish_now)
    db.refresh(clips[0])
    return ClipOut.model_validate(clips[0])


@app.post("/api/clips/schedule-batch", response_model=list[ClipOut], status_code=202)
def schedule_batch(body: BatchScheduleRequest, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    clips = _queue_schedule(db, body.clip_ids, tasks)
    for c in clips:
        db.refresh(c)
    return [ClipOut.model_validate(c) for c in clips]


@app.get("/api/schedule", response_model=list[ScheduleClipOut])
def get_schedule_queue(db: Session = Depends(get_db)):
    rows = (
        db.query(Clip, Job.video_title, Job.youtube_url)
        .join(Job, Clip.job_id == Job.id)
        .filter(Clip.output_path.is_not(None))
        .order_by(Clip.scheduled_publish_at.asc().nullslast(), Clip.id.desc())
        .all()
    )
    out: list[ScheduleClipOut] = []
    for clip, vtitle, yurl in rows:
        base = ClipOut.model_validate(clip).model_dump()
        out.append(ScheduleClipOut(**base, job_video_title=vtitle, job_youtube_url=yurl))
    return out


# --------------------------------------------------------------------------- storage
def _dir_stats(directory: Path) -> tuple[int, int]:
    files = [p for p in directory.iterdir() if p.is_file()]
    return len(files), sum(p.stat().st_size for p in files)


@app.get("/api/storage/stats", response_model=StorageStatsOut)
def storage_stats():
    raw_files, raw_bytes = _dir_stats(RAW_DIR)
    clip_files, clip_bytes = _dir_stats(CLIPS_DIR)
    t_files, _ = _dir_stats(TRANSCRIPTS_DIR)
    return StorageStatsOut(
        raw_files=raw_files,
        raw_bytes=raw_bytes,
        clip_files=clip_files,
        clip_bytes=clip_bytes,
        transcript_files=t_files,
    )


@app.post("/api/storage/cleanup", response_model=StorageStatsOut)
def cleanup_raw_storage(db: Session = Depends(get_db)):
    active_jobs = db.query(Job).filter(Job.status.in_(ACTIVE)).all()
    protected_names = set()
    for j in active_jobs:
        key = get_job_cache_key(j)
        protected_names.add(f"{key}.mp4")
        protected_names.add(f"{j.id}.mp4")
        for p in RAW_DIR.glob(f"local_{j.id}.*"):
            protected_names.add(p.name)

    for p in RAW_DIR.iterdir():
        if p.is_file() and p.name not in protected_names:
            p.unlink(missing_ok=True)
    return storage_stats()


# --------------------------------------------------------------------------- YouTube auth
@app.get("/api/auth/youtube/login")
def youtube_login():
    try:
        return RedirectResponse(yt.start_login())
    except FileNotFoundError as exc:
        raise HTTPException(500, str(exc))


@app.get("/api/auth/youtube/callback")
def youtube_callback(request: Request, state: str | None = None, error: str | None = None):
    if error or not state:
        return RedirectResponse(f"{FRONTEND_URL}/?youtube=error")
    try:
        callback_url = str(request.url)
        if YOUTUBE_REDIRECT_URI.startswith("https://") and callback_url.startswith("http://"):
            callback_url = "https://" + callback_url[len("http://"):]
        yt.finish_login(state, callback_url)
    except Exception as exc:
        logging.getLogger("clipflow").exception("OAuth callback failed: %s", exc)
        return RedirectResponse(f"{FRONTEND_URL}/?youtube=error")
    return RedirectResponse(f"{FRONTEND_URL}/?youtube=connected")


@app.get("/api/auth/youtube/status")
def youtube_status():
    creds = yt.get_credentials()
    channel = yt.get_channel_info(creds) if creds is not None else None
    return {
        "authenticated": creds is not None,
        "has_client_secrets": yt.has_client_secrets(),
        "channel_title": channel["title"] if channel else None,
        "channel_thumbnail": channel["thumbnail"] if channel else None,
    }


@app.post("/api/auth/youtube/logout")
def youtube_logout():
    yt.logout()
    return {
        "authenticated": False,
        "has_client_secrets": yt.has_client_secrets(),
        "channel_title": None,
        "channel_thumbnail": None,
    }


# --------------------------------------------------------------------------- internal workflow steps
def _require_internal_secret(x_clipflow_internal: str | None = Header(default=None)) -> None:
    if not x_clipflow_internal or not secrets.compare_digest(x_clipflow_internal, INTERNAL_JOB_SECRET):
        raise HTTPException(401, "Unauthorized internal workflow call.")


@app.post("/api/internal/jobs/{job_id}/download")
def internal_step_download(
    job_id: int,
    body: dict = Body(default_factory=dict),
    _: None = Depends(_require_internal_secret),
):
    try:
        cookies = body.get("youtube_cookies")
        return step_download(job_id, youtube_cookies=str(cookies) if cookies else None)
    except Exception as exc:
        mark_job_failed(job_id, str(exc))
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/internal/jobs/{job_id}/transcribe")
def internal_step_transcribe(
    job_id: int,
    body: dict = Body(default_factory=dict),
    _: None = Depends(_require_internal_secret),
):
    try:
        cookies = body.get("youtube_cookies")
        return step_transcribe(job_id, youtube_cookies=str(cookies) if cookies else None)
    except Exception as exc:
        mark_job_failed(job_id, str(exc))
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/internal/jobs/{job_id}/analyze")
def internal_step_analyze(job_id: int, _: None = Depends(_require_internal_secret)):
    try:
        return step_analyze(job_id)
    except Exception as exc:
        mark_job_failed(job_id, str(exc))
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/internal/clips/{clip_id}/render")
def internal_step_render_clip(clip_id: int, _: None = Depends(_require_internal_secret)):
    try:
        return step_render_clip(clip_id)
    except Exception as exc:
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/internal/jobs/{job_id}/finalize")
def internal_step_finalize(job_id: int, _: None = Depends(_require_internal_secret)):
    try:
        return step_finalize(job_id)
    except Exception as exc:
        mark_job_failed(job_id, str(exc))
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/internal/jobs/{job_id}/fail")
def internal_step_fail(
    job_id: int,
    body: dict = Body(default_factory=dict),
    _: None = Depends(_require_internal_secret),
):
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if job and job.status == "failed" and job.error_message:
            return {"ok": True}
    mark_job_failed(job_id, str(body.get("error_message") or "Workflow execution failed."))
    return {"ok": True}


@app.get("/api/health")
def health():
    return {
        "ok": True,
        "vercel": ON_VERCEL,
        "database": "sqlite" if IS_SQLITE else "postgres",
    }
