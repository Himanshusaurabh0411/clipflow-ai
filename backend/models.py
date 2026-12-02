from datetime import datetime
from pathlib import Path

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from database import Base

JOB_STATUSES = (
    "queued", "downloading", "transcribing", "analyzing", "rendering", "completed", "failed",
)
UPLOAD_STATUSES = ("pending", "scheduled", "uploaded", "failed")


class Job(Base):
    __tablename__ = "jobs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    youtube_url: Mapped[str] = mapped_column(String(500))
    video_title: Mapped[str | None] = mapped_column(String(500), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="queued")
    progress_percent: Mapped[int] = mapped_column(Integer, default=0)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    auto_schedule: Mapped[bool] = mapped_column(Boolean, default=False)
    clip_count: Mapped[int] = mapped_column(Integer, default=3)
    framing_mode: Mapped[str] = mapped_column(String(30), default="center_crop")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

    clips: Mapped[list["Clip"]] = relationship(
        back_populates="job", cascade="all, delete-orphan", order_by="Clip.id"
    )


class Clip(Base):
    __tablename__ = "clips"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("jobs.id", ondelete="CASCADE"), index=True)
    start_time: Mapped[float] = mapped_column(Float)
    end_time: Mapped[float] = mapped_column(Float)
    virality_score: Mapped[int] = mapped_column(Integer, default=50)
    hook_reason: Mapped[str] = mapped_column(Text, default="")
    title: Mapped[str] = mapped_column(String(60))
    description: Mapped[str] = mapped_column(Text, default="")
    hashtags: Mapped[list] = mapped_column(JSON, default=list)
    output_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    scheduled_publish_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)  # naive UTC
    youtube_video_id: Mapped[str | None] = mapped_column(String(50), nullable=True)
    upload_status: Mapped[str] = mapped_column(String(20), default="pending")

    job: Mapped[Job] = relationship(back_populates="clips")

    @property
    def video_url(self) -> str | None:
        return f"/media/clips/{Path(self.output_path).name}" if self.output_path else None
