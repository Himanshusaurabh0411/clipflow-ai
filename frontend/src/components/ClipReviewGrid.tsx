"use client";

import { useCallback, useRef, useState } from "react";
import {
  AlertCircle,
  CalendarCheck2,
  CheckCircle2,
  Loader2,
  Rocket,
} from "lucide-react";
import { scheduleBatch } from "@/lib/api";
import type { Clip } from "@/lib/types";
import { ClipCard } from "./ClipCard";

interface ClipReviewGridProps {
  clips: Clip[];
  youtubeConnected: boolean;
  schedulingClipIds: Set<number>;
  onClipUpdated: (updated: Clip) => void;
  onClipsBatchUpdated: (updated: Clip[]) => void;
  onClipSchedulingStarted: (clipIds: number[]) => void;
}

export function ClipReviewGrid({
  clips,
  youtubeConnected,
  schedulingClipIds,
  onClipUpdated,
  onClipsBatchUpdated,
  onClipSchedulingStarted,
}: ClipReviewGridProps) {
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const flushMapRef = useRef<Map<number, () => Promise<boolean>>>(new Map());

  const registerFlush = useCallback(
    (clipId: number, fn: (() => Promise<boolean>) | null) => {
      if (fn) {
        flushMapRef.current.set(clipId, fn);
      } else {
        flushMapRef.current.delete(clipId);
      }
    },
    []
  );

  if (clips.length === 0) {
    return null;
  }

  const schedulableClips = clips.filter(
    (c) =>
      c.video_url !== null &&
      c.upload_status !== "scheduled" &&
      c.upload_status !== "uploaded"
  );
  const scheduledCount = clips.filter(
    (c) => c.upload_status === "scheduled" || c.upload_status === "uploaded"
  ).length;

  const handleScheduleAll = async () => {
    if (schedulableClips.length === 0) return;
    if (!youtubeConnected) {
      setBatchError("Connect your YouTube channel in the top bar first.");
      return;
    }
    setBatchError(null);
    setBatchLoading(true);
    try {
      const ids = schedulableClips.map((c) => c.id);
      const flushResults = await Promise.all(
        ids.map((id) => {
          const fn = flushMapRef.current.get(id);
          return fn ? fn() : Promise.resolve(true);
        })
      );
      if (flushResults.some((ok) => !ok)) {
        setBatchError("Fix validation errors on modified clips before scheduling.");
        setBatchLoading(false);
        return;
      }
      const updated = await scheduleBatch(ids);
      onClipsBatchUpdated(updated);
      onClipSchedulingStarted(ids);
    } catch (err) {
      setBatchError(
        err instanceof Error ? err.message : "Batch scheduling failed."
      );
    } finally {
      setBatchLoading(false);
    }
  };

  return (
    <section className="space-y-4">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-zinc-800/80 bg-[#0d0f17] px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
            <CalendarCheck2 className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-white">
              Clip Review &amp; Schedule Grid
            </h2>
            <p className="text-xs text-zinc-400">
              {clips.length} {clips.length === 1 ? "Short" : "Shorts"} generated
              · {scheduledCount} scheduled on YouTube
            </p>
          </div>
        </div>

        {schedulableClips.length > 0 ? (
          <button
            type="button"
            onClick={handleScheduleAll}
            disabled={batchLoading}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 px-4 py-2.5 text-xs font-semibold text-white shadow-lg shadow-emerald-600/20 transition hover:brightness-110 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-2 focus:ring-offset-[#0d0f17] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {batchLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Queueing Batch...</span>
              </>
            ) : (
              <>
                <Rocket className="h-4 w-4" />
                <span>Schedule All Clips ({schedulableClips.length})</span>
              </>
            )}
          </button>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-semibold text-emerald-300">
            <CheckCircle2 className="h-4 w-4" />
            All Clips Scheduled
          </span>
        )}
      </div>

      {batchError && (
        <div className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-300">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{batchError}</span>
        </div>
      )}

      {/* 9:16 Cards Grid */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
        {clips.map((clip) => (
          <ClipCard
            key={clip.id}
            clip={clip}
            youtubeConnected={youtubeConnected}
            isSchedulingExternally={schedulingClipIds.has(clip.id)}
            onClipUpdated={onClipUpdated}
            onClipSchedulingStarted={(id) => onClipSchedulingStarted([id])}
            registerFlush={registerFlush}
          />
        ))}
      </div>
    </section>
  );
}
