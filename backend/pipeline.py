"""Download -> fast captions / Gemini Audio + Whisper -> ASS captions -> 9:16 ffmpeg render."""
import gc
import json
import logging
import os
import re
import subprocess
import tempfile
import threading
from array import array
from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from google import genai
from google.genai import types
from pydantic import BaseModel

from blob_storage import (
    download_bytes, download_to_file, is_blob_enabled, upload_bytes, upload_file,
)
from config import (
    CLIPS_DIR, GEMINI_API_KEYS, GEMINI_MODEL, MAX_CLIP_SECONDS, MAX_RENDER_WORKERS,
    MIN_CLIP_SECONDS, ON_VERCEL, RAW_DIR, SUBS_DIR, TRANSCRIPTS_DIR, WHISPER_MODEL,
    YOUTUBE_COOKIES, resolve_clip_path,
)
from database import SessionLocal
from models import Clip, Job
from utils import extract_youtube_id

log = logging.getLogger("clipflow.pipeline")
_PIPELINE_LOCK = threading.Lock()  # one heavy job at a time on a laptop
_WHISPER_LOCK = threading.Lock()
_WHISPER_MODEL = None

YTDLP_FORMAT = (
    "bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/"
    "best[height<=720][ext=mp4]/best[height<=1080][ext=mp4]/best[height<=1080]/best"
)


@dataclass
class Word:
    start: float
    end: float
    word: str


class ClipPlan(BaseModel):
    start_time: float
    end_time: float
    virality_score: int
    hook_score: int = 75
    pacing_score: int = 75
    curiosity_score: int = 75
    share_score: int = 75
    hook_reason: str
    improvement_tip: str = ""
    hook_banner: str = ""
    title: str
    alt_titles: list[str] = []
    description: str
    hashtags: list[str]
    pinned_comment: str = ""
    ig_caption: str = ""
    ig_hashtags: list[str] = []
    cover_text: str = ""
    cover_offset_sec: float = 1.5
    music_vibe: str = ""
    replay_score: int = 0
    engagement_label: str = ""


class ClipPlanList(BaseModel):
    clips: list[ClipPlan]


class ClipRewriteResult(BaseModel):
    hook_banner: str = ""
    title: str
    alt_titles: list[str] = []
    description: str
    hashtags: list[str]
    pinned_comment: str = ""
    ig_caption: str = ""
    ig_hashtags: list[str] = []
    cover_text: str = ""
    music_vibe: str = ""


# --------------------------------------------------------------------------- helpers
def _set_job(job_id: int, **fields) -> None:
    with SessionLocal() as db:
        db.query(Job).filter(Job.id == job_id).update(fields)
        db.commit()


def _normalize_tags(tags: list[str], limit: int = 8) -> list[str]:
    out: list[str] = []
    for t in tags:
        t = "".join(t.split())
        if not t:
            continue
        t = t if t.startswith("#") else f"#{t}"
        if t.lower() not in [x.lower() for x in out]:
            out.append(t)
    return out[:limit]


def get_job_cache_key(job: Job) -> str:
    """Stable cache key for raw video & transcript files."""
    if job.source_video_id:
        return job.source_video_id
    yt_id = extract_youtube_id(job.youtube_url)
    if yt_id:
        return yt_id
    return f"job_{job.id}"


def resolve_raw_video_path(job: Job) -> Path | None:
    """Locate the raw video file for a job (by cache key or legacy job_id.mp4)."""
    candidates = [
        RAW_DIR / f"{get_job_cache_key(job)}.mp4",
        RAW_DIR / f"{job.id}.mp4",
    ]
    for path in candidates:
        if path.exists() and path.stat().st_size > 1024:
            return path
    # Support uploaded local videos with non-mp4 extensions
    for path in RAW_DIR.glob(f"local_{job.id}.*"):
        if path.is_file() and path.stat().st_size > 1024:
            return path
    return None


@lru_cache(maxsize=1)
def _supports_videotoolbox() -> bool:
    try:
        proc = subprocess.run(
            ["ffmpeg", "-hide_banner", "-encoders"],
            capture_output=True, text=True, timeout=5,
        )
        return proc.returncode == 0 and "h264_videotoolbox" in proc.stdout
    except Exception:
        return False


def _has_audio_stream(src: Path) -> bool:
    try:
        proc = subprocess.run(
            [
                "ffprobe", "-v", "error", "-select_streams", "a:0",
                "-show_entries", "stream=codec_type", "-of", "csv=p=0", str(src),
            ],
            capture_output=True, text=True, timeout=5,
        )
        return proc.returncode == 0 and bool(proc.stdout.strip())
    except Exception:
        return True


def _probe_media_duration(src: Path | str) -> float:
    try:
        proc = subprocess.run(
            [
                "ffprobe", "-v", "error", "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1", str(src),
            ],
            capture_output=True, text=True, timeout=15,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return max(0.0, float(proc.stdout.strip()))
    except Exception:
        pass
    return 0.0


def _get_whisper_model():
    global _WHISPER_MODEL
    if _WHISPER_MODEL is not None:
        return _WHISPER_MODEL
    with _WHISPER_LOCK:
        if _WHISPER_MODEL is None:
            from faster_whisper import WhisperModel

            threads = min(8, os.cpu_count() or 4)
            log.info("Loading Whisper model '%s' (cpu_threads=%s)", WHISPER_MODEL, threads)
            try:
                _WHISPER_MODEL = WhisperModel(
                    WHISPER_MODEL,
                    device="cpu",
                    compute_type="int8",
                    cpu_threads=threads,
                    local_files_only=True,
                )
            except Exception:
                _WHISPER_MODEL = WhisperModel(
                    WHISPER_MODEL,
                    device="cpu",
                    compute_type="int8",
                    cpu_threads=threads,
                )
    return _WHISPER_MODEL


# --------------------------------------------------------------------------- download
@contextmanager
def _yt_cookie_args(cookies_override: str | None = None):
    """Yield optional `--cookies <tmpfile>` args if user/env cookies are provided."""
    raw = (cookies_override or "").strip() or YOUTUBE_COOKIES
    if not raw:
        yield []
        return
    fd, path_str = tempfile.mkstemp(prefix="yt_cookies_", suffix=".txt")
    cookie_path = Path(path_str)
    try:
        os.write(fd, raw.encode("utf-8"))
        os.close(fd)
        try:
            os.chmod(path_str, 0o600)
        except Exception:
            pass
        yield ["--cookies", str(cookie_path)]
    finally:
        cookie_path.unlink(missing_ok=True)


def _extract_yt_engagement_meta(info_path: Path, cache_key: str) -> dict:
    """Extract YouTube Most Replayed heatmap & chapters from yt-dlp info.json."""
    meta: dict = {"heatmap": [], "chapters": [], "audio_peaks": []}
    try:
        raw = json.loads(info_path.read_text(encoding="utf-8"))
        heatmap = []
        for b in raw.get("heatmap") or []:
            val = float(b.get("value") or 0.0)
            st = float(b.get("start_time") or 0.0)
            en = float(b.get("end_time") or st)
            if en > st and val > 0:
                heatmap.append({"s": round(st, 1), "e": round(en, 1), "v": round(val, 3)})
        meta["heatmap"] = heatmap
        chapters = []
        for ch in (raw.get("chapters") or [])[:40]:
            title = str(ch.get("title") or "").strip()
            st = float(ch.get("start_time") or 0.0)
            en = float(ch.get("end_time") or st)
            if title and en > st:
                chapters.append({"s": round(st, 1), "e": round(en, 1), "t": title[:80]})
        meta["chapters"] = chapters
    except Exception as exc:
        log.info("Could not parse info.json engagement metadata: %s", exc)
    meta_file = TRANSCRIPTS_DIR / f"{cache_key}.meta.json"
    meta_file.write_text(json.dumps(meta), encoding="utf-8")
    return meta


def _load_engagement_meta(cache_key: str) -> dict:
    meta_file = TRANSCRIPTS_DIR / f"{cache_key}.meta.json"
    if meta_file.exists():
        try:
            return json.loads(meta_file.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"heatmap": [], "chapters": [], "audio_peaks": []}


def _detect_audio_energy_peaks(mp3_path: Path, top_k: int = 10) -> list[dict]:
    """Fast 1kHz PCM scan (~0.2s for 50m audio) finding top audience reaction/speech bursts."""
    try:
        proc = subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-i", str(mp3_path), "-ac", "1", "-ar", "1000", "-f", "s16le", "pipe:1",
            ],
            capture_output=True,
            timeout=25,
        )
        if proc.returncode != 0 or not proc.stdout:
            return []
        samples = array("h")
        raw_len = len(proc.stdout) - (len(proc.stdout) % 2)
        samples.frombytes(proc.stdout[:raw_len])
        sec_energies: list[float] = []
        step = 1000  # 1s windows at 1kHz
        for i in range(0, len(samples), step):
            chunk = samples[i : i + step]
            if not chunk:
                continue
            rms = (sum(x * x for x in chunk) / len(chunk)) ** 0.5
            sec_energies.append(rms)
        if not sec_energies:
            return []
        peak_max = max(sec_energies) or 1.0
        # Average into 10s windows so sustained laughter/punchline exchanges beat single pops
        win = 10
        windows: list[tuple[float, float, int]] = []
        for start_s in range(0, len(sec_energies), win):
            seg = sec_energies[start_s : start_s + win]
            avg = sum(seg) / len(seg)
            score = max(1, min(100, int(round(100 * avg / peak_max))))
            windows.append((float(start_s), float(start_s + len(seg)), score))
        picked: list[dict] = []
        for s, e, sc in sorted(windows, key=lambda x: x[2], reverse=True):
            if any(abs(s - p["s"]) < 25.0 for p in picked):
                continue
            picked.append({"s": s, "e": e, "v": sc})
            if len(picked) >= top_k:
                break
        return sorted(picked, key=lambda x: x["s"])
    except Exception as exc:
        log.info("Audio energy peak scan skipped: %s", exc)
        return []


