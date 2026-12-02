"use client";

import { useState, type FormEvent } from "react";
import {
  AlertCircle,
  Bot,
  Crop,
  Film,
  History,
  Link2,
  Loader2,
  Sparkles,
} from "lucide-react";
import type { FramingMode, Job } from "@/lib/types";

interface SubmissionPanelProps {
  autoSchedule: boolean;
  onToggleAutoSchedule: (next: boolean) => void;
  onSubmitJob: (payload: {
    youtube_url: string;
    clip_count: number;
    framing_mode: FramingMode;
    auto_schedule: boolean;
  }) => Promise<void>;
  submitting: boolean;
  submitError: string | null;
  recentJobs: Job[];
  activeJobId: number | null;
  onSelectJob: (job: Job) => void;
}

const CLIP_COUNTS = [1, 2, 3, 4, 5] as const;

export function SubmissionPanel({
  autoSchedule,
  onToggleAutoSchedule,
  onSubmitJob,
  submitting,
  submitError,
  recentJobs,
  activeJobId,
  onSelectJob,
}: SubmissionPanelProps) {
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [clipCount, setClipCount] = useState<number>(3);
  const [framingMode, setFramingMode] = useState<FramingMode>("center_crop");
  const [localError, setLocalError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = youtubeUrl.trim();
    if (!trimmed) {
      setLocalError("Please paste a YouTube video URL.");
      return;
    }
    setLocalError(null);
    await onSubmitJob({
      youtube_url: trimmed,
      clip_count: clipCount,
      framing_mode: framingMode,
      auto_schedule: autoSchedule,
    });
  };

  const errorToShow = localError || submitError;

  return (
    <section className="rounded-2xl border border-zinc-800/80 bg-[#0d0f17] p-5 shadow-xl shadow-black/30 sm:p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-white">
            Create Viral Shorts
          </h2>
          <p className="text-xs text-zinc-400">
            Paste any long-form YouTube link. Gemini AI extracts top hooks,
            burns animated captions, and frames 9:16 vertical clips.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onToggleAutoSchedule(!autoSchedule)}
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition ${
            autoSchedule
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
              : "border-zinc-700 bg-zinc-800/70 text-zinc-300 hover:border-zinc-600"
          }`}
        >
          <Bot className="h-3.5 w-3.5" />
          <span>
            Auto-Pilot: {autoSchedule ? "ON (Auto-Schedule)" : "OFF (Review First)"}
          </span>
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        {/* YouTube URL Input */}
        <div>
          <label
            htmlFor="youtube-url"
            className="mb-1.5 block text-xs font-medium text-zinc-300"
          >
            YouTube Video URL
          </label>
          <div className="relative">
            <Link2 className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
            <input
              id="youtube-url"
              type="url"
              required
              value={youtubeUrl}
              onChange={(e) => {
                setYoutubeUrl(e.target.value);
                if (localError) setLocalError(null);
              }}
              placeholder="https://www.youtube.com/watch?v=..."
              className="w-full rounded-xl border border-zinc-800 bg-[#08090d] py-3 pl-10 pr-4 text-sm text-zinc-100 placeholder-zinc-500 transition focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/25"
            />
          </div>
        </div>

        {/* Options Row */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Clip Count Selector */}
          <div className="lg:col-span-4">
            <span className="mb-1.5 block text-xs font-medium text-zinc-300">
              Clip Count
            </span>
            <div className="grid grid-cols-5 gap-1.5 rounded-xl border border-zinc-800 bg-[#08090d] p-1">
              {CLIP_COUNTS.map((count) => {
                const active = clipCount === count;
                return (
                  <button
                    key={count}
                    type="button"
                    onClick={() => setClipCount(count)}
                    className={`rounded-lg py-2 text-xs font-semibold transition ${
                      active
                        ? "bg-indigo-600 text-white shadow-sm shadow-indigo-600/30"
                        : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200"
                    }`}
                  >
                    {count}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Framing Mode Toggle */}
          <div className="lg:col-span-5">
            <span className="mb-1.5 block text-xs font-medium text-zinc-300">
              9:16 Framing Mode
            </span>
            <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-zinc-800 bg-[#08090d] p-1">
              <button
                type="button"
                onClick={() => setFramingMode("center_crop")}
                className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition ${
                  framingMode === "center_crop"
                    ? "bg-indigo-600 text-white shadow-sm shadow-indigo-600/30"
                    : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200"
                }`}
              >
                <Crop className="h-3.5 w-3.5" />
                <span>Center Crop</span>
              </button>
              <button
                type="button"
                onClick={() => setFramingMode("blurred_background")}
                className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition ${
                  framingMode === "blurred_background"
                    ? "bg-indigo-600 text-white shadow-sm shadow-indigo-600/30"
                    : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200"
                }`}
              >
                <Film className="h-3.5 w-3.5" />
                <span>Blurred Background</span>
              </button>
            </div>
          </div>

          {/* Submit CTA */}
          <div className="flex items-end lg:col-span-3">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 via-violet-600 to-fuchsia-600 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-600/25 transition hover:brightness-110 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 focus:ring-offset-[#0d0f17] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Starting Job...</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  <span>Generate &amp; Automate</span>
                </>
              )}
            </button>
          </div>
        </div>

        {errorToShow && (
          <div className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300">
            <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
            <span>{errorToShow}</span>
          </div>
        )}
      </form>

      {/* Recent Jobs Switcher */}
      {recentJobs.length > 0 && (
        <div className="mt-5 border-t border-zinc-800/80 pt-4">
          <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            <History className="h-3.5 w-3.5" />
            <span>Recent Jobs</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {recentJobs.slice(0, 6).map((j) => {
              const selected = j.id === activeJobId;
              const statusDot =
                j.status === "completed"
                  ? "bg-emerald-400"
                  : j.status === "failed"
                  ? "bg-red-400"
                  : "bg-indigo-400 animate-pulse";
              return (
                <button
                  key={j.id}
                  type="button"
                  onClick={() => onSelectJob(j)}
                  className={`inline-flex max-w-[260px] items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition ${
                    selected
                      ? "border-indigo-500/50 bg-indigo-500/15 text-white"
                      : "border-zinc-800 bg-[#08090d] text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                  }`}
                >
                  <span className={`h-2 w-2 shrink-0 rounded-full ${statusDot}`} />
                  <span className="truncate font-medium">
                    #{j.id} {j.video_title || j.youtube_url}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
