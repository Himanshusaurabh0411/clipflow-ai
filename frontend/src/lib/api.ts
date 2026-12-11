import type {
  AiRewritePayload,
  BlobJobCreatePayload,
  Clip,
  ClipRerenderPayload,
  ClipTranscriptOut,
  ClipUpdatePayload,
  Job,
  JobCreatePayload,
  ScheduleClip,
  StorageStats,
  YouTubeAuthStatus,
} from "./types";

function resolveApiBase(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (configured) {
    return configured.replace(/\/$/, "");
  }
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      return "http://localhost:8000";
    }
    return "";
  }
  return "";
}

export const API_BASE = resolveApiBase();

export function getApiBase(): string {
  return resolveApiBase();
}

export const ACTIVE_JOB_STATUSES = new Set([
  "queued",
  "downloading",
  "transcribing",
  "analyzing",
  "rendering",
]);

async function parseError(res: Response): Promise<string> {
  let message = `Request failed (${res.status})`;
  try {
    const data = await res.json();
    if (typeof data?.detail === "string") {
      message = data.detail;
    } else if (Array.isArray(data?.detail) && data.detail[0]?.msg) {
      message = data.detail[0].msg;
    }
  } catch {
    // ignore non-JSON error bodies
  }
  return message;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const res = await fetch(`${getApiBase()}${path}`, {
    ...init,
    headers: {
      ...(isFormData ? {} : { "Content-Type": "application/json" }),
      ...(init?.headers || {}),
    },
    cache: "no-store",
  });

  if (!res.ok) {
    throw new ApiError(await parseError(res), res.status);
  }

  return (await res.json()) as T;
}

export function getMediaUrl(videoUrl: string | null): string | null {
  if (!videoUrl) return null;
  if (videoUrl.startsWith("http://") || videoUrl.startsWith("https://")) {
    return videoUrl;
  }
  return `${getApiBase()}${videoUrl.startsWith("/") ? "" : "/"}${videoUrl}`;
}

export function getClipCoverUrl(clipId: number, offsetSec?: number): string {
  const qs =
    typeof offsetSec === "number" && Number.isFinite(offsetSec)
      ? `?offset=${encodeURIComponent(offsetSec.toFixed(2))}`
      : "";
  return `${getApiBase()}/api/clips/${clipId}/cover.jpg${qs}`;
}

export function getYouTubeLoginUrl(): string {
  return `${getApiBase()}/api/auth/youtube/login`;
}

export function fetchHealth(): Promise<{ ok: boolean; vercel?: boolean }> {
  return request<{ ok: boolean; vercel?: boolean }>("/api/health");
}

export function fetchYouTubeStatus(): Promise<YouTubeAuthStatus> {
  return request<YouTubeAuthStatus>("/api/auth/youtube/status");
}

export function logoutYouTube(): Promise<YouTubeAuthStatus> {
  return request<YouTubeAuthStatus>("/api/auth/youtube/logout", {
    method: "POST",
  });
}

export function createJob(payload: JobCreatePayload): Promise<Job> {
  return request<Job>("/api/jobs", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function createBlobJob(payload: BlobJobCreatePayload): Promise<Job> {
  return request<Job>("/api/jobs/upload-blob", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function triggerJobWorkflow(
  jobId: number,
  youtubeCookies?: string | null
): Promise<void> {
  const res = await fetch("/api/jobs/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jobId,
      ...(youtubeCookies ? { youtubeCookies } : {}),
    }),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(await parseError(res));
  }
}

export function uploadLocalJob(formData: FormData): Promise<Job> {
  return request<Job>("/api/jobs/upload", {
    method: "POST",
    body: formData,
  });
}

export function listJobs(limit = 20): Promise<Job[]> {
  return request<Job[]>(`/api/jobs?limit=${limit}`);
}

export function fetchJob(jobId: number): Promise<Job> {
  return request<Job>(`/api/jobs/${jobId}`);
}

export function retryJob(jobId: number): Promise<Job> {
  return request<Job>(`/api/jobs/${jobId}/retry`, {
    method: "POST",
  });
}

export function deleteJob(jobId: number): Promise<{ deleted: boolean; job_id: number }> {
  return request<{ deleted: boolean; job_id: number }>(`/api/jobs/${jobId}`, {
    method: "DELETE",
  });
}

export function updateClip(
  clipId: number,
  payload: ClipUpdatePayload
): Promise<Clip> {
  return request<Clip>(`/api/clips/${clipId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function rerenderClip(
  clipId: number,
  payload: ClipRerenderPayload
): Promise<Clip> {
  return request<Clip>(`/api/clips/${clipId}/rerender`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function aiRewriteClip(
  clipId: number,
  payload: AiRewritePayload
): Promise<Clip> {
  return request<Clip>(`/api/clips/${clipId}/ai-rewrite`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function fetchClipTranscript(clipId: number): Promise<ClipTranscriptOut> {
  return request<ClipTranscriptOut>(`/api/clips/${clipId}/transcript`);
}

export function scheduleClip(clipId: number, publishNow = false): Promise<Clip> {
  return request<Clip>(`/api/clips/${clipId}/schedule`, {
    method: "POST",
    body: JSON.stringify({ publish_now: publishNow }),
  });
}

export function scheduleBatch(clipIds: number[]): Promise<Clip[]> {
  return request<Clip[]>("/api/clips/schedule-batch", {
    method: "POST",
    body: JSON.stringify({ clip_ids: clipIds }),
  });
}

export function fetchScheduleQueue(): Promise<ScheduleClip[]> {
  return request<ScheduleClip[]>("/api/schedule");
}

export function fetchStorageStats(): Promise<StorageStats> {
  return request<StorageStats>("/api/storage/stats");
}

export function cleanupRawStorage(): Promise<StorageStats> {
  return request<StorageStats>("/api/storage/cleanup", {
    method: "POST",
  });
}

/** Convert ISO-8601 UTC string from API into local `YYYY-MM-DDTHH:mm` for `<input type="datetime-local" />`. */
export function isoToLocalInput(isoString: string | null): string {
  if (!isoString) return "";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

/** Convert `<input type="datetime-local" />` string to ISO-8601 UTC string. */
export function localInputToIso(localValue: string): string | null {
  if (!localValue) return null;
  const d = new Date(localValue);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export function formatSeconds(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function formatIstSlot(isoString: string | null): string {
  if (!isoString) return "Not scheduled";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "Invalid date";
  return (
    new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(d) + " IST"
  );
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function parseHashtagInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\s,]+/)) {
    const clean = part.trim();
    if (!clean) continue;
    const tag = clean.startsWith("#") ? clean : `#${clean}`;
    const lower = tag.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(tag);
    }
  }
  return out;
}