def _format_engagement_context(meta: dict) -> str:
    sections: list[str] = []
    heatmap = meta.get("heatmap") or []
    if heatmap:
        top_hm = sorted(heatmap, key=lambda b: b.get("v", 0), reverse=True)[:10]
        picked_hm: list[dict] = []
        for b in top_hm:
            if any(abs(b["s"] - p["s"]) < 25.0 for p in picked_hm):
                continue
            picked_hm.append(b)
        lines = [
            f"- {b['s']:.0f}s to {b['e']:.0f}s (Most Replayed score: {int(round(b['v'] * 100))}%)"
            for b in picked_hm[:8]
        ]
        if lines:
            sections.append("YOUTUBE MOST REPLAYED VIEWER PEAKS:\n" + "\n".join(lines))

    peaks = meta.get("audio_peaks") or []
    if peaks:
        top_pk = sorted(peaks, key=lambda b: b.get("v", 0), reverse=True)[:8]
        lines = [
            f"- {p['s']:.0f}s to {p['e']:.0f}s (Audience/Audio Energy Peak: {p['v']}%)"
            for p in top_pk
        ]
        if lines:
            sections.append("HIGHEST AUDIENCE / AUDIO REACTION SPIKES:\n" + "\n".join(lines))

    chapters = meta.get("chapters") or []
    if chapters:
        lines = [f"- {c['s']:.0f}s–{c['e']:.0f}s: {c['t']}" for c in chapters[:20]]
        sections.append("VIDEO CHAPTERS:\n" + "\n".join(lines))

    if not sections:
        return ""
    return (
        "\nENGAGEMENT SIGNALS (CRITICAL — DO NOT PICK RANDOM PARTS):\n"
        "Strongly prioritize moments overlapping or building directly into these Most Replayed / "
        "Audio Reaction Peak windows. Start the clip 4–10 seconds BEFORE the peak so viewers get "
        "the setup hook, the climax, and the payoff:\n\n"
        + "\n\n".join(sections)
        + "\n"
    )


def _score_plan_engagement(p: ClipPlan, meta: dict) -> ClipPlan:
    heatmap = meta.get("heatmap") or []
    peaks = meta.get("audio_peaks") or []
    replay_score = 0
    label = ""
    hm_vals = [
        float(b.get("v") or 0.0)
        for b in heatmap
        if float(b.get("e") or 0.0) >= p.start_time and float(b.get("s") or 0.0) <= p.end_time
    ]
    if hm_vals:
        replay_score = max(1, min(100, int(round(max(hm_vals) * 100))))
        label = "Most Replayed Peak" if replay_score >= 70 else "High Replay"
    elif peaks:
        pk_vals = [
            int(b.get("v") or 0)
            for b in peaks
            if float(b.get("e") or 0.0) >= p.start_time - 5 and float(b.get("s") or 0.0) <= p.end_time + 5
        ]
        if pk_vals:
            replay_score = max(1, min(100, max(pk_vals)))
            label = "Peak Reaction" if replay_score >= 70 else "High Energy"
    if not label:
        label = "Top AI Hook"
    return p.model_copy(update={"replay_score": replay_score, "engagement_label": label})


def download_video(
    url: str,
    job_id: int,
    cache_key: str,
    cookies_override: str | None = None,
) -> tuple[str, Path]:
    out = RAW_DIR / f"{cache_key}.mp4"
    if out.exists() and out.stat().st_size > 1024:
        log.info("Job %s reusing cached video %s", job_id, out.name)
        with SessionLocal() as db:
            prev = (
                db.query(Job.video_title)
                .filter(Job.source_video_id == cache_key, Job.video_title.is_not(None))
                .order_by(Job.id.desc())
                .first()
            )
        if prev and prev[0]:
            return prev[0], out
        with _yt_cookie_args(cookies_override) as cookie_args:
            probe = subprocess.run(
                ["yt-dlp", "--no-playlist", *cookie_args, "--get-title", url],
                capture_output=True, text=True,
            )
        title = (probe.stdout.strip().splitlines() or ["Untitled video"])[-1]
        return title, out

    with _yt_cookie_args(cookies_override) as cookie_args:
        cmd = [
            "yt-dlp", "--no-playlist", "-q", "--no-warnings", "--force-overwrites",
            "--write-info-json", "--concurrent-fragments", "8", *cookie_args,
            "-f", YTDLP_FORMAT, "--merge-output-format", "mp4",
            "-o", str(out), "--print", "title", "--no-simulate", url,
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0 or not out.exists():
        err_text = (proc.stderr or proc.stdout).strip()
        lower = err_text.lower()
        if "confirm you" in lower or "not a bot" in lower or "cookies" in lower:
            raise RuntimeError(
                "YouTube blocked this cloud server IP with a bot check. "
                "Attach your cookies.txt below (for YouTube URLs on Vercel) or switch to 'Upload File' above (fast & works 100%)."
            )
        raise RuntimeError(f"yt-dlp failed: {err_text[-800:]}")
    for info_candidate in RAW_DIR.glob(f"{cache_key}*.info.json"):
        _extract_yt_engagement_meta(info_candidate, cache_key)
        info_candidate.unlink(missing_ok=True)
    title = (proc.stdout.strip().splitlines() or ["Untitled video"])[-1]
    return title, out


# --------------------------------------------------------------------------- transcription
def load_cached_transcript(cache_key: str) -> tuple[list[Word], float] | None:
    cache_file = TRANSCRIPTS_DIR / f"{cache_key}.json"
    if not cache_file.exists():
        return None
    try:
        payload = json.loads(cache_file.read_text(encoding="utf-8"))
        words = [Word(float(w["s"]), float(w["e"]), str(w["w"])) for w in payload.get("words", [])]
        duration = float(payload.get("duration") or (words[-1].end if words else 0.0))
        if words or payload.get("mode") == "gemini_audio":
            return words, duration
    except Exception as exc:
        log.warning("Failed to load transcript cache %s: %s", cache_file.name, exc)
    return None


def _save_transcript_cache(cache_key: str, words: list[Word], duration: float) -> None:
    cache_file = TRANSCRIPTS_DIR / f"{cache_key}.json"
    data = {
        "duration": duration,
        "words": [{"s": w.start, "e": w.end, "w": w.word} for w in words],
    }
    cache_file.write_text(json.dumps(data), encoding="utf-8")


def fetch_youtube_transcript_words(
    url: str,
    cache_key: str,
    cookies_override: str | None = None,
) -> tuple[list[Word], float] | None:
    """Fast path: fetch YouTube's timed json3 subtitles in ~1-2s instead of running CPU Whisper."""
    if not url or url.startswith("local://"):
        return None
    out_tpl = TRANSCRIPTS_DIR / f"{cache_key}_sub"
    for stale in TRANSCRIPTS_DIR.glob(f"{cache_key}_sub*.json3"):
        stale.unlink(missing_ok=True)
    try:
        with _yt_cookie_args(cookies_override) as cookie_args:
            subprocess.run(
                [
                    "yt-dlp", "--no-playlist", "-q", "--no-warnings", *cookie_args,
                    "--skip-download", "--write-auto-sub", "--write-sub",
                    "--sub-lang", "en.*,en,hi.*,hi", "--sub-format", "json3",
                    "-o", str(out_tpl), url,
                ],
                capture_output=True,
                text=True,
                timeout=20,
            )
        candidates = sorted(TRANSCRIPTS_DIR.glob(f"{cache_key}_sub*.json3"))
        if not candidates:
            return None
        sub_file = candidates[0]
        payload = json.loads(sub_file.read_text(encoding="utf-8"))
        words: list[Word] = []
        for ev in payload.get("events", []):
            segs = ev.get("segs")
            if not segs:
                continue
            base_ms = int(ev.get("tStartMs") or 0)
            dur_ms = int(ev.get("dDurationMs") or 2000)
            ev_end_s = (base_ms + max(dur_ms, 200)) / 1000.0
            raw_tokens: list[tuple[float, str]] = []
            for seg in segs:
                seg_text = (seg.get("utf8") or "").replace("\n", " ").strip()
                if not seg_text or seg_text.startswith("[") and seg_text.endswith("]"):
                    continue
                seg_start_s = (base_ms + int(seg.get("tOffsetMs") or 0)) / 1000.0
                parts = [p for p in seg_text.split() if p]
                if len(parts) == 1:
                    raw_tokens.append((seg_start_s, parts[0]))
                elif parts:
                    step = max(0.08, (ev_end_s - seg_start_s) / len(parts))
                    for i, part in enumerate(parts):
                        raw_tokens.append((seg_start_s + i * step, part))
            for i, (w_start, w_text) in enumerate(raw_tokens):
                next_start = raw_tokens[i + 1][0] if i + 1 < len(raw_tokens) else ev_end_s
                w_end = max(w_start + 0.08, min(next_start, w_start + 0.8))
                words.append(Word(round(w_start, 3), round(w_end, 3), w_text))
        if len(words) < 12:
            return None
        final_dur = max(w.end for w in words)
        _save_transcript_cache(cache_key, words, final_dur)
        log.info("Fetched YouTube timed captions fast-path (%d words, %.1fs)", len(words), final_dur)
        return words, final_dur
    except Exception as exc:
        log.info("YouTube fast caption fetch skipped (%s); will use Whisper.", exc)
        return None
    finally:
        for stale in TRANSCRIPTS_DIR.glob(f"{cache_key}_sub*.json3"):
            stale.unlink(missing_ok=True)


def _extract_audio_mp3(src: Path | str, dest: Path) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(
        [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-i", str(src), "-vn", "-ac", "1", "-ar", "16000",
            "-b:a", "24k", str(dest),
        ],
        capture_output=True, text=True, timeout=180,
    )
    if proc.returncode != 0 or not dest.exists() or dest.stat().st_size == 0:
        raise RuntimeError(f"Audio extraction failed: {proc.stderr.strip()[-400:]}")
    return dest


def _transcribe_clip_slice(
    src: Path | str,
    start: float,
    end: float,
    cache_key: str,
    clip_id: int,
) -> list[Word]:
    """Transcribe only a single 15-60s clip window (~2s, low RAM) for exact ASS word timings."""
    slice_cache = TRANSCRIPTS_DIR / f"{cache_key}_clip_{clip_id}.json"
    if slice_cache.exists():
        try:
            payload = json.loads(slice_cache.read_text(encoding="utf-8"))
            cached = [Word(float(w["s"]), float(w["e"]), str(w["w"])) for w in payload.get("words", [])]
            if cached:
                return cached
        except Exception:
            pass

    tmp_wav = RAW_DIR / f"{cache_key}_slice_{clip_id}.wav"
    dur = max(1.0, end - start)
    try:
        wav_proc = subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-ss", f"{start:.3f}", "-i", str(src), "-t", f"{dur:.3f}",
                "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(tmp_wav),
            ],
            capture_output=True, text=True, timeout=45,
        )
        if wav_proc.returncode != 0 or not tmp_wav.exists() or tmp_wav.stat().st_size == 0:
            return []

        model = _get_whisper_model()
        segments, _info = model.transcribe(
            str(tmp_wav),
            word_timestamps=True,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 300},
            condition_on_previous_text=False,
            beam_size=1,
            best_of=1,
        )
        words: list[Word] = []
        for seg in segments:
            for w in seg.words or []:
                text = w.word.strip()
                if text:
                    words.append(Word(round(start + w.start, 3), round(start + w.end, 3), text))
        if words:
            slice_cache.write_text(
                json.dumps({"words": [{"s": w.start, "e": w.end, "w": w.word} for w in words]}),
                encoding="utf-8",
            )
        return words
    finally:
        tmp_wav.unlink(missing_ok=True)
        gc.collect()


