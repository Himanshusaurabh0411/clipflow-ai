"use client";

import { useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import {
  AlertCircle,
  Check,
  Crop,
  Film,
  History,
  KeyRound,
  Link2,
  Loader2,
  RotateCw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
  Upload,
  Wand2,
} from "lucide-react";
import { ACTIVE_JOB_STATUSES } from "@/lib/api";
import type { CaptionStyle, FramingMode, Job, JobCreatePayload } from "@/lib/types";

interface SubmissionPanelProps {
  autoSchedule: boolean;
  sourceMode?: "url" | "file";
  onSourceModeChange?: (mode: "url" | "file") => void;
  uploadPercent?: number | null;
  youtubeCookies?: string;
  onYouTubeCookiesChange?: (cookies: string) => void;
  showCookiesDrawer?: boolean;
  onToggleCookiesDrawer?: (open: boolean) => void;
  onSubmitJob: (payload: JobCreatePayload) => Promise<void>;
  onUploadJob: (formData: FormData) => Promise<void>;
  submitting: boolean;
  submitError: string | null;
  recentJobs: Job[];
  activeJobId: number | null;
  onSelectJob: (job: Job) => void;
  onRetryJob: (jobId: number) => void;
  onDeleteJob: (jobId: number) => void;
}

const CLIP_COUNTS = [1, 2, 3, 4, 5] as const;

const CAPTION_OPTIONS: { value: CaptionStyle; label: string; hint: string }[] = [
  { value: "bold_yellow", label: "Bold Yellow", hint: "High-retention pop" },
  { value: "neon_green", label: "Neon Box", hint: "Dark badge + green" },
  { value: "clean_white", label: "Clean White", hint: "Minimal creator look" },
  { value: "none", label: "No Captions", hint: "Raw video only" },
];

type DurationPreset = "punchy" | "story";

const DURATION_PRESETS: Record<
  DurationPreset,
  { label: string; min: number; max: number }
> = {
  punchy: { label: "15–30s Punchy", min: 15, max: 30 },
  story: { label: "30–58s Story", min: 30, max: 58 },
};

const AI_ANGLE_PRESETS: { label: string; prompt: string }[] = [
  {
    label: "Podcast Hook",
    prompt: "Find sharp, counter-intuitive quotes, bold claims, and emotional banter.",
  },
  {
    label: "Viral Facts",
    prompt: "Pick surprising stats, myth-busting reveals, and fast high-curiosity insights.",
  },
  {
    label: "How-To / Value",
    prompt: "Extract step-by-step actionable workflows, checklists, and crystal-clear takeaways.",
  },
  {
    label: "Founder Story",
    prompt: "Focus on high-stakes turning points, mistakes made, and concrete business lessons.",
  },
  {
    label: "Hot Take",
    prompt: "Prioritize debate-worthy opinions and contrarian advice that spark comments.",
  },
];

export function SubmissionPanel({
  autoSchedule,
  sourceMode: controlledSourceMode,
  onSourceModeChange,
  uploadPercent,
  youtubeCookies = "",
  onYouTubeCookiesChange,
  showCookiesDrawer,
  onToggleCookiesDrawer,
  onSubmitJob,
  onUploadJob,
  submitting,
  submitError,
  recentJobs,
  activeJobId,
  onSelectJob,
  onRetryJob,
  onDeleteJob,
}: SubmissionPanelProps) {
  const [internalSourceMode, setInternalSourceMode] = useState<"url" | "file">("url");
  const sourceMode = controlledSourceMode ?? internalSourceMode;
  const setSourceMode = (mode: "url" | "file") => {
    setInternalSourceMode(mode);
    onSourceModeChange?.(mode);
  };
  const [internalCookiesOpen, setInternalCookiesOpen] = useState(false);
  const cookiesOpen = showCookiesDrawer ?? internalCookiesOpen;
  const setCookiesOpen = (open: boolean) => {
    setInternalCookiesOpen(open);
    onToggleCookiesDrawer?.(open);
  };
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [clipCount, setClipCount] = useState<number>(3);
  const [durationPreset, setDurationPreset] = useState<DurationPreset>("story");
  const [framingMode, setFramingMode] = useState<FramingMode>("center_crop");
  const [captionStyle, setCaptionStyle] = useState<CaptionStyle>("bold_yellow");
  const [hookOverlay, setHookOverlay] = useState<boolean>(true);
  const [customPrompt, setCustomPrompt] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const handleDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      setSelectedFile(file);
      setLocalError(null);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const { min, max } = DURATION_PRESETS[durationPreset];

    if (sourceMode === "file") {
      if (!selectedFile) {
        setLocalError("Please choose or drop a video file (.mp4, .mov, .mkv, .webm).");
        return;
      }
      setLocalError(null);
      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("clip_count", String(clipCount));
      formData.append("framing_mode", framingMode);
      formData.append("caption_style", captionStyle);
      formData.append("hook_overlay", String(hookOverlay));
      if (customPrompt.trim()) {
        formData.append("custom_prompt", customPrompt.trim());
      }
      formData.append("min_duration", String(min));
      formData.append("max_duration", String(max));
      formData.append("auto_schedule", String(autoSchedule));
      await onUploadJob(formData);
      setSelectedFile(null);
      return;
    }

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
      caption_style: captionStyle,
      hook_overlay: hookOverlay,
      custom_prompt: customPrompt.trim() || null,
      min_duration: min,
      max_duration: max,
      auto_schedule: autoSchedule,
      youtube_cookies: youtubeCookies.trim() || null,
    });
  };

  const handleCookieFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    onYouTubeCookiesChange?.(text.trim());
    e.target.value = "";
  };

  const errorToShow = localError || submitError;

  return (
    <section className="rounded-2xl border border-zinc-800/80 bg-[#0d0f17] p-5 shadow-xl shadow-black/30 sm:p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">
            Create Viral Shorts &amp; Reels
          </h2>
          <p className="text-xs text-zinc-400">
            Ready-to-upload 9:16 1080×1920 clips with AI titles, IG Reels captions,
            cover frames, hashtags &amp; burned-in captions.
          </p>
        </div>

        {/* Source Switcher */}
        <div className="flex items-center gap-1 rounded-xl border border-zinc-800 bg-[#08090d] p-1">
          <button
            type="button"
            onClick={() => {
              setSourceMode("url");
              setLocalError(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              sourceMode === "url"
                ? "bg-indigo-600 text-white"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Link2 className="h-3.5 w-3.5" />
            <span>YouTube URL</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSourceMode("file");
              setLocalError(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              sourceMode === "file"
                ? "bg-indigo-600 text-white"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Upload File</span>
          </button>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Source Input */}
        {sourceMode === "url" ? (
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
                value={youtubeUrl}
                onChange={(e) => {
                  setYoutubeUrl(e.target.value);
                  if (localError) setLocalError(null);
                }}
                placeholder="https://www.youtube.com/watch?v=..."
                className="w-full rounded-xl border border-zinc-800 bg-[#08090d] py-3 pl-10 pr-4 text-sm text-zinc-100 placeholder-zinc-500 transition focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/25"
              />
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-500">
              Note: YouTube blocks some anonymous cloud IP requests. If a link shows a bot check, switch to{" "}
              <button
                type="button"
                onClick={() => {
                  setSourceMode("file");
                  setLocalError(null);
                }}
                className="font-medium text-indigo-400 underline hover:text-indigo-300"
              >
                Upload File
              </button>{" "}
              (direct MP4 works every time).
            </p>
          </div>
        ) : (
          <div>
            <label
              htmlFor="local-video-upload"
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-5 text-center transition ${
                dragActive
                  ? "border-indigo-400 bg-indigo-500/10"
                  : "border-zinc-700 bg-[#08090d] hover:border-zinc-500"
              }`}
            >
              <Upload className="h-5 w-5 text-indigo-400" />
              <div className="text-xs text-zinc-300">
                {selectedFile ? (
                  <span className="font-semibold text-emerald-300">
                    {selectedFile.name} ({(selectedFile.size / (1024 * 1024)).toFixed(1)} MB)
                  </span>
                ) : (
                  <>
                    <span className="font-semibold text-indigo-300">Click to choose</span> or
                    drag &amp; drop MP4 / MOV / MKV / WebM
                  </>
                )}
              </div>
              <input
                id="local-video-upload"
                type="file"
                accept=".mp4,.mov,.mkv,.webm,.m4v,video/*"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  setSelectedFile(f);
                  if (localError) setLocalError(null);
                }}
              />
            </label>
          </div>
        )}

        {/* Primary Options Row */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Clip Count Selector */}
          <div className="lg:col-span-3">
            <span className="mb-1.5 block text-xs font-medium text-zinc-300">
              Clip Count
            </span>
            <div className="grid grid-cols-5 gap-1 rounded-xl border border-zinc-800 bg-[#08090d] p-1">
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
          <div className="lg:col-span-4">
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
                <span>Blurred BG</span>
              </button>
            </div>
          </div>

          {/* Target Duration Preset */}
          <div className="lg:col-span-2">
            <span className="mb-1.5 block text-xs font-medium text-zinc-300">
              Clip Length
            </span>
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-zinc-800 bg-[#08090d] p-1">
              {(["punchy", "story"] as DurationPreset[]).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setDurationPreset(preset)}
                  className={`rounded-lg px-2 py-2 text-[11px] font-medium transition ${
                    durationPreset === preset
                      ? "bg-indigo-600 text-white shadow-sm shadow-indigo-600/30"
                      : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200"
                  }`}
                >
                  {preset === "punchy" ? "15–30s" : "30–58s"}
                </button>
              ))}
            </div>
          </div>

          {/* Submit CTA */}
          <div className="flex items-end lg:col-span-3">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 via-violet-600 to-fuchsia-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/25 transition hover:brightness-110 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 focus:ring-offset-[#0d0f17] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>
                    {typeof uploadPercent === "number"
                      ? `Uploading ${uploadPercent}%...`
                      : "Starting..."}
                  </span>
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  <span>Generate Shorts</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Pro Retention & Caption Controls */}
        <div className="rounded-xl border border-zinc-800/80 bg-[#08090d]/70 p-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                <Type className="h-3.5 w-3.5 text-indigo-400" />
                Captions:
              </span>
              {CAPTION_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  title={opt.hint}
                  onClick={() => setCaptionStyle(opt.value)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                    captionStyle === opt.value
                      ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-200"
                      : "border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setHookOverlay(!hookOverlay)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                  hookOverlay
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : "border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Wand2 className="h-3 w-3" />
                <span>3s Hook Banner: {hookOverlay ? "ON" : "OFF"}</span>
              </button>

              <button
                type="button"
                onClick={() => setCookiesOpen(!cookiesOpen)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                  youtubeCookies.trim()
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : cookiesOpen
                    ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-200"
                    : "border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {youtubeCookies.trim() ? (
                  <Check className="h-3 w-3" />
                ) : (
                  <KeyRound className="h-3 w-3" />
                )}
                <span>
                  {youtubeCookies.trim() ? "cookies.txt Loaded" : "YouTube cookies.txt"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setShowAdvanced(!showAdvanced)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-400 transition hover:text-zinc-200"
              >
                <SlidersHorizontal className="h-3 w-3" />
                <span>{showAdvanced ? "Hide AI Prompt" : "AI Focus Prompt"}</span>
              </button>
            </div>
          </div>

          {cookiesOpen && (
            <div className="mt-3 space-y-2 border-t border-zinc-800/80 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-zinc-300">
                  YouTube Netscape <code className="text-indigo-300">cookies.txt</code> (for YouTube URLs on Vercel)
                </span>
                <div className="flex items-center gap-2">
                  <label className="cursor-pointer rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-[10px] font-semibold text-indigo-200 hover:bg-indigo-500/25">
                    Load cookies.txt file
                    <input
                      type="file"
                      accept=".txt,text/plain"
                      onChange={handleCookieFile}
                      className="sr-only"
                    />
                  </label>
                  {youtubeCookies.trim() && (
                    <button
                      type="button"
                      onClick={() => onYouTubeCookiesChange?.("")}
                      className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[10px] text-zinc-400 hover:text-red-300"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <textarea
                rows={3}
                value={youtubeCookies}
                onChange={(e) => onYouTubeCookiesChange?.(e.target.value)}
                placeholder="# Netscape HTTP Cookie File — paste cookies.txt contents or click 'Load cookies.txt file' above (kept only in your browser)"
                className="w-full resize-none rounded-lg border border-zinc-800 bg-[#0d0f17] px-3 py-2 font-mono text-[11px] text-zinc-200 placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>
          )}

          {showAdvanced && (
            <div className="mt-3 space-y-2 border-t border-zinc-800/80 pt-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  AI Quick Presets:
                </span>
                {AI_ANGLE_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setCustomPrompt(preset.prompt)}
                    className={`rounded-md border px-2 py-0.5 text-[10px] font-medium transition ${
                      customPrompt.trim() === preset.prompt
                        ? "border-fuchsia-500/50 bg-fuchsia-500/15 text-fuchsia-200"
                        : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <div>
                <label
                  htmlFor="custom-prompt"
                  className="mb-1 block text-[11px] font-medium text-zinc-400"
                >
                  Custom AI Focus Instructions (optional)
                </label>
                <input
                  id="custom-prompt"
                  type="text"
                  maxLength={400}
                  value={customPrompt}
                  onChange={(e) => setCustomPrompt(e.target.value)}
                  placeholder="e.g., Focus on actionable AI workflows, contrarian opinions, or skip intro banter"
                  className="w-full rounded-lg border border-zinc-800 bg-[#0d0f17] px-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>
          )}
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
          <div className="mb-2 flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            <span className="inline-flex items-center gap-1.5">
              <History className="h-3.5 w-3.5" />
              <span>Recent Jobs ({recentJobs.length})</span>
            </span>
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {recentJobs.map((j) => {
              const selected = j.id === activeJobId;
              const isActive = ACTIVE_JOB_STATUSES.has(j.status);
              const statusDot =
                j.status === "completed"
                  ? "bg-emerald-400"
                  : j.status === "failed"
                  ? "bg-red-400"
                  : "bg-indigo-400 animate-pulse";
              return (
                <div
                  key={j.id}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition ${
                    selected
                      ? "border-indigo-500/50 bg-indigo-500/15 text-white"
                      : "border-zinc-800 bg-[#08090d] text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectJob(j)}
                    className="inline-flex max-w-[220px] items-center gap-2 text-left"
                  >
                    <span className={`h-2 w-2 shrink-0 rounded-full ${statusDot}`} />
                    <span className="truncate font-medium">
                      #{j.id} {j.video_title || j.youtube_url}
                    </span>
                  </button>
                  {j.status === "failed" && (
                    <button
                      type="button"
                      onClick={() => onRetryJob(j.id)}
                      title="Retry failed job (uses cached video & transcript)"
                      className="rounded p-0.5 text-amber-400 transition hover:bg-amber-500/15"
                    >
                      <RotateCw className="h-3 w-3" />
                    </button>
                  )}
                  {!isActive && (
                    <button
                      type="button"
                      onClick={() => onDeleteJob(j.id)}
                      title="Delete job & rendered clips"
                      className="rounded p-0.5 text-zinc-500 transition hover:bg-red-500/15 hover:text-red-400"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
