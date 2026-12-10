import { NextResponse } from "next/server";
import { start } from "workflow/api";
import { processVideoJobWorkflow } from "@/workflows/process-job";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { jobId?: number };
    const jobId = Number(body?.jobId);
    if (!Number.isInteger(jobId) || jobId <= 0) {
      return NextResponse.json({ detail: "Valid jobId is required." }, { status: 400 });
    }
    const run = await start(processVideoJobWorkflow, [jobId]);
    return NextResponse.json({ ok: true, runId: run.runId });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to start job workflow.";
    return NextResponse.json({ detail: message }, { status: 500 });
  }
}