def transcribe(video: Path | str, job_id: int, cache_key: str) -> tuple[list[Word], float]:
    cached = load_cached_transcript(cache_key)
    if cached is not None:
        log.info("Job %s reusing cached transcript (%s words)", job_id, len(cached[0]))
        _set_job(job_id, progress_percent=55)
        return cached

    # Long videos (>4m on Vercel, >8m locally): skip full-file CPU Whisper (prevents OOM & 20m stalls);
    # extract a tiny ~24kbps MP3 for direct Gemini Audio analysis and run Whisper only on chosen 30s slices.
    probe_dur = _probe_media_duration(video)
    max_whisper_dur = 240.0 if ON_VERCEL else 480.0
    if probe_dur > max_whisper_dur:
        mp3_path = TRANSCRIPTS_DIR / f"{cache_key}.mp3"
        if not mp3_path.exists():
            _extract_audio_mp3(video, mp3_path)
        meta = _load_engagement_meta(cache_key)
        if not meta.get("audio_peaks"):
            meta["audio_peaks"] = _detect_audio_energy_peaks(mp3_path)
            (TRANSCRIPTS_DIR / f"{cache_key}.meta.json").write_text(json.dumps(meta), encoding="utf-8")
        audio_blob_url = ""
        if is_blob_enabled():
            audio_blob_url = upload_file(
                mp3_path,
                f"transcripts/{cache_key}.mp3",
                content_type="audio/mpeg",
                add_random_suffix=False,
            )
        cache_file = TRANSCRIPTS_DIR / f"{cache_key}.json"
        cache_file.write_text(
            json.dumps({
                "mode": "gemini_audio",
                "duration": probe_dur,
                "audio_blob_url": audio_blob_url,
                "engagement": meta,
                "words": [],
            }),
            encoding="utf-8",
        )
        log.info("Long video (%.1fs): prepared lightweight Gemini Audio track (%d KB)", probe_dur, mp3_path.stat().st_size // 1024)
        _set_job(job_id, progress_percent=55)
        return [], probe_dur

    # Extract lightweight 16kHz mono WAV so Whisper doesn't decode 1080p video frames
    tmp_wav = RAW_DIR / f"{cache_key}_{job_id}_16k.wav"
    audio_input: Path | str = video
    try:
        wav_proc = subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-i", str(video), "-vn", "-ac", "1", "-ar", "16000",
                "-c:a", "pcm_s16le", str(tmp_wav),
            ],
            capture_output=True, text=True,
        )
        if wav_proc.returncode == 0 and tmp_wav.exists() and tmp_wav.stat().st_size > 0:
            audio_input = tmp_wav
        elif str(video).startswith(("http://", "https://")):
            raise RuntimeError("Direct HTTP audio demux failed; falling back to local file.")

        model = _get_whisper_model()
        segments, info = model.transcribe(
            str(audio_input),
            word_timestamps=True,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 500},
            condition_on_previous_text=False,
            beam_size=1,
            best_of=1,
        )
        duration = float(info.duration or 0)
        words: list[Word] = []
        last_pct = -1
        for seg in segments:
            for w in seg.words or []:
                text = w.word.strip()
                if text:
                    words.append(Word(round(w.start, 3), round(w.end, 3), text))
            if duration:
                pct = 20 + int(35 * min(seg.end / duration, 1.0))
                if pct != last_pct:
                    _set_job(job_id, progress_percent=pct)
                    last_pct = pct
        if not words:
            raise RuntimeError("No speech detected in this video.")
        final_dur = duration or words[-1].end
        _save_transcript_cache(cache_key, words, final_dur)
        return words, final_dur
    finally:
        tmp_wav.unlink(missing_ok=True)
        gc.collect()


# --------------------------------------------------------------------------- Gemini analysis
def _transcript_for_llm(words: list[Word]) -> str:
    lines, cur = [], []
    for w in words:
        cur.append(w)
        if len(cur) >= 14 or w.word.endswith((".", "?", "!")):
            lines.append(f"[{cur[0].start:.1f}] " + " ".join(x.word for x in cur))
            cur = []
    if cur:
        lines.append(f"[{cur[0].start:.1f}] " + " ".join(x.word for x in cur))
    return "\n".join(lines)


_gemini_key_index = 0
_QUOTA_OR_KEY_TOKENS = (
    "429",
    "resource_exhausted",
    "quota",
    "rate limit",
    "rate_limit",
    "too many requests",
    "api_key_invalid",
    "api key not valid",
    "permission_denied",
)


def _should_rotate_gemini_key(exc: Exception) -> bool:
    code = getattr(exc, "code", None)
    if code in (401, 403, 429):
        return True
    msg = str(exc).lower()
    return any(tok in msg for tok in _QUOTA_OR_KEY_TOKENS)


def _is_model_unavailable_error(exc: Exception) -> bool:
    code = getattr(exc, "code", None)
    if code == 404:
        return True
    msg = str(exc).lower()
    return (
        "404" in msg
        or "not_found" in msg
        or "no longer available" in msg
        or "not found for api version" in msg
    )


def _candidate_gemini_models() -> list[str]:
    ordered: list[str] = []
    for m in (
        GEMINI_MODEL,
        "gemini-3.5-flash",
        "gemini-3.5-flash-lite",
        "gemini-3-flash-preview",
    ):
        clean = (m or "").strip()
        if clean and clean not in ordered:
            ordered.append(clean)
    return ordered


