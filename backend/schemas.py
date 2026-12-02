from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator

from utils import iso_utc


class JobCreate(BaseModel):
    youtube_url: str
    clip_count: int = Field(default=3, ge=1, le=5)
    framing_mode: str = Field(default="center_crop", pattern="^(center_crop|blurred_background)$")
    auto_schedule: bool = False


class ClipOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    job_id: int
    start_time: float
    end_time: float
    virality_score: int
    hook_reason: str
    title: str
    description: str
    hashtags: list[str]
    output_path: str | None
    video_url: str | None
    scheduled_publish_at: datetime | None
    youtube_video_id: str | None
    upload_status: str

    @field_serializer("scheduled_publish_at")
    def _ser_dt(self, v: datetime | None):
        return iso_utc(v)


class JobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    youtube_url: str
    video_title: str | None
    status: str
    progress_percent: int
    error_message: str | None
    auto_schedule: bool
    clip_count: int
    framing_mode: str
    created_at: datetime
    clips: list[ClipOut] = []

    @field_serializer("created_at")
    def _ser_created(self, v: datetime):
        return iso_utc(v)


class ClipUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=60)
    description: str | None = None
    hashtags: list[str] | None = None
    scheduled_publish_at: datetime | None = None

    @field_validator("hashtags")
    @classmethod
    def _clean_tags(cls, v):
        if v is None:
            return v
        out: list[str] = []
        for tag in v:
            tag = "".join(tag.split())
            if not tag:
                continue
            tag = tag if tag.startswith("#") else f"#{tag}"
            if tag.lower() not in [t.lower() for t in out]:
                out.append(tag)
        return out


class BatchScheduleRequest(BaseModel):
    clip_ids: list[int] = Field(min_length=1)
