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

export interface Clip {
  id: number;
  job_id: number;
  start_time: number;
  end_time: number;
  virality_score: number;
  hook_reason: string;
  title: string;
  description: string;
  hashtags: string[];
  output_path: string | null;
  video_url: string | null;
  scheduled_publish_at: string | null;
  youtube_video_id: string | null;
  upload_status: UploadStatus;
}

export interface Job {
  id: number;
  youtube_url: string;
  video_title: string | null;
  status: JobStatus;
  progress_percent: number;
  error_message: string | null;
  auto_schedule: boolean;
  clip_count: number;
  framing_mode: FramingMode;
  created_at: string;
  clips: Clip[];
}

export interface JobCreatePayload {
  youtube_url: string;
  clip_count: number;
  framing_mode: FramingMode;
  auto_schedule: boolean;
}

export interface ClipUpdatePayload {
  title?: string;
  description?: string;
  hashtags?: string[];
  scheduled_publish_at?: string | null;
}

export interface YouTubeAuthStatus {
  authenticated: boolean;
  has_client_secrets: boolean;
  channel_title: string | null;
  channel_thumbnail: string | null;
}