def _generate_structured(
    prompt: str | list,
    schema: type[BaseModel],
    temperature: float = 0.4,
    audio_file: Path | None = None,
):
    """Run Gemini structured JSON generation with multi-key failover and model fallback."""
    global _gemini_key_index
    if not GEMINI_API_KEYS:
        raise RuntimeError("GEMINI_API_KEY is not set in .env")

    config = types.GenerateContentConfig(
        response_mime_type="application/json",
        response_schema=schema,
        temperature=temperature,
    )
    inline_audio_bytes: bytes | None = None
    if audio_file is not None and audio_file.exists():
        size = audio_file.stat().st_size
        if size <= 18 * 1024 * 1024:
            inline_audio_bytes = audio_file.read_bytes()

    last_err: Exception | None = None
    total_keys = len(GEMINI_API_KEYS)
    models = _candidate_gemini_models()

    for model_name in models:
        start_idx = _gemini_key_index % total_keys
        model_missing = False
        for offset in range(total_keys):
            idx = (start_idx + offset) % total_keys
            client = genai.Client(api_key=GEMINI_API_KEYS[idx])
            for attempt in range(2):
                uploaded_ref = None
                try:
                    if audio_file is not None and inline_audio_bytes is not None:
                        contents: str | list = [
                            types.Part.from_bytes(data=inline_audio_bytes, mime_type="audio/mpeg"),
                            prompt,
                        ]
                    elif audio_file is not None:
                        uploaded_ref = client.files.upload(file=str(audio_file))
                        contents = [uploaded_ref, prompt]
                    else:
                        contents = prompt
                    resp = client.models.generate_content(model=model_name, contents=contents, config=config)
                    parsed = resp.parsed if isinstance(resp.parsed, schema) else None
                    if parsed is None:
                        parsed = schema.model_validate_json(resp.text)
                    _gemini_key_index = idx
                    return parsed
                except Exception as exc:
                    last_err = exc
                    if _is_model_unavailable_error(exc):
                        log.warning("Gemini model '%s' unavailable (%s); trying fallback model.", model_name, exc)
                        model_missing = True
                        break
                    if _should_rotate_gemini_key(exc):
                        log.warning(
                            "Gemini key #%d/%d hit limit/auth error (%s); shifting to next key.",
                            idx + 1,
                            total_keys,
                            exc,
                        )
                        _gemini_key_index = (idx + 1) % total_keys
                        break
                    log.warning("Gemini attempt %d (%s, key #%d) failed: %s", attempt + 1, model_name, idx + 1, exc)
                finally:
                    if uploaded_ref is not None:
                        try:
                            client.files.delete(name=uploaded_ref.name)
                        except Exception:
                            pass
            if model_missing:
                break

    raise RuntimeError(f"Gemini request failed across {total_keys} key(s): {last_err}")


def _clip_packaging_rules(n: int, min_dur: float, max_dur: float, custom_prompt: str | None) -> str:
    focus_block = (
        f"\nAdditional creator focus instructions: {custom_prompt.strip()}\n"
        if custom_prompt and custom_prompt.strip()
        else ""
    )
    return f"""Select the {n + 2} best NON-OVERLAPPING moments to cut into vertical 9:16 clips ready to publish to YouTube Shorts and Instagram Reels.
Rules:
- Each clip must be between {min_dur:.0f} and {max_dur:.0f} seconds long.
- It must open with a strong pattern-interrupt hook in the first 3 seconds and finish a complete thought, payoff, or loopable ending.
- start_time and end_time are seconds from the beginning of the media (in seconds, e.g. 142.5 to 176.0).
- virality_score, hook_score, pacing_score, curiosity_score, share_score are integers from 1 to 100.
- hook_reason: one concise sentence on why the opening grabs retention.
- improvement_tip: one specific, actionable tip (max 150 chars) to make this clip perform even better.
- hook_banner: 3 to 6 punchy words (max 42 characters, ALL CAPS) to flash on screen for the first 3 seconds (e.g. "THE MISTAKE 90% MAKE").
- title: YouTube Shorts title, max 60 characters, curiosity-driven, honest.
- alt_titles: 2 distinct alternative YouTube title options (each max 60 characters) for A/B testing.
- description: 2-3 sentence YouTube SEO description with natural keywords.
- hashtags: 6 to 8 relevant YouTube hashtags, each starting with '#', no spaces inside a tag.
- pinned_comment: one short, engaging question or CTA (max 200 chars) to pin in comments.
- ig_caption: Instagram Reels ready caption (hook line + blank line + 1-2 punchy sentences + CTA, max 420 chars, do NOT put hashtags inside ig_caption).
- ig_hashtags: 8 to 12 targeted Instagram Reels hashtags mixing broad discovery and niche tags.
- cover_text: 2 to 5 bold words (ALL CAPS, max 36 chars) for the Reel/Short cover frame.
- cover_offset_sec: best offset in seconds (e.g. 1.5 to 6.0) inside the clip for an expressive cover frame.
- music_vibe: brief background music style + mix note (max 70 chars, e.g. "Dark Minimal Synth · keep at 10% under speech").{focus_block}"""


def analyze_with_gemini(
    words: list[Word],
    n: int,
    min_dur: float = MIN_CLIP_SECONDS,
    max_dur: float = MAX_CLIP_SECONDS,
    custom_prompt: str | None = None,
    engagement_meta: dict | None = None,
) -> list[ClipPlan]:
    engagement_block = _format_engagement_context(engagement_meta or {})
    prompt = f"""You are an expert short-form video strategist who packages high-retention viral YouTube Shorts & Instagram Reels.
Below is a timestamped transcript. Each line starts with [seconds] where that line begins.
{engagement_block}
{_clip_packaging_rules(n, min_dur, max_dur, custom_prompt)}

TRANSCRIPT:
{_transcript_for_llm(words)}
"""
    parsed = _generate_structured(prompt, ClipPlanList, temperature=0.4)
    return parsed.clips


def analyze_audio_with_gemini(
    audio_path: Path,
    total_duration: float,
    n: int,
    min_dur: float = MIN_CLIP_SECONDS,
    max_dur: float = MAX_CLIP_SECONDS,
    custom_prompt: str | None = None,
    engagement_meta: dict | None = None,
) -> list[ClipPlan]:
    engagement_block = _format_engagement_context(engagement_meta or {})
    prompt = f"""You are an expert short-form video strategist who packages high-retention viral YouTube Shorts & Instagram Reels.
Listen to the attached audio track (total duration {total_duration:.1f} seconds) and select the highest-retention, most replayed moments rather than random quiet segments.
{engagement_block}
{_clip_packaging_rules(n, min_dur, max_dur, custom_prompt)}
Make sure every start_time >= 0 and every end_time <= {total_duration:.1f}.
"""
    parsed = _generate_structured(prompt, ClipPlanList, temperature=0.35, audio_file=audio_path)
    return parsed.clips


def _normalize_plan(p: ClipPlan, start: float, end: float) -> ClipPlan:
    alt_titles = [t.strip()[:60] for t in (p.alt_titles or []) if t and t.strip()][:2]
    clamp = lambda val: max(1, min(100, int(val)))
    clip_dur = max(1.0, end - start)
    cov_off = round(min(max(0.4, float(p.cover_offset_sec or 1.5)), max(0.5, clip_dur - 0.5)), 2)
    return ClipPlan(
        start_time=round(start, 2),
        end_time=round(end, 2),
        virality_score=clamp(p.virality_score),
        hook_score=clamp(p.hook_score),
        pacing_score=clamp(p.pacing_score),
        curiosity_score=clamp(p.curiosity_score),
        share_score=clamp(p.share_score),
        hook_reason=p.hook_reason.strip(),
        improvement_tip=(p.improvement_tip or "").strip()[:220],
        hook_banner=re.sub(r"\s+", " ", (p.hook_banner or "").strip())[:45].upper(),
        title=p.title.strip()[:60],
        alt_titles=alt_titles,
        description=p.description.strip(),
        hashtags=_normalize_tags(p.hashtags),
        pinned_comment=(p.pinned_comment or "").strip()[:280],
        ig_caption=(p.ig_caption or "").strip()[:600],
        ig_hashtags=_normalize_tags(p.ig_hashtags or [], limit=12),
        cover_text=re.sub(r"\s+", " ", (p.cover_text or "").strip())[:40].upper(),
        cover_offset_sec=cov_off,
        music_vibe=(p.music_vibe or "").strip()[:80],
        replay_score=max(0, min(100, int(p.replay_score or 0))),
        engagement_label=(p.engagement_label or "").strip()[:40],
    )


def select_clips_audio(
    plans: list[ClipPlan],
    total_duration: float,
    n: int,
    min_dur: float = MIN_CLIP_SECONDS,
    max_dur: float = MAX_CLIP_SECONDS,
) -> list[ClipPlan]:
    target_mid = (min_dur + max_dur) / 2.0
    chosen: list[ClipPlan] = []
    for p in sorted(plans, key=lambda c: (c.replay_score, c.virality_score), reverse=True):
        start = max(0.0, float(p.start_time))
        end = min(total_duration, float(p.end_time)) if total_duration > 0 else float(p.end_time)
        if end - start > max_dur:
            end = start + max_dur
        elif end - start < min_dur:
            end = min(total_duration, start + target_mid) if total_duration > 0 else start + target_mid
            if end - start < min_dur and start > 0:
                start = max(0.0, end - min_dur)
        if not (min_dur <= end - start <= max_dur):
            continue
        if any(start < c.end_time and end > c.start_time for c in chosen):
            continue
        chosen.append(_normalize_plan(p, start, end))
        if len(chosen) == n:
            break
    if not chosen:
        raise RuntimeError(
            f"Gemini returned no usable {min_dur:.0f}-{max_dur:.0f}s clips for this video."
        )
    return chosen


