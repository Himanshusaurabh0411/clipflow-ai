"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Flame,
  Hash,
  Image as ImageIcon,
  Instagram,
  Loader2,
  MessageSquareQuote,
  Music2,
  RefreshCw,
  Save,
  Scissors,
  Send,
  Sparkles,
  Wand2,
  Youtube,
  Zap,
} from "lucide-react";
import {
  aiRewriteClip,
  fetchClipTranscript,
  formatIstSlot,
  formatSeconds,
  getClipCoverUrl,
  getMediaUrl,
  isoToLocalInput,
  localInputToIso,
  parseHashtagInput,
  rerenderClip,
  scheduleClip,
  updateClip,
} from "@/lib/api";
import type {
  AiRewriteTone,
  CaptionStyle,
  Clip,
  ClipTranscriptOut,
  FramingMode,
} from "@/lib/types";

interface ClipCardProps {
  clip: Clip;
  youtubeConnected: boolean;
  isSchedulingExternally: boolean;
  onClipUpdated: (updated: Clip) => void;
  onClipSchedulingStarted: (clipId: number) => void;
  registerFlush?: (clipId: number, fn: (() => Promise<boolean>) | null) => void;
}

const CAPTION_CHOICES: { value: CaptionStyle; label: string }[] = [
  { value: "bold_yellow", label: "Bold Yellow" },
  { value: "neon_green", label: "Neon Box" },
  { value: "clean_white", label: "Clean White" },
  { value: "none", label: "No Captions" },
];

