import logging
import re
from contextlib import asynccontextmanager

from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.orm import Session

import youtube_service as yt
from config import BASE_DIR, CLIPS_DIR, FRONTEND_URL
from database import SessionLocal, get_db, init_db
from models import Clip, Job
from pipeline import run_pipeline
from schemas import BatchScheduleRequest, ClipOut, ClipUpdate, JobCreate, JobOut
from utils import to_naive_utc

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")

YT_URL_RE = re.compile(r"^(https?://)?(www\.|m\.)?(youtube\.com|youtu\.be)/", re.I)
ACTIVE = ("queued", "downloading", "transcribing", "analyzing", "rendering")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    with SessionLocal() as db:  # jobs interrupted by a restart can never finish
        db.query(Job).filter(Job.status.in_(ACTIVE)).update(
            {"status": "failed", "error_message": "Interrupted by a server restart."},
            synchronize_session=False,
        )
        db.commit()
    yield


app = FastAPI(title="ClipFlow AI", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[FRONTEND_URL, "http://localhost:3000", "http://127.0.0.1:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.mount("/media/clips", StaticFiles(directory=CLIPS_DIR), name="clips")


# --------------------------------------------------------------------------- jobs
@app.post("/api/jobs", response_model=JobOut)
def create_job(body: JobCreate, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    if not YT_URL_RE.match(body.youtube_url.strip()):
        raise HTTPException(422, "Please provide a valid YouTube URL.")
    job = Job(
        youtube_url=body.youtube_url.strip(), clip_count=body.clip_count,
        framing_mode=body.framing_mode, auto_schedule=body.auto_schedule,
    )
    db.add(job)
    db.commit()
    db.refresh(job)
    tasks.add_task(run_pipeline, job.id)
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
    for field in ("title", "description", "hashtags"):
        if field in data and data[field] is not None:
            setattr(clip, field, data[field])
    db.commit()
    return ClipOut.model_validate(clip)


def _queue_schedule(db: Session, clip_ids: list[int], tasks: BackgroundTasks) -> list[Clip]:
    if not yt.is_authenticated():
        raise HTTPException(401, "Connect your YouTube channel first.")
    clips = db.query(Clip).filter(Clip.id.in_(clip_ids)).order_by(Clip.id).all()
    if len(clips) != len(set(clip_ids)):
        raise HTTPException(404, "One or more clips were not found.")
    todo = []
    for c in clips:
        if c.upload_status in ("scheduled", "uploaded"):
            continue
        if not c.output_path or not (BASE_DIR / c.output_path).exists():
            raise HTTPException(409, f"Clip {c.id} has no rendered video file.")
        todo.append(c.id)
    if todo:
        yt.assign_peak_slots(db, todo)
        tasks.add_task(yt.schedule_clips, todo)
    return clips


@app.post("/api/clips/{clip_id}/schedule", response_model=ClipOut, status_code=202)
def schedule_clip(clip_id: int, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    clips = _queue_schedule(db, [clip_id], tasks)
    db.refresh(clips[0])
    return ClipOut.model_validate(clips[0])


@app.post("/api/clips/schedule-batch", response_model=list[ClipOut], status_code=202)
def schedule_batch(body: BatchScheduleRequest, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    clips = _queue_schedule(db, body.clip_ids, tasks)
    for c in clips:
        db.refresh(c)
    return [ClipOut.model_validate(c) for c in clips]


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
        yt.finish_login(state, str(request.url))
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


@app.get("/api/health")
def health():
    return {"ok": True}