def select_clips(
    plans: list[ClipPlan],
    words: list[Word],
    n: int,
    min_dur: float = MIN_CLIP_SECONDS,
    max_dur: float = MAX_CLIP_SECONDS,
) -> list[ClipPlan]:
    """Snap to word boundaries, enforce [min_dur, max_dur], drop overlaps, keep top n by score."""
    starts = [w.start for w in words]
    ends = [w.end for w in words]
    target_mid = (min_dur + max_dur) / 2.0
    chosen: list[ClipPlan] = []

    for p in sorted(plans, key=lambda c: (c.replay_score, c.virality_score), reverse=True):
        si = min(range(len(starts)), key=lambda i: abs(starts[i] - p.start_time))
        start = starts[si]
        ei = min(range(len(ends)), key=lambda i: abs(ends[i] - p.end_time))
        end = ends[ei]
        if end <= start:
            continue
        if end - start > max_dur:
            j = bisect_right(ends, start + max_dur) - 1
            if j <= si:
                continue
            end = ends[j]
        elif end - start < min_dur:
            j = bisect_right(ends, start + target_mid) - 1
            if j > si:
                end = ends[j]
        if not (min_dur <= end - start <= max_dur):
            continue
        if any(start < c.end_time and end > c.start_time for c in chosen):
            continue
        chosen.append(_normalize_plan(p, start, end))
        if len(chosen) == n:
            break
    if not chosen:
        raise RuntimeError(
            f"Gemini returned no usable {min_dur:.0f}-{max_dur:.0f}s clips for this video."
        )
    return chosen


# --------------------------------------------------------------------------- ASS captions
ASS_STYLE_PRESETS = {
    "bold_yellow": {
        "font": "Arial",
        "size": 94,
        "primary": "&H00FFFFFF",
        "accent": "&H0000EAFF&",
        "base_color": "&H00FFFFFF&",
        "outline_color": "&H00000000",
        "back_color": "&H78000000",
        "border_style": 1,
        "outline": 10,
        "shadow": 4,
        "margin_v": 450,
        "uppercase": True,
        "max_words": 3,
    },
    "neon_green": {
        "font": "Arial",
        "size": 90,
        "primary": "&H00FFFFFF",
        "accent": "&H0048FF39&",
        "base_color": "&H00FFFFFF&",
        "outline_color": "&H00000000",
        "back_color": "&HCC0B0E14",
        "border_style": 3,
        "outline": 14,
        "shadow": 0,
        "margin_v": 450,
        "uppercase": True,
        "max_words": 3,
    },
    "clean_white": {
        "font": "Arial",
        "size": 82,
        "primary": "&H00FFFFFF",
        "accent": "&H0099E6FF&",
        "base_color": "&H00E8E8E8&",
        "outline_color": "&H00101018",
        "back_color": "&H64000000",
        "border_style": 1,
        "outline": 7,
        "shadow": 3,
        "margin_v": 440,
        "uppercase": False,
        "max_words": 4,
    },
}


def _ass_time(t: float) -> str:
    cs = int(round(max(t, 0.0) * 100))
    h, rem = divmod(cs, 360000)
    m, rem = divmod(rem, 6000)
    s, cs = divmod(rem, 100)
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def _clean(text: str, uppercase: bool = True) -> str:
    cleaned = re.sub(r"[{}\\]", "", text)
    return cleaned.upper() if uppercase else cleaned


def _group_words(words: list[Word], max_words: int = 3) -> list[list[Word]]:
    groups: list[list[Word]] = []
    cur: list[Word] = []
    char_limit = 20 if max_words <= 3 else 26
    for w in words:
        cur.append(w)
        long_line = len(cur) >= max(2, max_words - 1) and sum(len(x.word) for x in cur) >= char_limit
        sentence_end = len(cur) >= 2 and w.word.endswith((".", "?", "!", ","))
        if len(cur) >= max_words or long_line or sentence_end:
            groups.append(cur)
            cur = []
    if cur:
        groups.append(cur)
    return groups


def build_ass(
    words: list[Word],
    clip_start: float,
    clip_end: float,
    caption_style: str = "bold_yellow",
    hook_overlay: bool = True,
    hook_banner: str = "",
) -> str | None:
    show_captions = caption_style != "none"
    banner_text = _clean(hook_banner.strip(), uppercase=True) if (hook_overlay and hook_banner.strip()) else ""
    if not show_captions and not banner_text:
        return None

    preset = ASS_STYLE_PRESETS.get(caption_style, ASS_STYLE_PRESETS["bold_yellow"])
    lines = [
        "[Script Info]",
        "ScriptType: v4.00+",
        "PlayResX: 1080",
        "PlayResY: 1920",
        "WrapStyle: 2",
        "ScaledBorderAndShadow: yes",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        (
            f"Style: Default,{preset['font']},{preset['size']},{preset['primary']},&H00FFFFFF,"
            f"{preset['outline_color']},{preset['back_color']},-1,0,0,0,100,100,0,0,"
            f"{preset['border_style']},{preset['outline']},{preset['shadow']},2,70,70,{preset['margin_v']},1"
        ),
        "Style: Hook,Arial,62,&H00FFFFFF,&H00FFFFFF,&H000D0F17,&HD90D0F17,-1,0,0,0,100,100,1,0,3,18,0,8,80,80,185,1",
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]

    if banner_text:
        banner_end = min(3.2, max(1.2, clip_end - clip_start))
        lines.append(
            f"Dialogue: 1,0:00:00.10,{_ass_time(banner_end)},Hook,,0,0,0,,{{\\fad(120,200)}}{banner_text}"
        )

    if show_captions:
        local = [
            Word(w.start - clip_start, min(w.end, clip_end) - clip_start, w.word)
            for w in words
            if w.start >= clip_start - 0.01 and w.end <= clip_end + 0.05
        ]
        accent = preset["accent"]
        base_color = preset["base_color"]
        uppercase = bool(preset["uppercase"])
        for group in _group_words(local, max_words=int(preset["max_words"])):
            for i, active in enumerate(group):
                start = max(active.start, 0.0)
                if i + 1 < len(group):
                    end = min(group[i + 1].start, active.end + 0.35)
                else:
                    end = active.end + 0.15
                if end <= start + 0.02:
                    end = start + 0.05
                parts = []
                for j, w in enumerate(group):
                    text = _clean(w.word, uppercase=uppercase)
                    if j == i:
                        parts.append(
                            "{\\c" + accent + "\\fscx110\\fscy110}" + text
                            + "{\\c" + base_color + "\\fscx100\\fscy100}"
                        )
                    else:
                        parts.append(text)
                lines.append(
                    f"Dialogue: 0,{_ass_time(start)},{_ass_time(end)},Default,,0,0,0,,{' '.join(parts)}"
                )
    return "\n".join(lines) + "\n"


# --------------------------------------------------------------------------- ffmpeg render
def _run_ffmpeg(cmd: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, cwd=SUBS_DIR, capture_output=True, text=True)


def render_clip(
    src: Path | str,
    ass_name: str | None,
    start: float,
    end: float,
    out: Path,
    mode: str,
) -> None:
    sub_suffix = f",subtitles={ass_name}" if ass_name else ""
    src_str = str(src)
    has_audio = True if src_str.startswith(("http://", "https://")) else _has_audio_stream(Path(src_str))

    if mode == "blurred_background":
        # Downscale first before blurring: visually smoother & ~10x faster than 1080p boxblur
        fc = (
            "[0:v]split=2[bg][fg];"
            "[bg]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,"
            "boxblur=10:2,scale=1080:1920:flags=bilinear[b];"
            "[fg]scale=1080:-2:flags=bilinear[f];"
            f"[b][f]overlay=(W-w)/2:(H-h)/2{sub_suffix},format=yuv420p[v]"
        )
        video_args = ["-filter_complex", fc, "-map", "[v]"]
        if has_audio:
            video_args += ["-map", "0:a:0?"]
    else:
        vf = (
            "scale=1080:1920:force_original_aspect_ratio=increase:flags=bilinear,"
            f"crop=1080:1920{sub_suffix},format=yuv420p"
        )
        video_args = ["-vf", vf]
        if not has_audio:
            video_args += ["-an"]

    audio_args = (
        ["-af", "volume=1.35", "-c:a", "aac", "-b:a", "160k", "-ac", "2"]
        if has_audio
        else []
    )

    sw_codec = [
        "-c:v", "libx264", "-crf", "22", "-preset", "ultrafast" if ON_VERCEL else "superfast",
        "-threads", "2" if ON_VERCEL else "0",
    ]
    hw_codec = ["-c:v", "h264_videotoolbox", "-b:v", "8M", "-maxrate", "12M", "-bufsize", "16M", "-allow_sw", "1"]

    codec_choices = [hw_codec, sw_codec] if _supports_videotoolbox() else [sw_codec]
    last_err = ""
    for codec_args in codec_choices:
        cmd = [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-ss", f"{start:.3f}", "-i", src_str, "-t", f"{end - start:.3f}",
            *video_args,
            *codec_args,
            *audio_args,
            "-movflags", "+faststart", str(out),
        ]
        proc = _run_ffmpeg(cmd)
        if proc.returncode == 0 and out.exists():
            return
        last_err = proc.stderr.strip()[-800:]
        log.warning("ffmpeg attempt with %s failed: %s", codec_args[1], last_err)

    raise RuntimeError(f"ffmpeg failed: {last_err}")


