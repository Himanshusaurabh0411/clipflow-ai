"""Download -> transcribe -> Gemini viral analysis -> ASS captions -> 9:16 ffmpeg render."""
import logging
import re
import subprocess
import threading
from bisect import bisect_right
from dataclasses import dataclass
from pathlib import Path

from google import genai
from google.genai import types
from pydantic import BaseModel

from config import (
    CLIPS_DIR, GEMINI_API_KEY, GEMINI_MODEL, MAX_CLIP_SECONDS, MIN_CLIP_SECONDS,
    RAW_DIR, SUBS_DIR, WHISPER_MODEL,
)
from database import SessionLocal
from models import Clip, Job

log = logging.getLogger("clipflow.pipeline")
_PIPELINE_LOCK = threading.Lock()  # one heavy job at a time on a laptop

YTDLP_FORMAT = (
    "bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/"
    "best[height<=1080][ext=mp4]/best[height<=1080]"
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
    hook_reason: str
    title: str
    description: str
    hashtags: list[str]


class ClipPlanList(BaseModel):
    clips: list[ClipPlan]


# --------------------------------------------------------------------------- helpers
def _set_job(job_id: int, **fields) -> None:
    with SessionLocal() as db:
        db.query(Job).filter(Job.id == job_id).update(fields)
        db.commit()


def _normalize_tags(tags: list[str]) -> list[str]:
    out: list[str] = []
    for t in tags:
        t = "".join(t.split())
        if not t:
            continue
        t = t if t.startswith("#") else f"#{t}"
        if t.lower() not in [x.lower() for x in out]:
            out.append(t)
    return out[:8]


# --------------------------------------------------------------------------- download
def download_video(url: str, job_id: int) -> tuple[str, Path]:
    out = RAW_DIR / f"{job_id}.mp4"
    cmd = [
        "yt-dlp", "--no-playlist", "-q", "--no-warnings", "--force-overwrites",
        "-f", YTDLP_FORMAT, "--merge-output-format", "mp4",
        "-o", str(out), "--print", "title", "--no-simulate", url,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0 or not out.exists():
        raise RuntimeError(f"yt-dlp failed: {(proc.stderr or proc.stdout).strip()[-800:]}")
    title = (proc.stdout.strip().splitlines() or ["Untitled video"])[-1]
    return title, out


# --------------------------------------------------------------------------- transcription
def transcribe(video: Path, job_id: int) -> tuple[list[Word], float]:
    from faster_whisper import WhisperModel

    model = WhisperModel(WHISPER_MODEL, device="cpu", compute_type="int8")
    segments, info = model.transcribe(
        str(video), word_timestamps=True, vad_filter=True, beam_size=1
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
    return words, (duration or words[-1].end)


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


def analyze_with_gemini(words: list[Word], n: int) -> list[ClipPlan]:
    if not GEMINI_API_KEY:
        raise RuntimeError("GEMINI_API_KEY is not set in .env")
    client = genai.Client(api_key=GEMINI_API_KEY)
    prompt = f"""You are an expert short-form video editor who creates viral YouTube Shorts.
Below is a timestamped transcript. Each line starts with [seconds] where that line begins.

Select the {n + 2} best NON-OVERLAPPING moments to cut into Shorts.
Rules:
- Each clip must be between {MIN_CLIP_SECONDS:.0f} and {MAX_CLIP_SECONDS:.0f} seconds long.
- It must open with a strong hook in the first 3 seconds and finish a complete thought or story arc.
- start_time and end_time are seconds in the original video and must align with transcript timestamps.
- virality_score is an integer from 1 to 100.
- hook_reason: one sentence on why the opening grabs attention.
- title: max 60 characters, curiosity-driven, honest (no false claims).
- description: 2-3 sentence SEO-friendly description with natural keywords.
- hashtags: 6 to 8 relevant hashtags, each starting with '#', no spaces inside a tag.

TRANSCRIPT:
{_transcript_for_llm(words)}
"""
    config = types.GenerateContentConfig(
        response_mime_type="application/json",
        response_schema=ClipPlanList,
        temperature=0.4,
    )
    last_err: Exception | None = None
    for _ in range(2):
        try:
            resp = client.models.generate_content(model=GEMINI_MODEL, contents=prompt, config=config)
            parsed = resp.parsed if isinstance(resp.parsed, ClipPlanList) else None
            if parsed is None:
                parsed = ClipPlanList.model_validate_json(resp.text)
            return parsed.clips
        except Exception as exc:  # retry once on transient / parse failures
            last_err = exc
            log.warning("Gemini attempt failed: %s", exc)
    raise RuntimeError(f"Gemini analysis failed: {last_err}")


def select_clips(plans: list[ClipPlan], words: list[Word], n: int) -> list[ClipPlan]:
    """Snap to word boundaries, enforce 30-58s, drop overlaps, keep the top n by score."""
    starts = [w.start for w in words]
    ends = [w.end for w in words]
    chosen: list[ClipPlan] = []

    for p in sorted(plans, key=lambda c: c.virality_score, reverse=True):
        si = min(range(len(starts)), key=lambda i: abs(starts[i] - p.start_time))
        start = starts[si]
        ei = min(range(len(ends)), key=lambda i: abs(ends[i] - p.end_time))
        end = ends[ei]
        if end <= start:
            continue
        if end - start > MAX_CLIP_SECONDS:
            j = bisect_right(ends, start + MAX_CLIP_SECONDS) - 1
            if j <= si:
                continue
            end = ends[j]
        elif end - start < MIN_CLIP_SECONDS:
            j = bisect_right(ends, start + 45.0) - 1
            if j > si:
                end = ends[j]
        if not (MIN_CLIP_SECONDS <= end - start <= MAX_CLIP_SECONDS):
            continue
        if any(start < c.end_time and end > c.start_time for c in chosen):
            continue
        chosen.append(
            ClipPlan(
                start_time=start,
                end_time=end,
                virality_score=max(1, min(100, int(p.virality_score))),
                hook_reason=p.hook_reason.strip(),
                title=p.title.strip()[:60],
                description=p.description.strip(),
                hashtags=_normalize_tags(p.hashtags),
            )
        )
        if len(chosen) == n:
            break
    if not chosen:
        raise RuntimeError("Gemini returned no usable 30-58s clips for this video.")
    return chosen


# --------------------------------------------------------------------------- ASS captions
ASS_HEADER = """[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,96,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,9,3,2,60,60,420,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""

WHITE = "&H00FFFFFF&"
YELLOW = "&H0000FFFF&"


def _ass_time(t: float) -> str:
    cs = int(round(max(t, 0.0) * 100))
    h, rem = divmod(cs, 360000)
    m, rem = divmod(rem, 6000)
    s, cs = divmod(rem, 100)
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def _clean(text: str) -> str:
    return re.sub(r"[{}\\]", "", text).upper()


def _group_words(words: list[Word]) -> list[list[Word]]:
    groups: list[list[Word]] = []
    cur: list[Word] = []
    for w in words:
        cur.append(w)
        long_line = len(cur) >= 3 and sum(len(x.word) for x in cur) >= 22
        sentence_end = len(cur) >= 3 and w.word.endswith((".", "?", "!", ","))
        if len(cur) >= 4 or long_line or sentence_end:
            groups.append(cur)
            cur = []
    if cur:
        groups.append(cur)
    return groups


def build_ass(words: list[Word], clip_start: float, clip_end: float) -> str:
    local = [
        Word(w.start - clip_start, min(w.end, clip_end) - clip_start, w.word)
        for w in words
        if w.start >= clip_start - 0.01 and w.end <= clip_end + 0.05
    ]
    lines = [ASS_HEADER]
    for group in _group_words(local):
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
                text = _clean(w.word)
                if j == i:
                    parts.append(
                        "{\\c" + YELLOW + "\\fscx108\\fscy108}" + text
                        + "{\\c" + WHITE + "\\fscx100\\fscy100}"
                    )
                else:
                    parts.append(text)
            lines.append(
                f"Dialogue: 0,{_ass_time(start)},{_ass_time(end)},Default,,0,0,0,,{' '.join(parts)}"
            )
    return "\n".join(lines) + "\n"


# --------------------------------------------------------------------------- ffmpeg render
def render_clip(src: Path, ass_name: str, start: float, end: float, out: Path, mode: str) -> None:
    sub = f"subtitles={ass_name}"  # relative name; ffmpeg runs with cwd=SUBS_DIR (no path escaping)
    if mode == "blurred_background":
        fc = (
            "[0:v]split=2[bg][fg];"
            "[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=40:6[b];"
            "[fg]scale=1080:-2[f];"
            f"[b][f]overlay=(W-w)/2:(H-h)/2,{sub},format=yuv420p[v]"
        )
        video_args = ["-filter_complex", fc, "-map", "[v]", "-map", "0:a:0?"]
    else:
        vf = f"scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,{sub},format=yuv420p"
        video_args = ["-vf", vf]

    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-ss", f"{start:.3f}", "-i", str(src), "-t", f"{end - start:.3f}",
        *video_args,
        "-c:v", "libx264", "-crf", "20", "-preset", "fast",
        "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(out),
    ]
    proc = subprocess.run(cmd, cwd=SUBS_DIR, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg failed: {proc.stderr.strip()[-800:]}")


# --------------------------------------------------------------------------- orchestration
def run_pipeline(job_id: int) -> None:
    with _PIPELINE_LOCK:
        try:
            _run(job_id)
        except Exception as exc:
            log.exception("Job %s failed", job_id)
            _set_job(job_id, status="failed", error_message=str(exc)[:2000])


def _run(job_id: int) -> None:
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        url, n, mode, auto = job.youtube_url, job.clip_count, job.framing_mode, job.auto_schedule

    _set_job(job_id, status="downloading", progress_percent=5, error_message=None)
    title, video = download_video(url, job_id)
    _set_job(job_id, video_title=title[:500], progress_percent=20)

    _set_job(job_id, status="transcribing", progress_percent=20)
    words, _duration = transcribe(video, job_id)

    _set_job(job_id, status="analyzing", progress_percent=57)
    plans = select_clips(analyze_with_gemini(words, n), words, n)
    _set_job(job_id, progress_percent=65)

    with SessionLocal() as db:
        db.query(Clip).filter(Clip.job_id == job_id).delete()
        rows = [
            Clip(
                job_id=job_id, start_time=p.start_time, end_time=p.end_time,
                virality_score=p.virality_score, hook_reason=p.hook_reason, title=p.title,
                description=p.description, hashtags=p.hashtags, upload_status="pending",
            )
            for p in plans
        ]
        db.add_all(rows)
        db.commit()
        clip_ids = [r.id for r in rows]

    _set_job(job_id, status="rendering", progress_percent=65)
    rendered: list[int] = []
    for idx, clip_id in enumerate(clip_ids):
        with SessionLocal() as db:
            clip = db.get(Clip, clip_id)
            start, end = clip.start_time, clip.end_time
        ass_name = f"clip_{clip_id}.ass"
        (SUBS_DIR / ass_name).write_text(build_ass(words, start, end), encoding="utf-8")
        out = CLIPS_DIR / f"{job_id}_{clip_id}.mp4"
        try:
            render_clip(video, ass_name, start, end, out, mode)
        except Exception:
            log.exception("Render failed for clip %s", clip_id)
            with SessionLocal() as db:
                db.query(Clip).filter(Clip.id == clip_id).delete()
                db.commit()
            continue
        with SessionLocal() as db:
            db.query(Clip).filter(Clip.id == clip_id).update(
                {"output_path": f"storage/clips/{out.name}"}
            )
            db.commit()
        rendered.append(clip_id)
        _set_job(job_id, progress_percent=65 + int(35 * (idx + 1) / len(clip_ids)))

    if not rendered:
        raise RuntimeError("All clip renders failed. Check that ffmpeg has libass (brew install ffmpeg).")

    # Pre-fill peak-time slots so the review grid shows suggested publish times.
    from youtube_service import assign_peak_slots, is_authenticated, schedule_clips

    with SessionLocal() as db:
        assign_peak_slots(db, rendered)

    _set_job(job_id, status="completed", progress_percent=100)

    if auto:
        if is_authenticated():
            schedule_clips(rendered)
        else:
            _set_job(job_id, error_message="Auto-pilot: YouTube is not connected, clips were not uploaded.")