const AI_REWRITE_TONES: { value: AiRewriteTone; label: string }[] = [
  { value: "curiosity", label: "Curiosity" },
  { value: "bold", label: "Bold Hook" },
  { value: "story", label: "Story" },
  { value: "educational", label: "Educational" },
  { value: "controversial", label: "Debate" },
  { value: "custom", label: "Custom" },
];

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
  const [pinnedComment, setPinnedComment] = useState(clip.pinned_comment || "");
  const [platformTab, setPlatformTab] = useState<"youtube" | "instagram">(
    "youtube"
  );
  const [igCaption, setIgCaption] = useState(
    clip.ai_insights?.ig_caption || clip.description || ""
  );
  const [igTagsRaw, setIgTagsRaw] = useState(
    (clip.ai_insights?.ig_hashtags || clip.hashtags || []).join(" ")
  );
  const [coverText, setCoverText] = useState(
    clip.ai_insights?.cover_text || clip.hook_banner || ""
  );
  const [scheduledLocal, setScheduledLocal] = useState(
    isoToLocalInput(clip.scheduled_publish_at)
  );

  // Trim & visual studio state
  const [showStudio, setShowStudio] = useState(false);
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [trimStart, setTrimStart] = useState<number>(clip.start_time);
  const [trimEnd, setTrimEnd] = useState<number>(clip.end_time);
  const [captionStyle, setCaptionStyle] = useState<CaptionStyle>(
    clip.caption_style || "bold_yellow"
  );
  const [framingMode, setFramingMode] = useState<FramingMode>(
    clip.framing_mode || "center_crop"
  );
  const [hookOverlay, setHookOverlay] = useState<boolean>(
    clip.hook_overlay ?? true
  );
  const [hookBanner, setHookBanner] = useState<string>(clip.hook_banner || "");

  // AI tools state
  const [showInsights, setShowInsights] = useState(false);
  const [showAiRewrite, setShowAiRewrite] = useState(false);
  const [rewriteTone, setRewriteTone] = useState<AiRewriteTone>("curiosity");
  const [rewriteInstruction, setRewriteInstruction] = useState("");
  const [rewriting, setRewriting] = useState(false);
  const [showTranscript, setShowTranscript] = useState(false);
  const [transcript, setTranscript] = useState<ClipTranscriptOut | null>(null);
  const [loadingTranscript, setLoadingTranscript] = useState(false);
  const [copiedKey, setCopiedKey] = useState<
    "comment" | "script" | "yt_pack" | "ig_pack" | null
  >(null);

  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [rerendering, setRerendering] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadingCover, setDownloadingCover] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isLocked =
    clip.upload_status === "scheduled" || clip.upload_status === "uploaded";
  const isBusy = scheduling || isSchedulingExternally;
  const mediaSrc = getMediaUrl(clip.video_url);
  const durationSec = Math.max(0, clip.end_time - clip.start_time);
  const draftDuration = Math.max(0, trimEnd - trimStart);

  const parsedTags = parseHashtagInput(hashtagsRaw);
  const parsedIgTags = parseHashtagInput(igTagsRaw);
  const baselineIgCaption =
    clip.ai_insights?.ig_caption || clip.description || "";
  const baselineIgTags = (
    clip.ai_insights?.ig_hashtags || clip.hashtags || []
  ).join(" ");
  const baselineCoverText =
    clip.ai_insights?.cover_text || clip.hook_banner || "";

  const isDirty =
    title !== clip.title ||
    description !== clip.description ||
    parsedTags.join(" ") !== clip.hashtags.join(" ") ||
    pinnedComment !== (clip.pinned_comment || "") ||
    igCaption !== baselineIgCaption ||
    parsedIgTags.join(" ") !== baselineIgTags ||
    coverText !== baselineCoverText ||
    scheduledLocal !== isoToLocalInput(clip.scheduled_publish_at);

  const isStudioDirty =
    trimStart !== clip.start_time ||
    trimEnd !== clip.end_time ||
    captionStyle !== (clip.caption_style || "bold_yellow") ||
    framingMode !== (clip.framing_mode || "center_crop") ||
    hookOverlay !== (clip.hook_overlay ?? true) ||
    hookBanner !== (clip.hook_banner || "");

  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;
  const isStudioDirtyRef = useRef(isStudioDirty);
  isStudioDirtyRef.current = isStudioDirty;
  const prevClipIdRef = useRef<number>(clip.id);

  // Sync local form state when switching clips or when backend refreshes while not actively editing
  useEffect(() => {
    const idChanged = prevClipIdRef.current !== clip.id;
    prevClipIdRef.current = clip.id;

    if (idChanged || !isDirtyRef.current) {
      setTitle(clip.title);
      setDescription(clip.description);
      setHashtagsRaw(clip.hashtags.join(" "));
      setPinnedComment(clip.pinned_comment || "");
      setIgCaption(clip.ai_insights?.ig_caption || clip.description || "");
      setIgTagsRaw(
        (clip.ai_insights?.ig_hashtags || clip.hashtags || []).join(" ")
      );
      setCoverText(clip.ai_insights?.cover_text || clip.hook_banner || "");
      setScheduledLocal(isoToLocalInput(clip.scheduled_publish_at));
    }

    if (idChanged) {
      setTranscript(null);
      setShowTranscript(false);
    }

    if (idChanged || !isStudioDirtyRef.current) {
      setTrimStart(clip.start_time);
      setTrimEnd(clip.end_time);
      setCaptionStyle(clip.caption_style || "bold_yellow");
      setFramingMode(clip.framing_mode || "center_crop");
      setHookOverlay(clip.hook_overlay ?? true);
      setHookBanner(clip.hook_banner || "");
    }
  }, [
    clip.id,
    clip.title,
    clip.description,
    clip.hashtags,
    clip.pinned_comment,
    clip.ai_insights,
    clip.scheduled_publish_at,
    clip.start_time,
    clip.end_time,
    clip.caption_style,
    clip.framing_mode,
    clip.hook_overlay,
    clip.hook_banner,
  ]);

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
        pinned_comment: pinnedComment.trim(),
        ai_insights: {
          ig_caption: igCaption.trim(),
          ig_hashtags: parsedIgTags.slice(0, 12),
          cover_text: coverText.trim().slice(0, 40).toUpperCase(),
        },
        scheduled_publish_at: localInputToIso(scheduledLocal),
      });
      isDirtyRef.current = false;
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

  const handleRerender = async () => {
    if (draftDuration < 5 || draftDuration > 60) {
      setError("Trimmed duration must be between 5 and 60 seconds.");
      return;
    }
    setError(null);
    setRerendering(true);
    try {
      const updated = await rerenderClip(clip.id, {
        start_time: trimStart,
        end_time: trimEnd,
        caption_style: captionStyle,
        framing_mode: framingMode,
        hook_overlay: hookOverlay,
        hook_banner: hookBanner,
      });
      isStudioDirtyRef.current = false;
      onClipUpdated(updated);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to re-render clip."
      );
    } finally {
      setRerendering(false);
    }
  };

  const handleAiRewrite = async () => {
    setError(null);
    setRewriting(true);
    try {
      const updated = await aiRewriteClip(clip.id, {
        tone: rewriteTone,
        instruction: rewriteInstruction.trim() || undefined,
      });
      setTitle(updated.title);
      setDescription(updated.description);
      setHashtagsRaw(updated.hashtags.join(" "));
      setPinnedComment(updated.pinned_comment || "");
      setIgCaption(updated.ai_insights?.ig_caption || updated.description || "");
      setIgTagsRaw(
        (updated.ai_insights?.ig_hashtags || updated.hashtags || []).join(" ")
      );
      setCoverText(updated.ai_insights?.cover_text || updated.hook_banner || "");
      setHookBanner(updated.hook_banner || "");
      isDirtyRef.current = false;
      onClipUpdated(updated);
      setShowAiRewrite(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "AI rewrite failed."
      );
    } finally {
      setRewriting(false);
    }
  };

  const handleToggleTranscript = async () => {
    const next = !showTranscript;
    setShowTranscript(next);
    if (next && !transcript && !loadingTranscript) {
      setLoadingTranscript(true);
      try {
        const res = await fetchClipTranscript(clip.id);
        setTranscript(res);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Could not load clip transcript."
        );
      } finally {
        setLoadingTranscript(false);
      }
    }
  };

  const copyText = async (
    value: string,
    key: "comment" | "script" | "yt_pack" | "ig_pack"
  ) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // Clipboard unavailable in insecure context
    }
  };

  const buildYoutubeUploadPack = () =>
    [
      title.trim(),
      "",
      description.trim(),
      parsedTags.join(" "),
      pinnedComment.trim() ? `\nPinned Comment:\n${pinnedComment.trim()}` : "",
    ]
      .filter((line, idx, arr) => line !== "" || (idx > 0 && arr[idx - 1] !== ""))
      .join("\n")
      .trim();

  const buildInstagramUploadPack = () =>
    [
      igCaption.trim(),
      "",
      parsedIgTags.slice(0, 12).join(" "),
      coverText.trim() ? `\nReel Cover Text: ${coverText.trim()}` : "",
    ]
      .filter((line, idx, arr) => line !== "" || (idx > 0 && arr[idx - 1] !== ""))
      .join("\n")
      .trim();

  const handleDownloadCover = async () => {
    if (!mediaSrc) return;
    setError(null);
    setDownloadingCover(true);
    try {
      const coverUrl = getClipCoverUrl(
        clip.id,
        clip.ai_insights?.cover_offset_sec
      );
      const res = await fetch(coverUrl);
      if (!res.ok) throw new Error(`Cover download failed (${res.status})`);
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const safeName = (title || `clip-${clip.id}`)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = `${safeName || `clip-${clip.id}`}-cover.jpg`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to download cover JPG."
      );
    } finally {
      setDownloadingCover(false);
    }
  };

  const handleSchedule = async (publishNow = false) => {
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
      const queued = await scheduleClip(clip.id, publishNow);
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
        <div className="relative mx-auto aspect-[9/16] w-full max-w-[320px] bg-black">
          {rerendering ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-xs text-indigo-300">
              <Loader2 className="h-6 w-6 animate-spin" />
              <span>Re-rendering 9:16 clip...</span>
            </div>
          ) : mediaSrc ? (
            <video
              key={mediaSrc}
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

          {/* YouTube Shorts Safe-Zone Overlay */}
          {showSafeZone && mediaSrc && !rerendering && (
            <div className="pointer-events-none absolute inset-0 z-10">
              {/* Top status bar margin */}
              <div className="absolute inset-x-0 top-0 h-[10%] border-b border-dashed border-amber-400/60 bg-amber-500/10" />
              {/* Right engagement column (Like / Dislike / Comment / Share) */}
              <div className="absolute bottom-[18%] right-2 flex w-10 flex-col items-center gap-3 rounded-lg border border-dashed border-rose-400/70 bg-rose-500/15 py-3">
                <span className="h-4 w-4 rounded-full bg-rose-300/60" />
                <span className="h-4 w-4 rounded-full bg-rose-300/60" />
                <span className="h-4 w-4 rounded-full bg-rose-300/60" />
                <span className="h-4 w-4 rounded-full bg-rose-300/60" />
              </div>
              {/* Bottom channel & title safe-zone */}
              <div className="absolute inset-x-0 bottom-[10%] h-[16%] border-t border-dashed border-rose-400/70 bg-rose-500/15 px-3 py-2">
                <span className="rounded bg-black/70 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-rose-200">
                  YT Shorts / IG Reels Safe Zone
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Top Badges Overlay */}
        <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex items-start justify-between gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-bold backdrop-blur-md ${scoreTone}`}
          >
            <Flame className="h-3.5 w-3.5" />
            {clip.virality_score}/100
          </span>

          <div className="flex items-center gap-1.5">
            {mediaSrc && (
              <button
                type="button"
                onClick={() => setShowSafeZone(!showSafeZone)}
                title="Preview YouTube Shorts UI safe zone"
                className={`pointer-events-auto inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[10px] font-semibold backdrop-blur-md transition ${
                  showSafeZone
                    ? "border-rose-400/60 bg-rose-500/30 text-rose-100"
                    : "border-zinc-700/80 bg-black/70 text-zinc-300 hover:border-zinc-500"
                }`}
              >
                <Eye className="h-3 w-3" />
                <span>Safe Zone</span>
              </button>
            )}

            <span className="rounded-full border border-zinc-700/80 bg-black/70 px-2.5 py-1 text-[11px] font-medium text-zinc-200 backdrop-blur-md">
              {formatSeconds(durationSec)} · {formatSeconds(clip.start_time)}–
              {formatSeconds(clip.end_time)}
            </span>
          </div>
        </div>
      </div>

      {/* Metadata & Inline Editor */}
      <div className="flex flex-1 flex-col gap-3.5 p-4">
        {/* Status + Studio Toggle */}
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
            Clip #{clip.id}
          </span>
          {clip.upload_status === "scheduled" ||
          clip.upload_status === "uploaded" ? (
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                <CheckCircle2 className="h-3 w-3" />
                {clip.upload_status === "uploaded" ? "Published" : "Scheduled"}
              </span>
              {clip.youtube_video_id && (
                <a
                  href={`https://youtube.com/shorts/${clip.youtube_video_id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-400 hover:text-indigo-300"
                >
                  <span>Watch Short</span>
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

        {(clip.hook_reason ||
          (clip.ai_insights &&
            Object.keys(clip.ai_insights).length > 0)) && (
          <div className="rounded-xl border border-indigo-500/20 bg-indigo-500/5 px-3 py-2 text-xs text-zinc-300">
            <div className="flex items-start gap-2">
              <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" />
              <div className="min-w-0 flex-1">
                {clip.hook_reason && (
                  <p className="leading-relaxed">{clip.hook_reason}</p>
                )}
                {clip.ai_insights &&
                  typeof clip.ai_insights.hook_score === "number" && (
                    <button
                      type="button"
                      onClick={() => setShowInsights((s) => !s)}
                      className="mt-1.5 inline-flex items-center gap-1 text-[10px] font-medium text-indigo-300 hover:text-indigo-200"
                    >
                      <span>
                        {showInsights
                          ? "Hide AI Virality Breakdown"
                          : "AI Virality Breakdown"}
                      </span>
                      {showInsights ? (
                        <ChevronUp className="h-3 w-3" />
                      ) : (
                        <ChevronDown className="h-3 w-3" />
                      )}
                    </button>
                  )}
              </div>
            </div>

            {showInsights && clip.ai_insights && (
              <div className="mt-2.5 space-y-2 border-t border-indigo-500/15 pt-2">
                <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[10px]">
                  {(
                    [
                      ["Hook", clip.ai_insights.hook_score],
                      ["Pacing", clip.ai_insights.pacing_score],
                      ["Curiosity", clip.ai_insights.curiosity_score],
                      ["Shareability", clip.ai_insights.share_score],
                    ] as const
                  ).map(([label, score]) =>
                    typeof score === "number" ? (
                      <div key={label} className="space-y-0.5">
                        <div className="flex items-center justify-between text-zinc-400">
                          <span>{label}</span>
                          <span className="font-semibold text-zinc-200">
                            {score}
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-emerald-400"
                            style={{ width: `${Math.min(100, Math.max(0, score))}%` }}
                          />
                        </div>
                      </div>
                    ) : null
                  )}
                </div>
                {clip.ai_insights.improvement_tip && (
                  <p className="rounded-lg bg-zinc-900/80 px-2.5 py-1.5 text-[11px] leading-snug text-amber-200/90">
                    Tip: {clip.ai_insights.improvement_tip}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* AI Packaging Rewriter & Script Viewer Toggles */}
        <div className="flex flex-wrap gap-1.5">
          {!isLocked && (
            <button
              type="button"
              onClick={() => setShowAiRewrite((v) => !v)}
              className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                showAiRewrite
                  ? "border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-200"
                  : "border-zinc-800 bg-[#08090d] text-zinc-300 hover:border-zinc-700 hover:text-white"
              }`}
            >
              <Wand2 className="h-3.5 w-3.5 text-fuchsia-400" />
              <span>AI Rewrite</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleToggleTranscript}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
              showTranscript
                ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-200"
                : "border-zinc-800 bg-[#08090d] text-zinc-300 hover:border-zinc-700 hover:text-white"
            }`}
          >
            <FileText className="h-3.5 w-3.5 text-indigo-400" />
            <span>Clip Script</span>
          </button>
        </div>

        {showAiRewrite && !isLocked && (
          <div className="space-y-2.5 rounded-xl border border-fuchsia-500/25 bg-fuchsia-500/5 p-3 text-xs">
            <div className="flex flex-wrap gap-1">
              {AI_REWRITE_TONES.map((t) => (
                <button
                  key={t.value}
                  type="button"
                  onClick={() => setRewriteTone(t.value)}
                  className={`rounded-md px-2 py-1 text-[10px] font-medium transition ${
                    rewriteTone === t.value
                      ? "bg-fuchsia-500 text-white"
                      : "border border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <input
              type="text"
              maxLength={300}
              value={rewriteInstruction}
              onChange={(e) => setRewriteInstruction(e.target.value)}
              placeholder="Optional angle (e.g. target indie founders, focus on the twist)"
              className="w-full rounded-lg border border-zinc-800 bg-[#08090d] px-2.5 py-1.5 text-[11px] text-zinc-100 placeholder-zinc-500 focus:border-fuchsia-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleAiRewrite}
              disabled={rewriting}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-fuchsia-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-fuchsia-500 disabled:opacity-60"
            >
              {rewriting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Rewriting with Gemini...</span>
                </>
              ) : (
                <>
                  <Wand2 className="h-3.5 w-3.5" />
                  <span>Rewrite Title, Hook, Tags &amp; Comment</span>
                </>
              )}
            </button>
          </div>
        )}

        {showTranscript && (
          <div className="space-y-2 rounded-xl border border-zinc-800 bg-[#08090d] p-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-zinc-400">
                Spoken Script ({formatSeconds(clip.start_time)}–
                {formatSeconds(clip.end_time)})
              </span>
              {transcript?.full_text && (
                <button
                  type="button"
                  onClick={() => copyText(transcript.full_text, "script")}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[10px] text-zinc-300 hover:text-white"
                >
                  {copiedKey === "script" ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              )}
            </div>
            {loadingTranscript ? (
              <div className="flex items-center gap-2 py-2 text-[11px] text-zinc-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Loading transcript...</span>
              </div>
            ) : transcript && transcript.lines.length > 0 ? (
              <div className="max-h-36 space-y-1.5 overflow-y-auto pr-1 text-[11px] leading-relaxed text-zinc-300">
                {transcript.lines.map((line, i) => (
                  <p key={`${line.start}-${i}`}>
                    <span className="mr-1.5 font-mono text-[10px] text-indigo-400">
                      {formatSeconds(line.start)}
                    </span>
                    {line.text}
                  </p>
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-zinc-500">
                Transcript unavailable for this clip.
              </p>
            )}
          </div>
        )}

        {/* Trim & Visual Studio Accordion */}
        {!isLocked && (
          <div className="rounded-xl border border-zinc-800 bg-[#08090d]">
            <button
              type="button"
              onClick={() => setShowStudio(!showStudio)}
              className="flex w-full items-center justify-between px-3 py-2 text-xs font-medium text-zinc-300 transition hover:text-white"
            >
              <span className="inline-flex items-center gap-1.5">
                <Scissors className="h-3.5 w-3.5 text-indigo-400" />
                <span>Trim, Captions &amp; Hook Banner</span>
              </span>
              {showStudio ? (
                <ChevronUp className="h-3.5 w-3.5 text-zinc-500" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-zinc-500" />
              )}
            </button>

            {showStudio && (
              <div className="space-y-3 border-t border-zinc-800 p-3 text-xs">
                {/* Trim controls */}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[10px] text-zinc-400">
                      <span>Start (sec)</span>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            setTrimStart((s) => Math.max(0, Number((s - 2).toFixed(1))))
                          }
                          className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300 hover:bg-zinc-700"
                        >
                          -2s
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setTrimStart((s) =>
                              Math.min(trimEnd - 5, Number((s + 2).toFixed(1)))
                            )
                          }
                          className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300 hover:bg-zinc-700"
                        >
                          +2s
                        </button>
                      </div>
                    </div>
                    <input
                      type="number"
                      step="0.5"
                      min={0}
                      value={trimStart}
                      onChange={(e) => setTrimStart(Number(e.target.value) || 0)}
                      className="w-full rounded-lg border border-zinc-800 bg-[#0d0f17] px-2.5 py-1.5 text-xs text-zinc-100"
                    />
                  </div>

                  <div>
                    <div className="mb-1 flex items-center justify-between text-[10px] text-zinc-400">
                      <span>End ({draftDuration.toFixed(1)}s)</span>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            setTrimEnd((v) =>
                              Math.max(trimStart + 5, Number((v - 2).toFixed(1)))
                            )
                          }
                          className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300 hover:bg-zinc-700"
                        >
                          -2s
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setTrimEnd((v) => Number((v + 2).toFixed(1)))
                          }
                          className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300 hover:bg-zinc-700"
                        >
                          +2s
                        </button>
                      </div>
                    </div>
                    <input
                      type="number"
                      step="0.5"
                      min={trimStart + 5}
                      value={trimEnd}
                      onChange={(e) => setTrimEnd(Number(e.target.value) || 0)}
                      className="w-full rounded-lg border border-zinc-800 bg-[#0d0f17] px-2.5 py-1.5 text-xs text-zinc-100"
                    />
                  </div>
                </div>

                {/* Caption & Framing selectors */}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[10px] text-zinc-400">
                      Caption Style
                    </label>
                    <select
                      value={captionStyle}
                      onChange={(e) =>
                        setCaptionStyle(e.target.value as CaptionStyle)
                      }
                      className="w-full rounded-lg border border-zinc-800 bg-[#0d0f17] px-2 py-1.5 text-xs text-zinc-200"
                    >
                      {CAPTION_CHOICES.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[10px] text-zinc-400">
                      Framing
                    </label>
                    <select
                      value={framingMode}
                      onChange={(e) =>
                        setFramingMode(e.target.value as FramingMode)
                      }
                      className="w-full rounded-lg border border-zinc-800 bg-[#0d0f17] px-2 py-1.5 text-xs text-zinc-200"
                    >
                      <option value="center_crop">Center Crop</option>
                      <option value="blurred_background">Blurred BG</option>
                    </select>
                  </div>
                </div>

                {/* Hook Banner */}
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-[10px] text-zinc-400">
                      3s Top Hook Banner
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-zinc-300">
                      <input
                        type="checkbox"
                        checked={hookOverlay}
                        onChange={(e) => setHookOverlay(e.target.checked)}
                        className="accent-indigo-500"
                      />
                      Enabled
                    </label>
                  </div>
                  <input
                    type="text"
                    maxLength={45}
                    disabled={!hookOverlay}
                    value={hookBanner}
                    onChange={(e) => setHookBanner(e.target.value)}
                    placeholder="WAIT FOR THIS TWIST"
                    className="w-full rounded-lg border border-zinc-800 bg-[#0d0f17] px-2.5 py-1.5 text-xs uppercase text-zinc-100 disabled:opacity-50"
                  />
                </div>

                <button
                  type="button"
                  onClick={handleRerender}
                  disabled={rerendering}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600/90 px-3 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-60"
                >
                  {rerendering ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Re-rendering...</span>
                    </>
                  ) : (
                    <>
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Apply &amp; Re-render Clip</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Ready-to-Upload Cross-Platform Spec Bar */}
        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
          <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-300">
            9:16 · 1080×1920
          </span>
          {(clip.ai_insights?.engagement_label ||
            typeof clip.ai_insights?.replay_score === "number") && (
            <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-200">
              <Flame className="h-3 w-3 text-amber-400" />
              <span>
                {clip.ai_insights?.engagement_label || "Peak"}
                {clip.ai_insights?.replay_score
                  ? ` ${clip.ai_insights.replay_score}%`
                  : ""}
              </span>
            </span>
          )}
          <span
            className={`rounded-md border px-2 py-0.5 font-medium ${
              durationSec <= 60
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "border-amber-500/30 bg-amber-500/10 text-amber-300"
            }`}
          >
            YT {durationSec <= 60 ? "✓" : ">60s"} · IG ✓
          </span>
          {clip.ai_insights?.music_vibe && (
            <span
              title="Suggested background music vibe"
              className="inline-flex max-w-full items-center gap-1 truncate rounded-md border border-zinc-800 bg-zinc-900/90 px-2 py-0.5 text-zinc-300"
            >
              <Music2 className="h-3 w-3 shrink-0 text-fuchsia-400" />
              <span className="truncate">{clip.ai_insights.music_vibe}</span>
            </span>
          )}
        </div>

        {/* Platform Packaging Switcher (YouTube Shorts vs Instagram Reels) */}
        <div className="flex items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-[#08090d] p-1">
          <div className="flex flex-1 items-center gap-1">
            <button
              type="button"
              onClick={() => setPlatformTab("youtube")}
              className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
                platformTab === "youtube"
                  ? "bg-red-500/20 text-red-200 border border-red-500/40"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Youtube className="h-3.5 w-3.5 text-red-400" />
              <span>YT Shorts</span>
            </button>
            <button
              type="button"
              onClick={() => setPlatformTab("instagram")}
              className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
                platformTab === "instagram"
                  ? "bg-fuchsia-500/20 text-fuchsia-200 border border-fuchsia-500/40"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Instagram className="h-3.5 w-3.5 text-fuchsia-400" />
              <span>IG Reels</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              copyText(
                platformTab === "youtube"
                  ? buildYoutubeUploadPack()
                  : buildInstagramUploadPack(),
                platformTab === "youtube" ? "yt_pack" : "ig_pack"
              )
            }
            title="Copy ready-to-upload caption, tags & metadata"
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-700/80 bg-zinc-900 px-2.5 py-1.5 text-[10px] font-semibold text-zinc-200 transition hover:border-indigo-500/50 hover:text-white"
          >
            {(platformTab === "youtube" && copiedKey === "yt_pack") ||
            (platformTab === "instagram" && copiedKey === "ig_pack") ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>
                  Copy {platformTab === "youtube" ? "YT" : "IG"} Pack
                </span>
              </>
            )}
          </button>
        </div>

        {platformTab === "youtube" ? (
          <>
            {/* Title + A/B Title Suggestions */}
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
              {!isLocked && clip.alt_titles && clip.alt_titles.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {clip.alt_titles.map((alt) => (
                    <button
                      key={alt}
                      type="button"
                      onClick={() => setTitle(alt.slice(0, 60))}
                      title="Use this A/B title suggestion"
                      className="max-w-full truncate rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[10px] text-zinc-400 transition hover:border-indigo-500/40 hover:text-indigo-200"
                    >
                      A/B: {alt}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Description */}
            <div>
              <label
                htmlFor={`desc-${clip.id}`}
                className="mb-1 block text-[11px] font-medium text-zinc-400"
              >
                YouTube Description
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
                <span>YouTube Hashtags</span>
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

            {/* AI Pinned Comment */}
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label
                  htmlFor={`comment-${clip.id}`}
                  className="flex items-center gap-1 text-[11px] font-medium text-zinc-400"
                >
                  <MessageSquareQuote className="h-3 w-3" />
                  <span>AI Pinned Comment CTA</span>
                </label>
                {pinnedComment.trim() && (
                  <button
                    type="button"
                    onClick={() => copyText(pinnedComment.trim(), "comment")}
                    className="inline-flex items-center gap-1 text-[10px] text-indigo-300 hover:text-indigo-200"
                  >
                    {copiedKey === "comment" ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                )}
              </div>
              <input
                id={`comment-${clip.id}`}
                type="text"
                maxLength={280}
                disabled={isLocked}
                value={pinnedComment}
                onChange={(e) => setPinnedComment(e.target.value)}
                placeholder="AI-suggested comment to spark replies..."
                className="w-full rounded-lg border border-zinc-800 bg-[#08090d] px-3 py-2 text-xs text-zinc-200 placeholder-zinc-500 focus:border-indigo-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>
          </>
        ) : (
          <>
            {/* Instagram Reels Caption */}
            <div>
              <label
                htmlFor={`ig-cap-${clip.id}`}
                className="mb-1 block text-[11px] font-medium text-zinc-400"
              >
                Instagram Reels Caption (Hook + CTA)
              </label>
              <textarea
                id={`ig-cap-${clip.id}`}
                rows={4}
                disabled={isLocked}
                value={igCaption}
                onChange={(e) => setIgCaption(e.target.value)}
                placeholder="Hook line + takeaway + Save/Share CTA..."
                className="w-full resize-none rounded-lg border border-zinc-800 bg-[#08090d] px-3 py-2 text-xs leading-relaxed text-zinc-200 placeholder-zinc-500 focus:border-fuchsia-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>

            {/* Instagram Hashtags */}
            <div>
              <label
                htmlFor={`ig-tags-${clip.id}`}
                className="mb-1 flex items-center gap-1 text-[11px] font-medium text-zinc-400"
              >
                <Hash className="h-3 w-3 text-fuchsia-400" />
                <span>Reels Hashtags (up to 12)</span>
              </label>
              <input
                id={`ig-tags-${clip.id}`}
                type="text"
                disabled={isLocked}
                value={igTagsRaw}
                onChange={(e) => setIgTagsRaw(e.target.value)}
                placeholder="#reels #instagramreels #viral"
                className="w-full rounded-lg border border-zinc-800 bg-[#08090d] px-3 py-2 text-xs text-zinc-200 placeholder-zinc-500 focus:border-fuchsia-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />
              {parsedIgTags.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {parsedIgTags.slice(0, 12).map((tag) => (
                    <span
                      key={tag}
                      className="rounded-md bg-fuchsia-500/10 border border-fuchsia-500/20 px-1.5 py-0.5 text-[10px] text-fuchsia-200"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Cover Thumbnail Text + Download Frame */}
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label
                  htmlFor={`cover-${clip.id}`}
                  className="flex items-center gap-1 text-[11px] font-medium text-zinc-400"
                >
                  <ImageIcon className="h-3 w-3 text-fuchsia-400" />
                  <span>Reel Cover Headline</span>
                </label>
                <button
                  type="button"
                  onClick={handleDownloadCover}
                  disabled={!mediaSrc || downloadingCover}
                  className="inline-flex items-center gap-1 text-[10px] font-semibold text-fuchsia-300 hover:text-fuchsia-200 disabled:opacity-50"
                >
                  {downloadingCover ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Download className="h-3 w-3" />
                  )}
                  <span>Download 9:16 Cover JPG</span>
                </button>
              </div>
              <input
                id={`cover-${clip.id}`}
                type="text"
                maxLength={40}
                disabled={isLocked}
                value={coverText}
                onChange={(e) => setCoverText(e.target.value)}
                placeholder="WHY 90% FAIL THIS"
                className="w-full rounded-lg border border-zinc-800 bg-[#08090d] px-3 py-2 text-xs uppercase text-zinc-200 placeholder-zinc-500 focus:border-fuchsia-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>
          </>
        )}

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
            title="Download 9:16 MP4 for YouTube Shorts or Instagram Reels"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800/80 px-3 py-2 text-xs font-medium text-zinc-200 transition hover:border-zinc-600 hover:bg-zinc-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {downloading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            <span>MP4</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadCover}
            disabled={!mediaSrc || downloadingCover}
            title="Download 9:16 JPG cover thumbnail for Instagram Reels or Shorts"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800/80 px-2.5 py-2 text-xs font-medium text-zinc-200 transition hover:border-fuchsia-500/40 hover:bg-fuchsia-500/10 hover:text-fuchsia-200 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {downloadingCover ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ImageIcon className="h-3.5 w-3.5 text-fuchsia-400" />
            )}
            <span>Cover</span>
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

          {!isLocked && (
            <button
              type="button"
              onClick={() => handleSchedule(true)}
              disabled={isBusy || !mediaSrc}
              title="Upload and publish immediately as Public Short"
              className="inline-flex items-center justify-center gap-1 rounded-xl border border-zinc-700 bg-zinc-800/80 px-2.5 py-2 text-xs font-medium text-zinc-200 transition hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Zap className="h-3.5 w-3.5 text-amber-400" />
              <span>Now</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => handleSchedule(false)}
            disabled={isLocked || isBusy || !mediaSrc}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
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
                    ? "Published"
                    : "Scheduled"}
                </span>
              </>
            ) : isBusy ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Uploading...</span>
              </>
            ) : (
              <>
                <Send className="h-3.5 w-3.5" />
                <span>Schedule</span>
              </>
            )}
          </button>
        </div>
      </div>
    </article>
  );
}
