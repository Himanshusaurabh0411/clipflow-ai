"use client";

import {
  Bot,
  CalendarDays,
  HardDrive,
  Loader2,
  LogOut,
  Scissors,
  Sparkles,
  Trash2,
  Youtube,
} from "lucide-react";
import { formatBytes, getYouTubeLoginUrl } from "@/lib/api";
import type { StorageStats, YouTubeAuthStatus } from "@/lib/types";

export type WorkspaceTab = "studio" | "queue";

interface TopBarProps {
  activeTab: WorkspaceTab;
  onChangeTab: (tab: WorkspaceTab) => void;
  authStatus: YouTubeAuthStatus | null;
  authLoading: boolean;
  loggingOut: boolean;
  onLogout: () => void;
  autoSchedule: boolean;
  onToggleAutoSchedule: (next: boolean) => void;
  storageStats: StorageStats | null;
  cleaningStorage: boolean;
  onCleanupStorage: () => void;
}

export function TopBar({
  activeTab,
  onChangeTab,
  authStatus,
  authLoading,
  loggingOut,
  onLogout,
  autoSchedule,
  onToggleAutoSchedule,
  storageStats,
  cleaningStorage,
  onCleanupStorage,
}: TopBarProps) {
  const isConnected = Boolean(authStatus?.authenticated);
  const missingSecrets = authStatus !== null && !authStatus.has_client_secrets;
  const rawBytes = storageStats?.raw_bytes ?? 0;

  return (
    <header className="sticky top-0 z-30 border-b border-zinc-800/80 bg-[#08090d]/85 backdrop-blur-xl">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
        {/* Brand + Navigation */}
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 via-violet-500 to-fuchsia-500 shadow-lg shadow-indigo-500/25">
              <Scissors className="h-5 w-5 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold tracking-tight text-white">
                  ClipFlow AI
                </h1>
                <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-indigo-300">
                  Shorts Studio
                </span>
              </div>
              <p className="text-xs text-zinc-400">
                High-Retention Viral Clipping &amp; YouTube Scheduling
              </p>
            </div>
          </div>

          {/* View Switcher */}
          <nav
            aria-label="Workspace Views"
            className="flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900/80 p-1"
          >
            <button
              type="button"
              onClick={() => onChangeTab("studio")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === "studio"
                  ? "bg-indigo-600 text-white shadow-sm shadow-indigo-600/30"
                  : "text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-200"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Studio</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeTab("queue")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === "queue"
                  ? "bg-indigo-600 text-white shadow-sm shadow-indigo-600/30"
                  : "text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-200"
              }`}
            >
              <CalendarDays className="h-3.5 w-3.5" />
              <span>Schedule Queue</span>
            </button>
          </nav>
        </div>

        {/* Right Controls */}
        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
          {/* Raw Cache Cleanup Pill */}
          {storageStats && (
            <div className="hidden items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs text-zinc-300 lg:flex">
              <HardDrive className="h-3.5 w-3.5 text-zinc-400" />
              <span className="text-[11px] text-zinc-400">
                Cache: <strong className="text-zinc-200">{formatBytes(rawBytes)}</strong>
              </span>
              {rawBytes > 0 && (
                <button
                  type="button"
                  onClick={onCleanupStorage}
                  disabled={cleaningStorage}
                  title="Delete cached raw source videos to free disk space"
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[10px] font-medium text-zinc-300 transition hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300 disabled:opacity-50"
                >
                  {cleaningStorage ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Trash2 className="h-3 w-3" />
                  )}
                  <span>Clean</span>
                </button>
              )}
            </div>
          )}

          {/* Full Auto-Pilot Mode Toggle */}
          <div
            className={`flex items-center gap-3 rounded-xl border px-3.5 py-2 transition-colors ${
              autoSchedule
                ? "border-emerald-500/40 bg-emerald-500/10"
                : "border-zinc-800 bg-zinc-900/70"
            }`}
          >
            <div className="flex items-center gap-2">
              <Bot
                className={`h-4 w-4 ${
                  autoSchedule ? "text-emerald-400" : "text-zinc-400"
                }`}
              />
              <div className="leading-tight">
                <div className="text-xs font-semibold text-zinc-100">
                  Auto-Pilot
                </div>
                <div className="text-[11px] text-zinc-400">
                  {autoSchedule ? "Auto-schedules slots" : "Review first"}
                </div>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoSchedule}
              aria-label="Toggle Full Auto-Pilot Mode"
              onClick={() => onToggleAutoSchedule(!autoSchedule)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 focus:ring-offset-[#08090d] ${
                autoSchedule ? "bg-emerald-500" : "bg-zinc-700"
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ${
                  autoSchedule ? "translate-x-5" : "translate-x-0"
                }`}
              />
            </button>
          </div>

          {/* YouTube Auth Badge / Action */}
          {authLoading ? (
            <div className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/70 px-3.5 py-2 text-xs text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin text-zinc-400" />
              Checking YouTube...
            </div>
          ) : isConnected ? (
            <div className="flex items-center gap-2.5 rounded-xl border border-zinc-800 bg-zinc-900/90 py-1.5 pl-2.5 pr-2">
              {authStatus?.channel_thumbnail ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={authStatus.channel_thumbnail}
                  alt={authStatus.channel_title || "YouTube channel"}
                  className="h-7 w-7 rounded-full border border-zinc-700 object-cover"
                />
              ) : (
                <div className="flex h-7 w-7 items-center justify-center rounded-full bg-red-500/15 text-red-400">
                  <Youtube className="h-4 w-4" />
                </div>
              )}
              <div className="leading-tight">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                  <span className="h-2 w-2 rounded-full bg-emerald-400" />
                  <span className="max-w-[140px] truncate">
                    {authStatus?.channel_title || "YouTube Connected"}
                  </span>
                </div>
                <div className="text-[10px] text-zinc-400">Channel active</div>
              </div>
              <button
                type="button"
                onClick={onLogout}
                disabled={loggingOut}
                title="Disconnect YouTube channel"
                className="ml-1 inline-flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-800/80 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300 disabled:opacity-50"
              >
                {loggingOut ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <LogOut className="h-3.5 w-3.5" />
                )}
                <span>Logout</span>
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              {missingSecrets ? (
                <span
                  title="Clip generation, MP4/Cover download, and YT/IG copy packs work right now. To enable direct 1-click YouTube auto-upload later, add YOUTUBE_CLIENT_SECRETS_JSON in Vercel Environment Variables."
                  className="hidden items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-medium text-emerald-300 md:inline-flex"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Manual Export Ready
                </span>
              ) : (
                <a
                  href={getYouTubeLoginUrl()}
                  className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white shadow-lg shadow-red-600/20 transition hover:bg-red-500 focus:outline-none focus:ring-2 focus:ring-red-500 focus:ring-offset-2 focus:ring-offset-[#08090d]"
                >
                  <Youtube className="h-4 w-4" />
                  <span>Connect YouTube</span>
                </a>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
