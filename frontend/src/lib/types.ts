export type JobStatus =
  | "queued"
  | "downloading"
  | "transcribing"
  | "analyzing"
  | "rendering"
  | "completed"
  | "failed";

export type UploadStatus = "pending" | "scheduled" | "uploaded" | "failed";

export type FramingMode = "center_crop" | "blurred_background";

export type CaptionStyle = "bold_yellow" | "neon_green" | "clean_white" | "none";

export type AiRewriteTone =
  | "curiosity"
  | "bold"
  | "story"
  | "educational"
  | "controversial"
  | "custom";

export interface AiInsights {
  hook_score?: number;
  pacing_score?: number;
  curiosity_score?: number;
  share_score?: number;
  replay_score?: number;
  engagement_label?: string;
  improvement_tip?: string;
  ig_caption?: string;
  ig_hashtags?: string[];
  cover_text?: string;
  cover_offset_sec?: number;
  music_vibe?: string;
}

export interface Clip {
  id: number;
  job_id: number;
  start_time: number;
  end_time: number;
  virality_score: number;
  hook_reason: string;
  hook_banner: string;
  title: string;
  alt_titles: string[];
  description: string;
  hashtags: string[];
  pinned_comment: string;
  ai_insights: AiInsights;
  caption_style: CaptionStyle;
  framing_mode: FramingMode;
  hook_overlay: boolean;
  render_version: number;
  output_path: string | null;
  video_url: string | null;
  scheduled_publish_at: string | null;
  youtube_video_id: string | null;
  upload_status: UploadStatus;
}

export interface ScheduleClip extends Clip {
  job_video_title: string | null;
  job_youtube_url: string;
}

export interface Job {
  id: number;
  youtube_url: string;
  source_video_id: string | null;
  video_title: string | null;
  status: JobStatus;
  progress_percent: number;
  error_message: string | null;
  auto_schedule: boolean;
  clip_count: number;
  framing_mode: FramingMode;
  caption_style: CaptionStyle;
  hook_overlay: boolean;
  custom_prompt: string | null;
  min_duration: number;
  max_duration: number;
  created_at: string;
  clips: Clip[];
}

export interface JobCreatePayload {
  youtube_url: string;
  clip_count: number;
  framing_mode: FramingMode;
  caption_style: CaptionStyle;
  hook_overlay: boolean;
  custom_prompt?: string | null;
  min_duration: number;
  max_duration: number;
  auto_schedule: boolean;
  youtube_cookies?: string | null;
}

export interface BlobJobCreatePayload {
  blob_url: string;
  filename: string;
  clip_count: number;
  framing_mode: FramingMode;
  caption_style: CaptionStyle;
  hook_overlay: boolean;
  custom_prompt?: string | null;
  min_duration: number;
  max_duration: number;
  auto_schedule: boolean;
  youtube_cookies?: string | null;
}

export interface ClipUpdatePayload {
  title?: string;
  description?: string;
  hashtags?: string[];
  hook_banner?: string;
  pinned_comment?: string;
  ai_insights?: Partial<AiInsights>;
  scheduled_publish_at?: string | null;
}

export interface AiRewritePayload {
  tone: AiRewriteTone;
  instruction?: string;
}

export interface ClipTranscriptLine {
  start: number;
  end: number;
  text: string;
}

export interface ClipTranscriptOut {
  clip_id: number;
  start_time: number;
  end_time: number;
  full_text: string;
  lines: ClipTranscriptLine[];
}

export interface ClipRerenderPayload {
  start_time?: number;
  end_time?: number;
  caption_style?: CaptionStyle;
  framing_mode?: FramingMode;
  hook_overlay?: boolean;
  hook_banner?: string;
}

export interface YouTubeAuthStatus {
  authenticated: boolean;
  has_client_secrets: boolean;
  channel_title: string | null;
  channel_thumbnail: string | null;
}

export interface StorageStats {
  raw_files: number;
  raw_bytes: number;
  clip_files: number;
  clip_bytes: number;
  transcript_files: number;
}