def _ensure_raw_video(job: Job) -> Path:
    """Return local raw video path, downloading from Vercel Blob if needed."""
    local = resolve_raw_video_path(job)
    if local is not None:
        return local
    if job.raw_blob_url:
        cache_key = get_job_cache_key(job)
        dest = RAW_DIR / f"{cache_key}.mp4"
        return download_to_file(job.raw_blob_url, dest)
    raise FileNotFoundError(
        "Source video file is no longer in raw cache; cannot process or re-render."
    )


def _ensure_transcript_meta(job: Job, cache_key: str) -> dict:
    cache_file = TRANSCRIPTS_DIR / f"{cache_key}.json"
    if cache_file.exists():
        try:
            payload = json.loads(cache_file.read_text(encoding="utf-8"))
            words = [Word(float(w["s"]), float(w["e"]), str(w["w"])) for w in payload.get("words", [])]
            return {
                "mode": payload.get("mode", "words"),
                "duration": float(payload.get("duration") or (words[-1].end if words else 0.0)),
                "audio_blob_url": payload.get("audio_blob_url", ""),
                "engagement": payload.get("engagement") or _load_engagement_meta(cache_key),
                "words": words,
            }
        except Exception:
            pass
    if job.transcript_blob_url:
        raw_json = download_bytes(job.transcript_blob_url).decode("utf-8")
        cache_file.write_text(raw_json, encoding="utf-8")
        payload = json.loads(raw_json)
        words = [Word(float(w["s"]), float(w["e"]), str(w["w"])) for w in payload.get("words", [])]
        return {
            "mode": payload.get("mode", "words"),
            "duration": float(payload.get("duration") or (words[-1].end if words else 0.0)),
            "audio_blob_url": payload.get("audio_blob_url", ""),
            "engagement": payload.get("engagement") or _load_engagement_meta(cache_key),
            "words": words,
        }
    return {"mode": "words", "duration": 0.0, "audio_blob_url": "", "engagement": _load_engagement_meta(cache_key), "words": []}


def _ensure_transcript(job: Job, cache_key: str) -> list[Word]:
    return _ensure_transcript_meta(job, cache_key)["words"]


def _store_rendered_clip(job_id: int, clip_id: int, out_path: Path, version: int = 1) -> str:
    if is_blob_enabled():
        url = upload_file(
            out_path,
            f"clips/{job_id}_{clip_id}_v{version}.mp4",
            content_type="video/mp4",
            add_random_suffix=False,
        )
        out_path.unlink(missing_ok=True)
        return url
    return f"storage/clips/{out_path.name}"


_TONE_GUIDANCE = {
    "curiosity": "Open a compelling curiosity gap without clickbait lies; make viewers need the answer.",
    "bold": "Punchy, high-conviction, contrarian framing with strong active verbs.",
    "story": "Narrative micro-story framing focused on stakes, tension, and transformation.",
    "educational": "Clear takeaway-first framing highlighting the exact lesson or framework.",
    "controversial": "Respectful debate-starter angle that challenges common wisdom to drive comments.",
    "custom": "Follow the creator's custom instruction closely while keeping YouTube Shorts best practices.",
}


def _extract_clip_lines(words: list[Word], start_time: float, end_time: float) -> list[dict]:
    pad_start = max(0.0, start_time - 1.0)
    pad_end = end_time + 1.0
    scoped = [w for w in words if w.end >= pad_start and w.start <= pad_end]
    lines: list[dict] = []
    cur: list[Word] = []
    for w in scoped:
        cur.append(w)
        if len(cur) >= 10 or w.word.endswith((".", "?", "!")):
            lines.append({
                "start": round(cur[0].start, 2),
                "end": round(cur[-1].end, 2),
                "text": " ".join(x.word for x in cur),
            })
            cur = []
    if cur:
        lines.append({
            "start": round(cur[0].start, 2),
            "end": round(cur[-1].end, 2),
            "text": " ".join(x.word for x in cur),
        })
    return lines


def get_clip_transcript_lines(clip_id: int) -> dict:
    with SessionLocal() as db:
        clip = db.get(Clip, clip_id)
        if clip is None:
            raise ValueError("Clip not found")
        job = db.get(Job, clip.job_id)
        if job is None:
            raise ValueError("Parent job not found")
        cache_key = get_job_cache_key(job)
        words = _ensure_transcript(job, cache_key)
        start_time = clip.start_time
        end_time = clip.end_time
        local_raw = resolve_raw_video_path(job)
        src: Path | str | None = local_raw or job.raw_blob_url or clip.output_path

    if not words and src:
        words = _transcribe_clip_slice(src, start_time, end_time, cache_key, clip_id)
    lines = _extract_clip_lines(words, start_time, end_time)
    return {
        "clip_id": clip_id,
        "start_time": start_time,
        "end_time": end_time,
        "full_text": " ".join(line["text"] for line in lines),
        "lines": lines,
    }


def rewrite_clip_with_ai(clip_id: int, tone: str, instruction: str | None = None) -> Clip:
    with SessionLocal() as db:
        clip = db.get(Clip, clip_id)
        if clip is None:
            raise ValueError("Clip not found")
        if clip.upload_status in ("scheduled", "uploaded"):
            raise PermissionError("This clip is already on YouTube and cannot be rewritten.")
        job = db.get(Job, clip.job_id)
        if job is None:
            raise ValueError("Parent job not found")
        cache_key = get_job_cache_key(job)
        words = _ensure_transcript(job, cache_key)
        lines = _extract_clip_lines(words, clip.start_time, clip.end_time)
        transcript_excerpt = "\n".join(f"[{line['start']:.1f}s] {line['text']}" for line in lines)
        cur_title = clip.title
        cur_desc = clip.description
        cur_hook = clip.hook_reason
        video_title = job.video_title or ""

    tone_guide = _TONE_GUIDANCE.get(tone, _TONE_GUIDANCE["curiosity"])
    custom_note = (
        f"\nCreator custom instruction: {instruction.strip()}\n"
        if instruction and instruction.strip()
        else ""
    )
    prompt = f"""You are a cross-platform YouTube Shorts & Instagram Reels strategist rewriting packaging for a single clip.
Style tone: {tone.upper()} — {tone_guide}{custom_note}

Source video title: {video_title}
Current clip title: {cur_title}
Why this hook works: {cur_hook}
Current description: {cur_desc}
Spoken clip transcript:
{transcript_excerpt or "(Transcript unavailable; refine based on existing metadata.)"}

Return ready-to-upload Shorts & Reels packaging:
- hook_banner: 3 to 6 punchy words (max 42 chars, ALL CAPS) for the on-screen 3s hook.
- title: YouTube title, max 60 chars, honest, high-CTR.
- alt_titles: 2 distinct alternative YouTube titles (each max 60 chars) for A/B testing.
- description: 2-3 sentence SEO-friendly YouTube Shorts description.
- hashtags: 6 to 8 YouTube hashtags starting with '#', no spaces inside tags.
- pinned_comment: one conversational question or CTA (max 200 chars) to pin in comments.
- ig_caption: Instagram Reels ready caption (hook line + blank line + punchy takeaway + CTA, max 420 chars, exclude hashtags).
- ig_hashtags: 8 to 12 Instagram Reels discovery + niche hashtags starting with '#'.
- cover_text: 2 to 5 bold cover frame words (ALL CAPS, max 36 chars).
- music_vibe: brief background music vibe + mix note (max 70 chars).
"""
    rewritten = _generate_structured(prompt, ClipRewriteResult, temperature=0.65)
    alt_titles = [t.strip()[:60] for t in (rewritten.alt_titles or []) if t and t.strip()][:2]

    with SessionLocal() as db:
        db_clip = db.get(Clip, clip_id)
        if db_clip is None:
            raise ValueError("Clip not found")
        db_clip.hook_banner = re.sub(r"\s+", " ", (rewritten.hook_banner or "").strip())[:45].upper()
        db_clip.title = rewritten.title.strip()[:60] or db_clip.title
        if alt_titles:
            db_clip.alt_titles = alt_titles
        db_clip.description = rewritten.description.strip() or db_clip.description
        clean_tags = _normalize_tags(rewritten.hashtags)
        if clean_tags:
            db_clip.hashtags = clean_tags
        db_clip.pinned_comment = (rewritten.pinned_comment or "").strip()[:280]
        insights = dict(db_clip.ai_insights or {})
        if rewritten.ig_caption.strip():
            insights["ig_caption"] = rewritten.ig_caption.strip()[:600]
        ig_tags = _normalize_tags(rewritten.ig_hashtags or [], limit=12)
        if ig_tags:
            insights["ig_hashtags"] = ig_tags
        if rewritten.cover_text.strip():
            insights["cover_text"] = re.sub(r"\s+", " ", rewritten.cover_text.strip())[:40].upper()
        if rewritten.music_vibe.strip():
            insights["music_vibe"] = rewritten.music_vibe.strip()[:80]
        db_clip.ai_insights = insights
        db.commit()
        db.refresh(db_clip)
        return db_clip


