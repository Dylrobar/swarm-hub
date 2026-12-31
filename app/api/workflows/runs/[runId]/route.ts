import { NextResponse } from "next/server";
import { listDags } from "@/lib/dag-workflow";
import { verifyReadAuth } from "@/lib/security";
import { getActiveWorkflowMode, getWorkflowRunDetails, isWorkflowRuntimeEnabled } from "@/lib/workflow-bridge";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ runId: string }> },
) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const { runId } = await context.params;
  const decodedRunId = decodeURIComponent(runId);
  const [wfRun, dagsList] = await Promise.all([
    getWorkflowRunDetails(decodedRunId),
    listDags("*"),
  ]);

  const matchingDag = dagsList.dags.find((d) => d.workflow_run_id === decodedRunId) || null;
  return NextResponse.json({
    ok: true,
    workflow_mode: getActiveWorkflowMode(),
    workflow_runtime_enabled: isWorkflowRuntimeEnabled(),
    workflow_run: wfRun,
    dag: matchingDag,
  });
}
