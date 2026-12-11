"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { upload as uploadToBlob } from "@vercel/blob/client";
import { AlertCircle, CheckCircle2, X } from "lucide-react";
import {
  ACTIVE_JOB_STATUSES,
  ApiError,
  cleanupRawStorage,
  createBlobJob,
  createJob,
  deleteJob,
  fetchHealth,
  fetchJob,
  fetchStorageStats,
  fetchYouTubeStatus,
  getApiBase,
  listJobs,
  logoutYouTube,
  retryJob,
  triggerJobWorkflow,
  uploadLocalJob,
} from "@/lib/api";
import type {
  CaptionStyle,
  Clip,
  FramingMode,
  Job,
  JobCreatePayload,
  StorageStats,
  YouTubeAuthStatus,
} from "@/lib/types";
import { TopBar, type WorkspaceTab } from "@/components/TopBar";
import { SubmissionPanel } from "@/components/SubmissionPanel";
import { JobTracker } from "@/components/JobTracker";
import { ClipReviewGrid } from "@/components/ClipReviewGrid";
import { ScheduleQueue } from "@/components/ScheduleQueue";

export default function DashboardPage() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("studio");
  const [authStatus, setAuthStatus] = useState<YouTubeAuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [loggingOut, setLoggingOut] = useState(false);

  const [storageStats, setStorageStats] = useState<StorageStats | null>(null);
  const [cleaningStorage, setCleaningStorage] = useState(false);
  const [isVercelBackend, setIsVercelBackend] = useState(false);

  const [autoSchedule, setAutoSchedule] = useState(false);

  const [recentJobs, setRecentJobs] = useState<Job[]>([]);
  const [activeJob, setActiveJob] = useState<Job | null>(null);
  const [sourceMode, setSourceMode] = useState<"url" | "file">("url");
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
  const [youtubeCookies, setYoutubeCookies] = useState("");
  const [showCookiesDrawer, setShowCookiesDrawer] = useState(false);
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

  const refreshStorage = useCallback(async () => {
    try {
      setStorageStats(await fetchStorageStats());
    } catch {
      // ignore transient errors
    }
  }, []);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("clipflow_yt_cookies");
      if (saved) setYoutubeCookies(saved);
    } catch {
      // ignore storage read error
    }
  }, []);

  const handleYouTubeCookiesChange = useCallback((next: string) => {
    setYoutubeCookies(next);
    try {
      if (next.trim()) {
        window.localStorage.setItem("clipflow_yt_cookies", next);
      } else {
        window.localStorage.removeItem("clipflow_yt_cookies");
      }
    } catch {
      // ignore storage write error
    }
  }, []);

  // Load initial YouTube auth status, OAuth callback toast, storage stats, and recent jobs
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
        const [status, jobs, stats, health] = await Promise.all([
          fetchYouTubeStatus(),
          listJobs(20),
          fetchStorageStats().catch(() => null),
          fetchHealth().catch(() => ({ ok: true, vercel: false })),
        ]);
        if (cancelled) return;
        setAuthStatus(status);
        setRecentJobs(jobs);
        setIsVercelBackend(Boolean(health?.vercel));
        if (stats) setStorageStats(stats);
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
                : "Could not reach ClipFlow backend.",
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

        if (!ACTIVE_JOB_STATUSES.has(latest.status)) {
          refreshStorage();
        }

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
      } catch (err) {
        if (!cancelled && err instanceof ApiError && err.status === 404) {
          // Stop infinite 404 polling when container /tmp SQLite resets across deploys
          const refreshed = await listJobs(20).catch(() => []);
          if (cancelled) return;
          setRecentJobs(refreshed);
          setActiveJob(refreshed[0] ?? null);
          setBanner({
            type: "error",
            text: `Job #${activeJobId} is no longer on the server (ephemeral container restarted). Please re-submit your video.`,
          });
          return;
        }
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
  }, [shouldPoll, activeJobId, authStatus?.authenticated, refreshStorage]);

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

  const handleCleanupStorage = useCallback(async () => {
    setCleaningStorage(true);
    try {
      const next = await cleanupRawStorage();
      setStorageStats(next);
      setBanner({
        type: "success",
        text: "Cleaned cached raw source videos.",
      });
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Cleanup failed.",
      });
    } finally {
      setCleaningStorage(false);
    }
  }, []);

  const handleSubmitJob = useCallback(
    async (payload: JobCreatePayload) => {
      setSubmitting(true);
      setSubmitError(null);
      try {
        const created = await createJob(payload);
        setActiveJob(created);
        setRecentJobs((prev) => [
          created,
          ...prev.filter((j) => j.id !== created.id),
        ]);
        if (isVercelBackend || getApiBase() === "") {
          await triggerJobWorkflow(
            created.id,
            payload.youtube_cookies || youtubeCookies || undefined
          );
        }
      } catch (err) {
        setSubmitError(
          err instanceof Error ? err.message : "Failed to create job."
        );
      } finally {
        setSubmitting(false);
        setUploadPercent(null);
      }
    },
    [isVercelBackend]
  );

  const handleUploadJob = useCallback(
    async (formData: FormData) => {
      setSubmitting(true);
      setSubmitError(null);
      try {
        let created: Job;
        const useBlobClient = isVercelBackend || getApiBase() === "";
        const fileEntry = formData.get("file");

        if (useBlobClient && fileEntry instanceof File) {
          setUploadPercent(1);
          const blob = await uploadToBlob(`raw/${fileEntry.name}`, fileEntry, {
            access: "public",
            handleUploadUrl: "/api/blob/upload",
            multipart: fileEntry.size > 10 * 1024 * 1024,
            onUploadProgress: ({ percentage }) => {
              setUploadPercent(Math.max(1, Math.min(99, Math.round(percentage))));
            },
          });
          setUploadPercent(100);
          created = await createBlobJob({
            blob_url: blob.url,
            filename: fileEntry.name,
            clip_count: Number(formData.get("clip_count") || 3),
            framing_mode: (formData.get("framing_mode") || "center_crop") as FramingMode,
            caption_style: (formData.get("caption_style") || "bold_yellow") as CaptionStyle,
            hook_overlay: formData.get("hook_overlay") !== "false",
            custom_prompt: (formData.get("custom_prompt") as string | null) || null,
            min_duration: Number(formData.get("min_duration") || 30),
            max_duration: Number(formData.get("max_duration") || 58),
            auto_schedule: formData.get("auto_schedule") === "true",
          });
          await triggerJobWorkflow(created.id);
        } else {
          created = await uploadLocalJob(formData);
          if (useBlobClient) {
            await triggerJobWorkflow(created.id);
          }
        }

        setActiveJob(created);
        setRecentJobs((prev) => [
          created,
          ...prev.filter((j) => j.id !== created.id),
        ]);
      } catch (err) {
        setSubmitError(
          err instanceof Error ? err.message : "Failed to upload video."
        );
      } finally {
        setSubmitting(false);
        setUploadPercent(null);
      }
    },
    [isVercelBackend]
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

  const handleOpenJobFromQueue = useCallback(async (jobId: number) => {
    setActiveTab("studio");
    try {
      const fresh = await fetchJob(jobId);
      setActiveJob(fresh);
      setRecentJobs((prev) => {
        const exists = prev.some((j) => j.id === fresh.id);
        return exists
          ? prev.map((j) => (j.id === fresh.id ? fresh : j))
          : [fresh, ...prev];
      });
    } catch {
      // ignore if job cannot be fetched
    }
  }, []);

  const handleRetryJob = useCallback(
    async (jobId: number) => {
      try {
        const retried = await retryJob(jobId);
        setActiveJob((prev) => (prev?.id === jobId ? retried : prev));
        setRecentJobs((prev) => prev.map((j) => (j.id === jobId ? retried : j)));
        if (isVercelBackend || getApiBase() === "") {
          await triggerJobWorkflow(retried.id, youtubeCookies || undefined);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          const stale =
            (activeJob?.id === jobId ? activeJob : null) ??
            recentJobs.find((j) => j.id === jobId);
          if (stale && !stale.youtube_url.startsWith("local://")) {
            try {
              const recreated = await createJob({
                youtube_url: stale.youtube_url,
                clip_count: stale.clip_count,
                framing_mode: stale.framing_mode,
                caption_style: stale.caption_style,
                hook_overlay: stale.hook_overlay,
                custom_prompt: stale.custom_prompt,
                min_duration: stale.min_duration,
                max_duration: stale.max_duration,
                auto_schedule: stale.auto_schedule,
                youtube_cookies: youtubeCookies.trim() || null,
              });
              setActiveJob(recreated);
              setRecentJobs((prev) => [
                recreated,
                ...prev.filter((j) => j.id !== jobId && j.id !== recreated.id),
              ]);
              if (isVercelBackend || getApiBase() === "") {
                await triggerJobWorkflow(
                  recreated.id,
                  youtubeCookies.trim() || undefined
                );
              }
              setBanner(null);
              return;
            } catch (recreateErr) {
              setBanner({
                type: "error",
                text:
                  recreateErr instanceof Error
                    ? recreateErr.message
                    : "Failed to recreate job.",
              });
              return;
            }
          }
        }
        setBanner({
          type: "error",
          text: err instanceof Error ? err.message : "Failed to retry job.",
        });
      }
    },
    [activeJob, recentJobs, isVercelBackend]
  );

  const handleDeleteJob = useCallback(
    async (jobId: number) => {
      try {
        await deleteJob(jobId);
        setRecentJobs((prev) => {
          const remaining = prev.filter((j) => j.id !== jobId);
          setActiveJob((cur) =>
            cur?.id === jobId ? remaining[0] ?? null : cur
          );
          return remaining;
        });
        refreshStorage();
      } catch (err) {
        setBanner({
          type: "error",
          text: err instanceof Error ? err.message : "Failed to delete job.",
        });
      }
    },
    [refreshStorage]
  );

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
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        authStatus={authStatus}
        authLoading={authLoading}
        loggingOut={loggingOut}
        onLogout={handleLogout}
        autoSchedule={autoSchedule}
        onToggleAutoSchedule={setAutoSchedule}
        storageStats={storageStats}
        cleaningStorage={cleaningStorage}
        onCleanupStorage={handleCleanupStorage}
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

        {activeTab === "studio" ? (
          <>
            <SubmissionPanel
              autoSchedule={autoSchedule}
              sourceMode={sourceMode}
              onSourceModeChange={setSourceMode}
              uploadPercent={uploadPercent}
              youtubeCookies={youtubeCookies}
              onYouTubeCookiesChange={handleYouTubeCookiesChange}
              showCookiesDrawer={showCookiesDrawer}
              onToggleCookiesDrawer={setShowCookiesDrawer}
              onSubmitJob={handleSubmitJob}
              onUploadJob={handleUploadJob}
              submitting={submitting}
              submitError={submitError}
              recentJobs={recentJobs}
              activeJobId={activeJobId}
              onSelectJob={handleSelectJob}
              onRetryJob={handleRetryJob}
              onDeleteJob={handleDeleteJob}
            />

            {activeJob && (
              <JobTracker
                job={activeJob}
                onRetryJob={handleRetryJob}
                onOpenCookies={() => {
                  setSourceMode("url");
                  setShowCookiesDrawer(true);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                onSwitchToUpload={() => {
                  setSourceMode("file");
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
              />
            )}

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
          </>
        ) : (
          <ScheduleQueue
            youtubeConnected={Boolean(authStatus?.authenticated)}
            onOpenJob={handleOpenJobFromQueue}
          />
        )}
      </main>
    </div>
  );
}
