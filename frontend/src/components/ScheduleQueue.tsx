"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Flame,
  Loader2,
  RefreshCw,
  Send,
} from "lucide-react";
import {
  fetchScheduleQueue,
  formatIstSlot,
  formatSeconds,
  scheduleClip,
} from "@/lib/api";
import type { ScheduleClip } from "@/lib/types";

interface ScheduleQueueProps {
  youtubeConnected: boolean;
  onOpenJob: (jobId: number) => void;
}

export function ScheduleQueue({
  youtubeConnected,
  onOpenJob,
}: ScheduleQueueProps) {
  const [items, setItems] = useState<ScheduleClip[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "scheduled" | "pending">("all");
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchScheduleQueue();
      setItems(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load schedule queue."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleQuickSchedule = async (clipId: number) => {
    if (!youtubeConnected) {
      setError("Connect your YouTube channel in the top bar first.");
      return;
    }
    setBusyId(clipId);
    setError(null);
    try {
      await scheduleClip(clipId, false);
      await load();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to schedule clip."
      );
    } finally {
      setBusyId(null);
    }
  };

  const filtered = items.filter((item) => {
    if (filter === "scheduled") {
      return (
        item.upload_status === "scheduled" || item.upload_status === "uploaded"
      );
    }
    if (filter === "pending") {
      return item.upload_status === "pending" || item.upload_status === "failed";
    }
    return true;
  });

  const scheduledCount = items.filter(
    (i) => i.upload_status === "scheduled" || i.upload_status === "uploaded"
  ).length;
  const pendingCount = items.length - scheduledCount;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-zinc-800/80 bg-[#0d0f17] px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
            <CalendarClock className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-white">
              Global Schedule Queue
            </h2>
            <p className="text-xs text-zinc-400">
              {scheduledCount} queued/published on YouTube · {pendingCount} awaiting
              approval across all jobs
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-xl border border-zinc-800 bg-[#08090d] p-1">
            {(
              [
                { key: "all", label: `All (${items.length})` },
                { key: "scheduled", label: `On YouTube (${scheduledCount})` },
                { key: "pending", label: `Pending (${pendingCount})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setFilter(tab.key)}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                  filter === tab.key
                    ? "bg-indigo-600 text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-[#08090d] px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-300">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-zinc-800/80 bg-[#0d0f17] py-16 text-xs text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Loading global queue...</span>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-zinc-800/80 bg-[#0d0f17] py-14 text-center text-xs text-zinc-400">
          No clips in this filter yet. Generate Shorts in the Studio tab to see them here.
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((item) => {
            const isLocked =
              item.upload_status === "scheduled" ||
              item.upload_status === "uploaded";
            const dur = Math.max(0, item.end_time - item.start_time);

            return (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-zinc-800/80 bg-[#0d0f17] px-4 py-3.5 transition hover:border-zinc-700"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-300">
                      Job #{item.job_id}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-300">
                      <Flame className="h-3 w-3" />
                      {item.virality_score}/100
                    </span>
                    <span className="text-[11px] text-zinc-400">
                      {formatSeconds(dur)}
                    </span>
                    <span className="text-[11px] text-indigo-300">
                      {formatIstSlot(item.scheduled_publish_at)}
                    </span>
                  </div>

                  <div className="truncate text-sm font-semibold text-white">
                    {item.title}
                  </div>
                  <div className="truncate text-xs text-zinc-400">
                    Source: {item.job_video_title || item.job_youtube_url}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenJob(item.job_id)}
                    className="inline-flex items-center gap-1 rounded-xl border border-zinc-700 bg-zinc-800/70 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700"
                  >
                    <span>Open in Studio</span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>

                  {isLocked ? (
                    item.youtube_video_id ? (
                      <a
                        href={`https://youtube.com/shorts/${item.youtube_video_id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>
                          {item.upload_status === "uploaded"
                            ? "Published"
                            : "Scheduled"}
                        </span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Scheduled
                      </span>
                    )
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleQuickSchedule(item.id)}
                      disabled={busyId === item.id}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-60"
                    >
                      {busyId === item.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5" />
                      )}
                      <span>Schedule</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
