import { createHash } from "node:crypto";
import { FatalError } from "workflow";

function getBackendUrl(): string {
  const url =
    process.env.BACKEND_INTERNAL_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    "http://127.0.0.1:8000";
  return url.replace(/\/$/, "");
}

function getInternalSecretHeader(): string {
  const raw =
    process.env.INTERNAL_JOB_SECRET?.trim() ||
    process.env.BLOB_READ_WRITE_TOKEN?.trim() ||
    "clipflow-local-dev";
  return createHash("sha256").update(raw, "utf-8").digest("hex");
}

async function callBackendStep<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${getBackendUrl()}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-clipflow-internal": getInternalSecretHeader(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (!res.ok) {
    let msg = `Backend step ${path} failed (${res.status})`;
    try {
      const data = await res.json();
      if (typeof data?.detail === "string") msg = data.detail;
    } catch {
      // ignore non-JSON error
    }
    if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) {
      throw new Error(msg);
    }
    throw new FatalError(msg);
  }

  return (await res.json()) as T;
}

async function downloadStep(jobId: number, youtubeCookies?: string) {
  "use step";
  console.log(`[workflow] job ${jobId}: download step`);
  return callBackendStep<{ job_id: number; raw_blob_url?: string }>(
    `/api/internal/jobs/${jobId}/download`,
    youtubeCookies ? { youtube_cookies: youtubeCookies } : undefined
  );
}

async function transcribeStep(jobId: number, youtubeCookies?: string) {
  "use step";
  console.log(`[workflow] job ${jobId}: transcribe step`);
  return callBackendStep<{ job_id: number; transcript_blob_url?: string }>(
    `/api/internal/jobs/${jobId}/transcribe`,
    youtubeCookies ? { youtube_cookies: youtubeCookies } : undefined
  );
}

async function analyzeStep(jobId: number) {
  "use step";
  console.log(`[workflow] job ${jobId}: analyze step`);
  return callBackendStep<{ job_id: number; clip_ids: number[] }>(
    `/api/internal/jobs/${jobId}/analyze`
  );
}

async function renderClipStep(clipId: number) {
  "use step";
  console.log(`[workflow] clip ${clipId}: render step`);
  return callBackendStep<{ clip_id: number; rendered: boolean }>(
    `/api/internal/clips/${clipId}/render`
  );
}

async function finalizeStep(jobId: number) {
  "use step";
  console.log(`[workflow] job ${jobId}: finalize step`);
  return callBackendStep<{ job_id: number; status: string; clip_ids: number[] }>(
    `/api/internal/jobs/${jobId}/finalize`
  );
}

async function failStep(jobId: number, errorMessage: string) {
  "use step";
  console.error(`[workflow] job ${jobId} failed: ${errorMessage}`);
  await fetch(`${getBackendUrl()}/api/internal/jobs/${jobId}/fail`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-clipflow-internal": getInternalSecretHeader(),
    },
    body: JSON.stringify({ error_message: errorMessage }),
  }).catch(() => {});
}

async function checkBackendDatabaseStep() {
  "use step";
  try {
    const res = await fetch(`${getBackendUrl()}/api/health`);
    if (res.ok) {
      const data = (await res.json()) as { database?: string };
      return data.database === "postgres";
    }
  } catch {
    // Fall back to sequential mode
  }
  return false;
}

export async function processVideoJobWorkflow(
  jobId: number,
  youtubeCookies?: string
) {
  "use workflow";
  console.log(`[workflow] starting job ${jobId}`);

  try {
    const useParallelRenders = await checkBackendDatabaseStep();
    await downloadStep(jobId, youtubeCookies);
    await transcribeStep(jobId, youtubeCookies);
    const { clip_ids: clipIds } = await analyzeStep(jobId);

    if (useParallelRenders) {
      await Promise.all(clipIds.map((clipId) => renderClipStep(clipId)));
    } else {
      for (const clipId of clipIds) {
        await renderClipStep(clipId);
      }
    }

    return await finalizeStep(jobId);
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : "Pipeline workflow failed.";
    const cleanMsg = rawMsg.replace(/^FatalError:\s*/i, "");
    await failStep(jobId, cleanMsg);
    throw err;
  }
}
