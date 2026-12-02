"use client";

import { useEffect, useState } from "react";
import {
  AlertCircle,
  CalendarClock,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  Flame,
  Hash,
  Loader2,
  Save,
  Send,
  Sparkles,
} from "lucide-react";
import {
  formatIstSlot,
  formatSeconds,
  getMediaUrl,
  isoToLocalInput,
  localInputToIso,
  parseHashtagInput,
  scheduleClip,
  updateClip,
} from "@/lib/api";
import type { Clip } from "@/lib/types";

interface ClipCardProps {
  clip: Clip;
  youtubeConnected: boolean;
  isSchedulingExternally: boolean;
  onClipUpdated: (updated: Clip) => void;
  onClipSchedulingStarted: (clipId: number) => void;
  registerFlush?: (clipId: number, fn: (() => Promise<boolean>) | null) => void;
}

export function ClipCard({
  clip,
  youtubeConnected,
  isSchedulingExternally,
  onClipUpdated,
  onClipSchedulingStarted,
  registerFlush,
}: ClipCardProps) {
  const [title, setTitle] = useState(clip.title);
  const [description, setDescription] = useState(clip.description);
  const [hashtagsRaw, setHashtagsRaw] = useState(clip.hashtags.join(" "));
  const [scheduledLocal, setScheduledLocal] = useState(
    isoToLocalInput(clip.scheduled_publish_at)
  );

  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync local form state when backend refreshes clip (unless user is actively editing)
  useEffect(() => {
    setTitle(clip.title);
    setDescription(clip.description);
    setHashtagsRaw(clip.hashtags.join(" "));
    setScheduledLocal(isoToLocalInput(clip.scheduled_publish_at));
  }, [
    clip.id,
    clip.title,
    clip.description,
    clip.hashtags,
    clip.scheduled_publish_at,
  ]);

  const isLocked =
    clip.upload_status === "scheduled" || clip.upload_status === "uploaded";
  const isBusy = scheduling || isSchedulingExternally;
  const mediaSrc = getMediaUrl(clip.video_url);
  const durationSec = Math.max(0, clip.end_time - clip.start_time);

  const parsedTags = parseHashtagInput(hashtagsRaw);
  const isDirty =
    title !== clip.title ||
    description !== clip.description ||
    parsedTags.join(" ") !== clip.hashtags.join(" ") ||
    scheduledLocal !== isoToLocalInput(clip.scheduled_publish_at);

  const scoreTone =
    clip.virality_score >= 85
      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
      : clip.virality_score >= 70
      ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
      : "border-sky-500/40 bg-sky-500/15 text-sky-300";

  const handleSave = async (): Promise<Clip | null> => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("Title cannot be empty (1–60 characters).");
      return null;
    }
    setError(null);
    setSaving(true);
    try {
      const updated = await updateClip(clip.id, {
        title: trimmedTitle.slice(0, 60),
        description,
        hashtags: parsedTags,
        scheduled_publish_at: localInputToIso(scheduledLocal),
      });
      onClipUpdated(updated);
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1800);
      return updated;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save changes.");
      return null;
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!registerFlush) return;
    registerFlush(clip.id, async () => {
      if (!isDirty || isLocked) return true;
      const saved = await handleSave();
      return saved !== null;
    });
    return () => registerFlush(clip.id, null);
  });

  const handleSchedule = async () => {
    if (!youtubeConnected) {
      setError("Connect your YouTube channel in the top bar first.");
      return;
    }
    setError(null);
    setScheduling(true);
    try {
      if (isDirty) {
        const saved = await handleSave();
        if (!saved) {
          setScheduling(false);
          return;
        }
      }
      const queued = await scheduleClip(clip.id);
      onClipUpdated(queued);
      onClipSchedulingStarted(clip.id);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to schedule clip."
      );
    } finally {
      setScheduling(false);
    }
  };

  const handleDownload = async () => {
    if (!mediaSrc) return;
    setError(null);
    setDownloading(true);
    try {
      const res = await fetch(mediaSrc);
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const safeName = (title || `clip-${clip.id}`)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = `${safeName || `clip-${clip.id}`}.mp4`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to download MP4."
      );
    } finally {
      setDownloading(false);
    }
  };

  return (
    <article className="flex flex-col overflow-hidden rounded-2xl border border-zinc-800/80 bg-[#0d0f17] shadow-xl shadow-black/30">
      {/* Vertical 9:16 Video Player */}
      <div className="relative bg-black">
        <div className="mx-auto aspect-[9/16] w-full max-w-[320px] bg-black">
          {mediaSrc ? (
            <video
              src={mediaSrc}
              controls
              playsInline
              preload="metadata"
              className="h-full w-full object-contain"
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-xs text-zinc-500">
              <Loader2 className="h-5 w-5 animate-spin text-zinc-600" />
              <span>Rendering clip...</span>
            </div>
          )}
        </div>

        {/* Top Badges Overlay */}
        <div className="pointer-events-none absolute inset-x-3 top-3 flex items-start justify-between gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-bold backdrop-blur-md ${scoreTone}`}
          >
            <Flame className="h-3.5 w-3.5" />
            {clip.virality_score}/100
          </span>

          <span className="rounded-full border border-zinc-700/80 bg-black/70 px-2.5 py-1 text-[11px] font-medium text-zinc-200 backdrop-blur-md">
            {formatSeconds(durationSec)} · {formatSeconds(clip.start_time)}–
            {formatSeconds(clip.end_time)}
          </span>
        </div>
      </div>

      {/* Metadata & Inline Editor */}
      <div className="flex flex-1 flex-col gap-3.5 p-4">
        {/* Status + Hook Reason */}
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
            Clip #{clip.id}
          </span>
          {clip.upload_status === "scheduled" ||
          clip.upload_status === "uploaded" ? (
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                <CheckCircle2 className="h-3 w-3" />
                {clip.upload_status === "uploaded" ? "Uploaded" : "Scheduled"}
              </span>
              {clip.youtube_video_id && (
                <a
                  href={`https://youtube.com/shorts/${clip.youtube_video_id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-400 hover:text-indigo-300"
                >
                  <span>Studio / Short</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          ) : clip.upload_status === "failed" ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-red-500/30 bg-red-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-red-300">
              <AlertCircle className="h-3 w-3" />
              Upload Failed
            </span>
          ) : isBusy ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-300">
              <Loader2 className="h-3 w-3 animate-spin" />
              Uploading...
            </span>
          ) : (
            <span className="rounded-full border border-zinc-700 bg-zinc-800/70 px-2.5 py-0.5 text-[11px] font-medium text-zinc-300">
              Ready to Schedule
            </span>
          )}
        </div>

        {clip.hook_reason && (
          <div className="flex items-start gap-2 rounded-xl border border-indigo-500/20 bg-indigo-500/5 px-3 py-2 text-xs text-zinc-300">
            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" />
            <p className="leading-relaxed">{clip.hook_reason}</p>
          </div>
        )}

        {/* Title */}
        <div>
          <div className="mb-1 flex items-center justify-between">
            <label
              htmlFor={`title-${clip.id}`}
              className="text-[11px] font-medium text-zinc-400"
            >
              Short Title
            </label>
            <span
              className={`text-[10px] ${
                title.length >= 55 ? "text-amber-400" : "text-zinc-500"
              }`}
            >
              {title.length}/60
            </span>
          </div>
          <input
            id={`title-${clip.id}`}
            type="text"
            maxLength={60}
            disabled={isLocked}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full rounded-lg border border-zinc-800 bg-[#08090d] px-3 py-2 text-xs font-medium text-zinc-100 placeholder-zinc-500 focus:border-indigo-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />
        </div>

        {/* Description */}
        <div>
          <label
            htmlFor={`desc-${clip.id}`}
            className="mb-1 block text-[11px] font-medium text-zinc-400"
          >
            Description
          </label>
          <textarea
            id={`desc-${clip.id}`}
            rows={3}
            disabled={isLocked}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full resize-none rounded-lg border border-zinc-800 bg-[#08090d] px-3 py-2 text-xs leading-relaxed text-zinc-200 placeholder-zinc-500 focus:border-indigo-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />
        </div>

        {/* Hashtags */}
        <div>
          <label
            htmlFor={`tags-${clip.id}`}
            className="mb-1 flex items-center gap-1 text-[11px] font-medium text-zinc-400"
          >
            <Hash className="h-3 w-3" />
            <span>Hashtags</span>
          </label>
          <input
            id={`tags-${clip.id}`}
            type="text"
            disabled={isLocked}
            value={hashtagsRaw}
            onChange={(e) => setHashtagsRaw(e.target.value)}
            placeholder="#shorts #viral #podcast"
            className="w-full rounded-lg border border-zinc-800 bg-[#08090d] px-3 py-2 text-xs text-zinc-200 placeholder-zinc-500 focus:border-indigo-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />
          {parsedTags.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {parsedTags.slice(0, 8).map((tag) => (
                <span
                  key={tag}
                  className="rounded-md bg-zinc-800/80 px-1.5 py-0.5 text-[10px] text-zinc-300"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Scheduled Publish Time */}
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <label
              htmlFor={`sched-${clip.id}`}
              className="flex items-center gap-1 text-[11px] font-medium text-zinc-400"
            >
              <CalendarClock className="h-3 w-3" />
              <span>Publish Time</span>
            </label>
            <span className="text-[10px] text-indigo-300/90">
              {formatIstSlot(
                localInputToIso(scheduledLocal) || clip.scheduled_publish_at
              )}
            </span>
          </div>
          <input
            id={`sched-${clip.id}`}
            type="datetime-local"
            disabled={isLocked}
            value={scheduledLocal}
            onChange={(e) => setScheduledLocal(e.target.value)}
            className="w-full rounded-lg border border-zinc-800 bg-[#08090d] px-3 py-2 text-xs text-zinc-200 focus:border-indigo-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-[11px] text-red-300">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        {/* Footer Actions */}
        <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={handleDownload}
            disabled={!mediaSrc || downloading}
            title="Download 9:16 MP4 for manual YouTube upload"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800/80 px-3 py-2 text-xs font-medium text-zinc-200 transition hover:border-zinc-600 hover:bg-zinc-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {downloading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            <span>Download MP4</span>
          </button>

          {!isLocked && (
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || (!isDirty && !savedFlash)}
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                savedFlash
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : isDirty
                  ? "border-zinc-600 bg-zinc-800 text-white hover:bg-zinc-700"
                  : "border-zinc-800 bg-zinc-900/60 text-zinc-500"
              } disabled:cursor-not-allowed`}
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : savedFlash ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>{savedFlash ? "Saved" : "Save"}</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleSchedule}
            disabled={isLocked || isBusy || !mediaSrc}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
              isLocked
                ? "border border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "bg-indigo-600 text-white shadow-md shadow-indigo-600/20 hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
            }`}
          >
            {isLocked ? (
              <>
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>
                  {clip.upload_status === "uploaded"
                    ? "Published on YouTube"
                    : "Scheduled on YouTube"}
                </span>
              </>
            ) : isBusy ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Scheduling...</span>
              </>
            ) : (
              <>
                <Send className="h-3.5 w-3.5" />
                <span>Schedule Clip</span>
              </>
            )}
          </button>
        </div>
      </div>
    </article>
  );
}