def extract_clip_cover_jpeg(clip_id: int, offset_sec: float | None = None) -> tuple[bytes, str]:
    """Extract a high-res 9:16 JPEG cover frame from a rendered clip."""
    with SessionLocal() as db:
        clip = db.get(Clip, clip_id)
        if clip is None:
            raise ValueError("Clip not found")
        if not clip.output_path:
            raise FileNotFoundError("Clip has no rendered video file yet.")
        output_path = clip.output_path
        dur = max(1.0, float(clip.end_time - clip.start_time))
        default_off = float((clip.ai_insights or {}).get("cover_offset_sec") or 1.5)

    offset = float(offset_sec) if offset_sec is not None else default_off
    offset = round(min(max(0.2, offset), max(0.2, dur - 0.3)), 2)

    temp_file: Path | None = None
    try:
        if output_path.startswith(("http://", "https://")):
            fd, tmp_name = tempfile.mkstemp(suffix=".mp4")
            os.close(fd)
            temp_file = Path(tmp_name)
            src_path = download_to_file(output_path, temp_file)
        else:
            local = resolve_clip_path(output_path)
            if local is None or not local.exists():
                raise FileNotFoundError("Rendered clip file could not be found.")
            src_path = local

        proc = subprocess.run(
            [
                "ffmpeg", "-y", "-ss", f"{offset:.2f}", "-i", str(src_path),
                "-frames:v", "1", "-q:v", "2", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1",
            ],
            capture_output=True,
            timeout=25,
        )
        if proc.returncode != 0 or not proc.stdout:
            stderr = proc.stderr.decode(errors="ignore")[-400:]
            raise RuntimeError(f"Cover frame extraction failed: {stderr}")
        return proc.stdout, f"clip_{clip_id}_cover.jpg"
    finally:
        if temp_file is not None:
            temp_file.unlink(missing_ok=True)


def rerender_single_clip(clip_id: int) -> Clip:
    """Re-cut and re-burn captions for an existing clip using cached raw media & transcript."""
    with SessionLocal() as db:
        clip = db.get(Clip, clip_id)
        if clip is None:
            raise ValueError("Clip not found")
        job = db.get(Job, clip.job_id)
        if job is None:
            raise ValueError("Parent job not found")
        cache_key = get_job_cache_key(job)
        local_raw = resolve_raw_video_path(job)
        raw_blob_url = job.raw_blob_url
        words = _ensure_transcript(job, cache_key)
        start, end = clip.start_time, clip.end_time
        caption_style = clip.caption_style
        framing_mode = clip.framing_mode
        hook_overlay = clip.hook_overlay
        hook_banner = clip.hook_banner
        job_id = job.id
        next_version = (clip.render_version or 1) + 1

    if not words and caption_style != "none":
        slice_src = local_raw or raw_blob_url
        if slice_src:
            words = _transcribe_clip_slice(slice_src, start, end, cache_key, clip_id)

    ass_name: str | None = None
    ass_content = build_ass(
        words, start, end,
        caption_style=caption_style,
        hook_overlay=hook_overlay,
        hook_banner=hook_banner,
    )
    ass_path = SUBS_DIR / f"clip_{clip_id}.ass"
    if ass_content is not None:
        ass_path.write_text(ass_content, encoding="utf-8")
        ass_name = ass_path.name
    else:
        ass_path.unlink(missing_ok=True)

    out = CLIPS_DIR / f"{job_id}_{clip_id}.mp4"
    if local_raw is not None:
        render_clip(local_raw, ass_name, start, end, out, framing_mode)
    elif raw_blob_url:
        try:
            render_clip(raw_blob_url, ass_name, start, end, out, framing_mode)
        except Exception:
            with SessionLocal() as db:
                j = db.get(Job, job_id)
                fallback = _ensure_raw_video(j) if j else None
            if fallback is None:
                raise
            render_clip(fallback, ass_name, start, end, out, framing_mode)
    else:
        with SessionLocal() as db:
            j = db.get(Job, job_id)
            fallback = _ensure_raw_video(j) if j else None
        if fallback is None:
            raise FileNotFoundError("Source video unavailable for re-render.")
        render_clip(fallback, ass_name, start, end, out, framing_mode)
    stored_path = _store_rendered_clip(job_id, clip_id, out, version=next_version)

    with SessionLocal() as db:
        db_clip = db.get(Clip, clip_id)
        if db_clip is None:
            raise ValueError("Clip was deleted during re-render")
        db_clip.output_path = stored_path
        db_clip.render_version = next_version
        db.commit()
        db.refresh(db_clip)
        return db_clip


# --------------------------------------------------------------------------- step orchestration
def mark_job_failed(job_id: int, error_message: str) -> None:
    _set_job(job_id, status="failed", error_message=error_message[:2000])


def step_download(job_id: int, youtube_cookies: str | None = None) -> dict:
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if job is None:
            raise ValueError(f"Job {job_id} not found")
        url = job.youtube_url
        cache_key = get_job_cache_key(job)
        raw_blob_url = job.raw_blob_url
        existing_local = resolve_raw_video_path(job) if url.startswith("local://") else None

    _set_job(job_id, status="downloading", progress_percent=5, error_message=None)

    if raw_blob_url:
        _set_job(job_id, status="transcribing", progress_percent=20)
        return {"job_id": job_id, "raw_blob_url": raw_blob_url}

    if url.startswith("local://"):
        if existing_local is None:
            raise RuntimeError("Uploaded source video is no longer in raw cache; please upload it again.")
        video = existing_local
        title = None
    else:
        title, video = download_video(url, job_id, cache_key, cookies_override=youtube_cookies)

    fields: dict = {"status": "transcribing", "progress_percent": 20}
    if title:
        fields["video_title"] = title[:500]

    # Pre-prepare tiny MP3 + energy peaks right while local video is on disk (saves ~20s in transcribeStep)
    probe_dur = _probe_media_duration(video)
    max_whisper_dur = 240.0 if ON_VERCEL else 480.0
    if probe_dur > max_whisper_dur:
        _, _ = transcribe(video, job_id, cache_key)
        t_file = TRANSCRIPTS_DIR / f"{cache_key}.json"
        if is_blob_enabled() and t_file.exists():
            fields["transcript_blob_url"] = upload_bytes(
                t_file.read_bytes(),
                f"transcripts/{cache_key}.json",
                content_type="application/json",
                add_random_suffix=False,
            )
            fields["status"] = "analyzing"
            fields["progress_percent"] = 55

    if is_blob_enabled():
        raw_blob_url = upload_file(
            video,
            f"raw/{cache_key}{video.suffix or '.mp4'}",
            content_type="video/mp4",
            add_random_suffix=False,
        )
        fields["raw_blob_url"] = raw_blob_url
        if ON_VERCEL:
            video.unlink(missing_ok=True)

    _set_job(job_id, **fields)
    return {"job_id": job_id, "raw_blob_url": raw_blob_url}


def step_transcribe(job_id: int, youtube_cookies: str | None = None) -> dict:
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if job is None:
            raise ValueError(f"Job {job_id} not found")
        cache_key = get_job_cache_key(job)
        url = job.youtube_url
        existing_transcript_url = job.transcript_blob_url

    _set_job(job_id, status="transcribing", progress_percent=22)

    if existing_transcript_url:
        _set_job(job_id, status="analyzing", progress_percent=55)
        return {"job_id": job_id, "transcript_blob_url": existing_transcript_url}

    fast = load_cached_transcript(cache_key)
    if fast is None:
        fast = fetch_youtube_transcript_words(url, cache_key, cookies_override=youtube_cookies)
    if fast is None:
        with SessionLocal() as db:
            job = db.get(Job, job_id)
            if job is None:
                raise ValueError(f"Job {job_id} not found")
            local_raw = resolve_raw_video_path(job)
            raw_blob_url = job.raw_blob_url
        if local_raw is not None:
            transcribe(local_raw, job_id, cache_key)
        elif raw_blob_url:
            try:
                transcribe(raw_blob_url, job_id, cache_key)
            except Exception as exc:
                log.info("Streaming audio demux skipped (%s); falling back to local download.", exc)
                with SessionLocal() as db:
                    job = db.get(Job, job_id)
                    video = _ensure_raw_video(job)
                transcribe(video, job_id, cache_key)
        else:
            with SessionLocal() as db:
                job = db.get(Job, job_id)
                video = _ensure_raw_video(job)
            transcribe(video, job_id, cache_key)

    transcript_file = TRANSCRIPTS_DIR / f"{cache_key}.json"
    transcript_blob_url = existing_transcript_url
    if is_blob_enabled() and transcript_file.exists():
        transcript_blob_url = upload_bytes(
            transcript_file.read_bytes(),
            f"transcripts/{cache_key}.json",
            content_type="application/json",
            add_random_suffix=False,
        )

    fields: dict = {"status": "analyzing", "progress_percent": 55}
    if transcript_blob_url:
        fields["transcript_blob_url"] = transcript_blob_url
    _set_job(job_id, **fields)
    return {"job_id": job_id, "transcript_blob_url": transcript_blob_url}


