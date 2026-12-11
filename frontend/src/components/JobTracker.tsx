"use client";

import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  Clock,
  Download,
  FileAudio,
  Film,
  KeyRound,
  Loader2,
  RotateCw,
  Upload,
  XCircle,
} from "lucide-react";
import type { Job, JobStatus } from "@/lib/types";

interface JobTrackerProps {
  job: Job;
  onRetryJob: (jobId: number) => void;
  onSwitchToUpload?: () => void;
  onOpenCookies?: () => void;
}

const PIPELINE_STEPS: {
  key: Exclude<JobStatus, "failed">;
  label: string;
  Icon: typeof Clock;
}[] = [
  { key: "queued", label: "Queued", Icon: Clock },
  { key: "downloading", label: "Downloading", Icon: Download },
  { key: "transcribing", label: "Transcribing", Icon: FileAudio },
  { key: "analyzing", label: "AI Analyzing", Icon: Brain },
  { key: "rendering", label: "Rendering 9:16", Icon: Film },
  { key: "completed", label: "Completed", Icon: CheckCircle2 },
];

const CAPTION_LABELS: Record<string, string> = {
  bold_yellow: "Bold Yellow",
  neon_green: "Neon Box",
  clean_white: "Clean White",
  none: "No Captions",
};

export function JobTracker({
  job,
  onRetryJob,
  onSwitchToUpload,
  onOpenCookies,
}: JobTrackerProps) {
  const isFailed = job.status === "failed";
  const isCompleted = job.status === "completed";
  const activeStepIdx = isFailed
    ? Math.max(
        0,
        PIPELINE_STEPS.findIndex((s) =>
          job.progress_percent >= 65
            ? s.key === "rendering"
            : job.progress_percent >= 57
            ? s.key === "analyzing"
            : job.progress_percent >= 20
            ? s.key === "transcribing"
            : job.progress_percent >= 5
            ? s.key === "downloading"
            : s.key === "queued"
        )
      )
    : PIPELINE_STEPS.findIndex((s) => s.key === job.status);

  return (
    <section className="rounded-2xl border border-zinc-800/80 bg-[#0d0f17] p-5 shadow-xl shadow-black/30 sm:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-zinc-800 px-2 py-0.5 text-[11px] font-semibold text-zinc-300">
              Job #{job.id}
            </span>
            <span className="rounded-md border border-zinc-800 bg-[#08090d] px-2 py-0.5 text-[11px] text-zinc-400">
              {job.clip_count} {job.clip_count === 1 ? "clip" : "clips"} ·{" "}
              {job.framing_mode === "blurred_background"
                ? "Blurred BG"
                : "Center Crop"}{" "}
              · {CAPTION_LABELS[job.caption_style] || "Bold Yellow"}
            </span>
            <span className="rounded-md border border-zinc-800 bg-[#08090d] px-2 py-0.5 text-[11px] text-zinc-400">
              {Math.round(job.min_duration || 30)}–{Math.round(job.max_duration || 58)}s
            </span>
            {job.hook_overlay && (
              <span className="rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[11px] font-medium text-indigo-300">
                3s Hook Banner
              </span>
            )}
            {job.auto_schedule && (
              <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                Auto-Pilot
              </span>
            )}
          </div>
          <h3 className="mt-2 truncate text-sm font-semibold text-white sm:text-base">
            {job.video_title || job.youtube_url}
          </h3>
        </div>

        <div className="flex items-center gap-2">
          {isFailed ? (
            <>
              <button
                type="button"
                onClick={() => onRetryJob(job.id)}
                className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-xs font-semibold text-amber-300 transition hover:bg-amber-500/20"
              >
                <RotateCw className="h-3.5 w-3.5" />
                Retry
              </button>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-red-500/30 bg-red-500/10 px-3 py-1 text-xs font-semibold text-red-300">
                <XCircle className="h-3.5 w-3.5" />
                Failed
              </span>
            </>
          ) : isCompleted ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              100% Ready
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-3 py-1 text-xs font-semibold text-indigo-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {job.progress_percent}%
            </span>
          )}
        </div>
      </div>

      {/* Linear Progress Bar */}
      <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-zinc-800/90">
        <div
          className={`h-full rounded-full transition-all duration-500 ${
            isFailed
              ? "bg-red-500"
              : isCompleted
              ? "bg-emerald-500"
              : "bg-gradient-to-r from-indigo-500 via-violet-500 to-fuchsia-500"
          }`}
          style={{ width: `${Math.max(4, Math.min(100, job.progress_percent))}%` }}
        />
      </div>

      {/* 6-Step Stepper */}
      <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        {PIPELINE_STEPS.map((step, idx) => {
          const Icon = step.Icon;
          const isDone =
            isCompleted || (!isFailed && idx < activeStepIdx) || (isFailed && idx < activeStepIdx);
          const isCurrent = !isFailed && !isCompleted && idx === activeStepIdx;
          const isErroredStep = isFailed && idx === activeStepIdx;

          return (
            <div
              key={step.key}
              className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 transition ${
                isErroredStep
                  ? "border-red-500/40 bg-red-500/10 text-red-200"
                  : isDone
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                  : isCurrent
                  ? "border-indigo-500/50 bg-indigo-500/15 text-white shadow-sm shadow-indigo-500/15"
                  : "border-zinc-800/80 bg-[#08090d]/80 text-zinc-500"
              }`}
            >
              <div className="shrink-0">
                {isErroredStep ? (
                  <XCircle className="h-4 w-4 text-red-400" />
                ) : isDone ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                ) : isCurrent ? (
                  <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
                ) : (
                  <Icon className="h-4 w-4 text-zinc-600" />
                )}
              </div>
              <div className="min-w-0">
                <div className="truncate text-xs font-medium">{step.label}</div>
                <div className="text-[10px] opacity-75">
                  {isErroredStep
                    ? "Stopped"
                    : isDone
                    ? "Done"
                    : isCurrent
                    ? "In progress"
                    : "Waiting"}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Error / Warning Message */}
      {job.error_message && (
        <div
          className={`mt-4 flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
            isFailed
              ? "border-red-500/40 bg-red-500/10 text-red-200"
              : "border-amber-500/40 bg-amber-500/10 text-amber-200"
          }`}
        >
          <AlertTriangle
            className={`mt-0.5 h-4 w-4 shrink-0 ${
              isFailed ? "text-red-400" : "text-amber-400"
            }`}
          />
          <div className="min-w-0 flex-1 break-words leading-relaxed">
            <span className="font-semibold">
              {isFailed ? "Pipeline Error: " : "Notice: "}
            </span>
            {job.error_message}
            {isFailed &&
              (onOpenCookies || onSwitchToUpload) &&
              (job.error_message.includes("Upload File") ||
                job.error_message.includes("cookies.txt")) && (
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {onOpenCookies && (
                    <button
                      type="button"
                      onClick={onOpenCookies}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/25 hover:text-white"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>Attach cookies.txt</span>
                    </button>
                  )}
                  {onSwitchToUpload && (
                    <button
                      type="button"
                      onClick={onSwitchToUpload}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/20 px-3 py-1.5 text-[11px] font-semibold text-indigo-200 transition hover:bg-indigo-500/30 hover:text-white"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <span>Switch to Upload File</span>
                    </button>
                  )}
                </div>
              )}
          </div>
        </div>
      )}
    </section>
  );
}
