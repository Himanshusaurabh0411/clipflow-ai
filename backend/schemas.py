from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator, model_validator

from utils import iso_utc

CAPTION_STYLE_PATTERN = "^(bold_yellow|neon_green|clean_white|none)$"
FRAMING_MODE_PATTERN = "^(center_crop|blurred_background)$"
AI_REWRITE_TONE_PATTERN = "^(curiosity|bold|story|educational|controversial|custom)$"


class JobCreate(BaseModel):
    youtube_url: str
    clip_count: int = Field(default=3, ge=1, le=5)
    framing_mode: str = Field(default="center_crop", pattern=FRAMING_MODE_PATTERN)
    caption_style: str = Field(default="bold_yellow", pattern=CAPTION_STYLE_PATTERN)
    hook_overlay: bool = True
    custom_prompt: str | None = Field(default=None, max_length=400)
    min_duration: float = Field(default=30.0, ge=10.0, le=50.0)
    max_duration: float = Field(default=58.0, ge=15.0, le=59.0)
    auto_schedule: bool = False
    youtube_cookies: str | None = Field(default=None, max_length=200_000)

    @model_validator(mode="after")
    def _validate_duration_bounds(self):
        if self.max_duration < self.min_duration + 5.0:
            raise ValueError("max_duration must be at least 5 seconds greater than min_duration.")
        return self


class BlobJobCreate(BaseModel):
    blob_url: str
    filename: str = "upload.mp4"
    clip_count: int = Field(default=3, ge=1, le=5)
    framing_mode: str = Field(default="center_crop", pattern=FRAMING_MODE_PATTERN)
    caption_style: str = Field(default="bold_yellow", pattern=CAPTION_STYLE_PATTERN)
    hook_overlay: bool = True
    custom_prompt: str | None = Field(default=None, max_length=400)
    min_duration: float = Field(default=30.0, ge=10.0, le=50.0)
    max_duration: float = Field(default=58.0, ge=15.0, le=59.0)
    auto_schedule: bool = False
    youtube_cookies: str | None = Field(default=None, max_length=200_000)

    @model_validator(mode="after")
    def _validate_duration_bounds(self):
        if self.max_duration < self.min_duration + 5.0:
            raise ValueError("max_duration must be at least 5 seconds greater than min_duration.")
        return self


class ClipOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    job_id: int
    start_time: float
    end_time: float
    virality_score: int
    hook_reason: str
    hook_banner: str = ""
    title: str
    alt_titles: list[str] = []
    description: str
    hashtags: list[str]
    pinned_comment: str = ""
    ai_insights: dict = Field(default_factory=dict)
    caption_style: str = "bold_yellow"
    framing_mode: str = "center_crop"
    hook_overlay: bool = True
    render_version: int = 1
    output_path: str | None
    video_url: str | None
    scheduled_publish_at: datetime | None
    youtube_video_id: str | None
    upload_status: str

    @field_validator("pinned_comment", mode="before")
    @classmethod
    def _default_pinned_comment(cls, v):
        return v or ""

    @field_validator("ai_insights", mode="before")
    @classmethod
    def _default_ai_insights(cls, v):
        return v if isinstance(v, dict) else {}

    @field_serializer("scheduled_publish_at")
    def _ser_dt(self, v: datetime | None):
        return iso_utc(v)


class JobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    youtube_url: str
    source_video_id: str | None = None
    video_title: str | None
    status: str
    progress_percent: int
    error_message: str | None
    auto_schedule: bool
    clip_count: int
    framing_mode: str
    caption_style: str = "bold_yellow"
    hook_overlay: bool = True
    custom_prompt: str | None = None
    min_duration: float = 30.0
    max_duration: float = 58.0
    created_at: datetime
    clips: list[ClipOut] = []

    @field_serializer("created_at")
    def _ser_created(self, v: datetime):
        return iso_utc(v)


class ClipUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=60)
    description: str | None = None
    hashtags: list[str] | None = None
    hook_banner: str | None = Field(default=None, max_length=80)
    pinned_comment: str | None = Field(default=None, max_length=500)
    ai_insights: dict | None = None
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


class ClipRerenderRequest(BaseModel):
    start_time: float | None = Field(default=None, ge=0.0)
    end_time: float | None = Field(default=None, gt=0.0)
    caption_style: str | None = Field(default=None, pattern=CAPTION_STYLE_PATTERN)
    framing_mode: str | None = Field(default=None, pattern=FRAMING_MODE_PATTERN)
    hook_overlay: bool | None = None
    hook_banner: str | None = Field(default=None, max_length=80)


class BatchScheduleRequest(BaseModel):
    clip_ids: list[int] = Field(min_length=1)


class ScheduleClipRequest(BaseModel):
    publish_now: bool = False


class ScheduleClipOut(ClipOut):
    job_video_title: str | None = None
    job_youtube_url: str = ""


class StorageStatsOut(BaseModel):
    raw_files: int
    raw_bytes: int
    clip_files: int
    clip_bytes: int
    transcript_files: int


class AiRewriteRequest(BaseModel):
    tone: str = Field(default="curiosity", pattern=AI_REWRITE_TONE_PATTERN)
    instruction: str | None = Field(default=None, max_length=300)


class ClipTranscriptLine(BaseModel):
    start: float
    end: float
    text: str


class ClipTranscriptOut(BaseModel):
    clip_id: int
    start_time: float
    end_time: float
    full_text: str
    lines: list[ClipTranscriptLine]