def step_analyze(job_id: int) -> dict:
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if job is None:
            raise ValueError(f"Job {job_id} not found")
        cache_key = get_job_cache_key(job)
        n = job.clip_count
        mode = job.framing_mode
        caption_style = job.caption_style or "bold_yellow"
        hook_overlay = bool(job.hook_overlay)
        custom_prompt = job.custom_prompt
        min_dur = float(job.min_duration or MIN_CLIP_SECONDS)
        max_dur = float(job.max_duration or MAX_CLIP_SECONDS)
        meta = _ensure_transcript_meta(job, cache_key)
        words = meta["words"]
        total_dur = float(meta["duration"] or 0.0)
        audio_blob_url = str(meta.get("audio_blob_url") or "")
        engagement_meta = meta.get("engagement") or _load_engagement_meta(cache_key)

    _set_job(job_id, status="analyzing", progress_percent=57)
    if words:
        raw_plans = [
            _score_plan_engagement(p, engagement_meta)
            for p in analyze_with_gemini(
                words, n, min_dur=min_dur, max_dur=max_dur,
                custom_prompt=custom_prompt, engagement_meta=engagement_meta,
            )
        ]
        plans = select_clips(
            raw_plans,
            words,
            n,
            min_dur=min_dur,
            max_dur=max_dur,
        )
    elif meta.get("mode") == "gemini_audio":
        mp3_path = TRANSCRIPTS_DIR / f"{cache_key}.mp3"
        if not mp3_path.exists() and audio_blob_url:
            download_to_file(audio_blob_url, mp3_path)
        if not mp3_path.exists():
            raise RuntimeError("Prepared audio track is missing; cannot analyze long video.")
        raw_plans = [
            _score_plan_engagement(p, engagement_meta)
            for p in analyze_audio_with_gemini(
                mp3_path,
                total_dur,
                n,
                min_dur=min_dur,
                max_dur=max_dur,
                custom_prompt=custom_prompt,
                engagement_meta=engagement_meta,
            )
        ]
        plans = select_clips_audio(
            raw_plans,
            total_dur,
            n,
            min_dur=min_dur,
            max_dur=max_dur,
        )
        if ON_VERCEL:
            mp3_path.unlink(missing_ok=True)
    else:
        raise RuntimeError("Transcript is missing; cannot analyze clips.")

    plans = sorted(
        (_score_plan_engagement(p, engagement_meta) for p in plans),
        key=lambda c: (c.replay_score, c.virality_score),
        reverse=True,
    )

    with SessionLocal() as db:
        db.query(Clip).filter(Clip.job_id == job_id).delete()
        rows = [
            Clip(
                job_id=job_id,
                start_time=p.start_time,
                end_time=p.end_time,
                virality_score=p.virality_score,
                hook_reason=p.hook_reason,
                hook_banner=p.hook_banner,
                title=p.title,
                alt_titles=p.alt_titles,
                description=p.description,
                hashtags=p.hashtags,
                pinned_comment=p.pinned_comment,
                ai_insights={
                    "hook_score": p.hook_score,
                    "pacing_score": p.pacing_score,
                    "curiosity_score": p.curiosity_score,
                    "share_score": p.share_score,
                    "replay_score": p.replay_score,
                    "engagement_label": p.engagement_label,
                    "improvement_tip": p.improvement_tip,
                    "ig_caption": p.ig_caption,
                    "ig_hashtags": p.ig_hashtags,
                    "cover_text": p.cover_text,
                    "cover_offset_sec": p.cover_offset_sec,
                    "music_vibe": p.music_vibe,
                },
                caption_style=caption_style,
                framing_mode=mode,
                hook_overlay=hook_overlay,
                upload_status="pending",
            )
            for p in plans
        ]
        db.add_all(rows)
        db.commit()
        clip_ids = [r.id for r in rows]

    _set_job(job_id, status="rendering", progress_percent=65)
    return {"job_id": job_id, "clip_ids": clip_ids}


def step_render_clip(clip_id: int) -> dict:
    with SessionLocal() as db:
        clip = db.get(Clip, clip_id)
        if clip is None:
            raise RuntimeError(f"Clip {clip_id} disappeared")
        job = db.get(Job, clip.job_id)
        if job is None:
            raise RuntimeError(f"Job {clip.job_id} disappeared")
        job_id = job.id
        cache_key = get_job_cache_key(job)
        local_raw = resolve_raw_video_path(job)
        raw_blob_url = job.raw_blob_url
        words = _ensure_transcript(job, cache_key)
        start, end, hook_banner = clip.start_time, clip.end_time, clip.hook_banner
        mode = clip.framing_mode or job.framing_mode or "center_crop"
        caption_style = clip.caption_style or job.caption_style or "bold_yellow"
        hook_overlay = bool(clip.hook_overlay)
        version = clip.render_version or 1

    if not words and caption_style != "none":
        slice_src = local_raw or raw_blob_url
        if slice_src:
            words = _transcribe_clip_slice(slice_src, start, end, cache_key, clip_id)

    ass_name: str | None = None
    ass_content = build_ass(
        words, start, end,
        caption_style=caption_style,
        hook_overlay=hook_overlay,
        hook_banner=hook_banner,
    )
    ass_path = SUBS_DIR / f"clip_{clip_id}.ass"
    if ass_content is not None:
        ass_path.write_text(ass_content, encoding="utf-8")
        ass_name = ass_path.name
    else:
        ass_path.unlink(missing_ok=True)

    out = CLIPS_DIR / f"{job_id}_{clip_id}.mp4"
    rendered_ok = False
    if local_raw is not None:
        try:
            render_clip(local_raw, ass_name, start, end, out, mode)
            rendered_ok = True
        except Exception:
            log.exception("Local render failed for clip %s", clip_id)
    elif raw_blob_url:
        try:
            render_clip(raw_blob_url, ass_name, start, end, out, mode)
            rendered_ok = True
        except Exception as exc:
            log.warning("HTTP-range render failed for clip %s (%s); downloading raw fallback.", clip_id, exc)
            with SessionLocal() as db:
                job = db.get(Job, job_id)
                fallback_video = _ensure_raw_video(job) if job else None
            if fallback_video is not None:
                try:
                    render_clip(fallback_video, ass_name, start, end, out, mode)
                    rendered_ok = True
                except Exception:
                    log.exception("Fallback render failed for clip %s", clip_id)
    if not rendered_ok:
        with SessionLocal() as db:
            db.query(Clip).filter(Clip.id == clip_id).delete()
            db.commit()
        return {"clip_id": clip_id, "rendered": False}

    stored_path = _store_rendered_clip(job_id, clip_id, out, version=version)
    with SessionLocal() as db:
        db.query(Clip).filter(Clip.id == clip_id).update({"output_path": stored_path})
        total = db.query(Clip).filter(Clip.job_id == job_id).count()
        done = db.query(Clip).filter(Clip.job_id == job_id, Clip.output_path.is_not(None)).count()
        db.commit()

    if total > 0:
        _set_job(job_id, progress_percent=65 + int(34 * done / total))
    return {"clip_id": clip_id, "rendered": True, "output_path": stored_path}


def step_finalize(job_id: int) -> dict:
    from youtube_service import assign_peak_slots, is_authenticated, schedule_clips

    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if job is None:
            raise ValueError(f"Job {job_id} not found")
        auto = job.auto_schedule
        rendered = [
            c.id
            for c in db.query(Clip)
            .filter(Clip.job_id == job_id, Clip.output_path.is_not(None))
            .order_by(Clip.id)
            .all()
        ]
        if not rendered:
            raise RuntimeError("All clip renders failed. Check that ffmpeg has libass.")
        assign_peak_slots(db, rendered)

    _set_job(job_id, status="completed", progress_percent=100)

    if auto:
        if is_authenticated():
            schedule_clips(rendered)
        else:
            _set_job(job_id, error_message="Auto-pilot: YouTube is not connected, clips were not uploaded.")

    return {"job_id": job_id, "status": "completed", "clip_ids": rendered}


def run_pipeline(job_id: int, youtube_cookies: str | None = None) -> None:
    with _PIPELINE_LOCK:
        try:
            _run(job_id, youtube_cookies=youtube_cookies)
        except Exception as exc:
            log.exception("Job %s failed", job_id)
            mark_job_failed(job_id, str(exc))


def _run(job_id: int, youtube_cookies: str | None = None) -> None:
    step_download(job_id, youtube_cookies=youtube_cookies)
    step_transcribe(job_id, youtube_cookies=youtube_cookies)
    analysis = step_analyze(job_id)
    clip_ids = analysis["clip_ids"]

    workers = min(MAX_RENDER_WORKERS, max(1, len(clip_ids)))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(step_render_clip, cid) for cid in clip_ids]
        for fut in as_completed(futures):
            fut.result()

    step_finalize(job_id)
