"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, X, AlertCircle } from "lucide-react";
import {
  ACTIVE_JOB_STATUSES,
  createJob,
  fetchJob,
  fetchYouTubeStatus,
  listJobs,
  logoutYouTube,
} from "@/lib/api";
import type { Clip, FramingMode, Job, YouTubeAuthStatus } from "@/lib/types";
import { TopBar } from "@/components/TopBar";
import { SubmissionPanel } from "@/components/SubmissionPanel";
import { JobTracker } from "@/components/JobTracker";
import { ClipReviewGrid } from "@/components/ClipReviewGrid";

export default function DashboardPage() {
  const [authStatus, setAuthStatus] = useState<YouTubeAuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [loggingOut, setLoggingOut] = useState(false);

  const [autoSchedule, setAutoSchedule] = useState(false);

  const [recentJobs, setRecentJobs] = useState<Job[]>([]);
  const [activeJob, setActiveJob] = useState<Job | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [schedulingClipIds, setSchedulingClipIds] = useState<Set<number>>(
    () => new Set()
  );
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const activeJobId = activeJob?.id ?? null;
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load initial YouTube auth status, OAuth callback toast, and recent jobs
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ytParam = params.get("youtube");
    if (ytParam === "connected") {
      setBanner({
        type: "success",
        text: "YouTube channel connected successfully.",
      });
      window.history.replaceState({}, "", window.location.pathname);
    } else if (ytParam === "error") {
      setBanner({
        type: "error",
        text: "YouTube OAuth failed or was cancelled. Please try connecting again.",
      });
      window.history.replaceState({}, "", window.location.pathname);
    }

    let cancelled = false;

    async function bootstrap() {
      try {
        const [status, jobs] = await Promise.all([
          fetchYouTubeStatus(),
          listJobs(20),
        ]);
        if (cancelled) return;
        setAuthStatus(status);
        setRecentJobs(jobs);
        if (jobs.length > 0) {
          setActiveJob(jobs[0]);
        }
      } catch (err) {
        if (!cancelled) {
          setBanner({
            type: "error",
            text:
              err instanceof Error
                ? `Backend unreachable: ${err.message}`
                : "Could not reach ClipFlow backend on port 8000.",
          });
        }
      } finally {
        if (!cancelled) setAuthLoading(false);
      }
    }

    bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  // Poll GET /api/jobs/{id} every 2s while job is active or background uploads are running
  const shouldPoll = Boolean(
    activeJob &&
      (ACTIVE_JOB_STATUSES.has(activeJob.status) ||
        schedulingClipIds.size > 0 ||
        (activeJob.auto_schedule &&
          activeJob.status === "completed" &&
          !activeJob.error_message &&
          Boolean(authStatus?.authenticated) &&
          activeJob.clips.some((c) => c.upload_status === "pending")))
  );

  useEffect(() => {
    if (!shouldPoll || activeJobId === null) {
      return;
    }

    let cancelled = false;

    const tick = async () => {
      try {
        const latest = await fetchJob(activeJobId);
        if (cancelled) return;
        setActiveJob(latest);
        setRecentJobs((prev) =>
          prev.map((j) => (j.id === latest.id ? latest : j))
        );

        // Clear scheduling indicator for clips that finished uploading or failed
        setSchedulingClipIds((prev) => {
          if (prev.size === 0) return prev;
          const next = new Set(prev);
          for (const clip of latest.clips) {
            if (clip.upload_status !== "pending") {
              next.delete(clip.id);
            }
          }
          return next.size === prev.size ? prev : next;
        });
      } catch {
        // Keep polling on transient network hiccups
      } finally {
        if (!cancelled) {
          pollTimerRef.current = setTimeout(tick, 2000);
        }
      }
    };

    pollTimerRef.current = setTimeout(tick, 2000);

    return () => {
      cancelled = true;
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [shouldPoll, activeJobId, authStatus?.authenticated]);

  const handleLogout = useCallback(async () => {
    setLoggingOut(true);
    try {
      const next = await logoutYouTube();
      setAuthStatus(next);
      setBanner({
        type: "success",
        text: "Disconnected YouTube channel.",
      });
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Logout failed.",
      });
    } finally {
      setLoggingOut(false);
    }
  }, []);

  const handleSubmitJob = useCallback(
    async (payload: {
      youtube_url: string;
      clip_count: number;
      framing_mode: FramingMode;
      auto_schedule: boolean;
    }) => {
      setSubmitting(true);
      setSubmitError(null);
      try {
        const created = await createJob(payload);
        setActiveJob(created);
        setRecentJobs((prev) => [
          created,
          ...prev.filter((j) => j.id !== created.id),
        ]);
      } catch (err) {
        setSubmitError(
          err instanceof Error ? err.message : "Failed to create job."
        );
      } finally {
        setSubmitting(false);
      }
    },
    []
  );

  const handleSelectJob = useCallback(async (job: Job) => {
    setActiveJob(job);
    setSchedulingClipIds(new Set());
    try {
      const fresh = await fetchJob(job.id);
      setActiveJob(fresh);
      setRecentJobs((prev) => prev.map((j) => (j.id === fresh.id ? fresh : j)));
    } catch {
      // keep selected snapshot if fetch fails
    }
  }, []);

  const handleClipUpdated = useCallback((updated: Clip) => {
    setActiveJob((prev) =>
      prev
        ? {
            ...prev,
            clips: prev.clips.map((c) => (c.id === updated.id ? updated : c)),
          }
        : prev
    );
    setRecentJobs((prev) =>
      prev.map((j) =>
        j.id === updated.job_id
          ? {
              ...j,
              clips: j.clips.map((c) => (c.id === updated.id ? updated : c)),
            }
          : j
      )
    );
  }, []);

  const handleClipsBatchUpdated = useCallback((updatedList: Clip[]) => {
    const map = new Map(updatedList.map((c) => [c.id, c]));
    setActiveJob((prev) =>
      prev
        ? {
            ...prev,
            clips: prev.clips.map((c) => map.get(c.id) ?? c),
          }
        : prev
    );
    setRecentJobs((prev) =>
      prev.map((j) => ({
        ...j,
        clips: j.clips.map((c) => map.get(c.id) ?? c),
      }))
    );
  }, []);

  const handleClipSchedulingStarted = useCallback((ids: number[]) => {
    setSchedulingClipIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
  }, []);

  return (
    <div className="min-h-screen bg-[#08090d] text-zinc-100">
      <TopBar
        authStatus={authStatus}
        authLoading={authLoading}
        loggingOut={loggingOut}
        onLogout={handleLogout}
        autoSchedule={autoSchedule}
        onToggleAutoSchedule={setAutoSchedule}
      />

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
        {banner && (
          <div
            className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
              banner.type === "success"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                : "border-red-500/30 bg-red-500/10 text-red-200"
            }`}
          >
            <div className="flex items-center gap-2">
              {banner.type === "success" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
              )}
              <span>{banner.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setBanner(null)}
              aria-label="Dismiss message"
              className="rounded-md p-1 opacity-70 transition hover:bg-white/5 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <SubmissionPanel
          autoSchedule={autoSchedule}
          onToggleAutoSchedule={setAutoSchedule}
          onSubmitJob={handleSubmitJob}
          submitting={submitting}
          submitError={submitError}
          recentJobs={recentJobs}
          activeJobId={activeJobId}
          onSelectJob={handleSelectJob}
        />

        {activeJob && <JobTracker job={activeJob} />}

        {activeJob && activeJob.clips.length > 0 && (
          <ClipReviewGrid
            clips={activeJob.clips}
            youtubeConnected={Boolean(authStatus?.authenticated)}
            schedulingClipIds={schedulingClipIds}
            onClipUpdated={handleClipUpdated}
            onClipsBatchUpdated={handleClipsBatchUpdated}
            onClipSchedulingStarted={handleClipSchedulingStarted}
          />
        )}
      </main>
    </div>
  );
}
