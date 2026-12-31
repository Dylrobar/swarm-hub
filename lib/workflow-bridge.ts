import crypto from "node:crypto";
import { getRun, resumeHook, start } from "workflow/api";
import { swarmDagWorkflow, type SwarmDagHookEvent, type SwarmDagWorkflowInput } from "../workflows/swarm-dag";
import { isVercelQueueConfigured } from "./queue";
import type { WorkflowMode } from "./types";

export function isWorkflowRuntimeEnabled(): boolean {
  if (process.env.SWARM_V2_DISABLE_WORKFLOW === "1") return false;
  return Boolean(
    process.env.VERCEL === "1" ||
      (process.env.WORKFLOW_VERCEL_BACKEND || "").trim() ||
      (process.env.VERCEL_OIDC_TOKEN || "").trim() ||
      process.env.NODE_ENV === "production",
  );
}

export function getActiveWorkflowMode(): WorkflowMode {
  if (isWorkflowRuntimeEnabled()) return "vercel_workflow";
  if (isVercelQueueConfigured()) return "vercel_queue";
  return "durable_store";
}

export function getWorkflowCapabilities() {
  return {
    workflow_mode: getActiveWorkflowMode(),
    workflow_runtime_enabled: isWorkflowRuntimeEnabled(),
    workflow_vm: (process.env.WORKFLOW_VM || "default").trim(),
  };
}

export async function startDagWorkflowRun(input: SwarmDagWorkflowInput): Promise<{
  workflow_run_id: string;
  workflow_mode: WorkflowMode;
  started: boolean;
}> {
  const fallbackRunId = `wfrun_${crypto.randomBytes(6).toString("hex")}`;
  if (!isWorkflowRuntimeEnabled()) {
    return {
      workflow_run_id: fallbackRunId,
      workflow_mode: getActiveWorkflowMode(),
      started: false,
    };
  }

  try {
    const run = await start(swarmDagWorkflow, [input]);
    return {
      workflow_run_id: run.runId || fallbackRunId,
      workflow_mode: "vercel_workflow",
      started: true,
    };
  } catch (err) {
    console.warn("[workflow-bridge] Falling back from workflow.start:", err);
    return {
      workflow_run_id: fallbackRunId,
      workflow_mode: isVercelQueueConfigured() ? "vercel_queue" : "durable_store",
      started: false,
    };
  }
}

export async function resumeDagWorkflowHook(
  dagId: string,
  payload: SwarmDagHookEvent,
): Promise<boolean> {
  if (!isWorkflowRuntimeEnabled()) return false;
  try {
    await resumeHook(`dag:${dagId}`, payload);
    return true;
  } catch {
    return false;
  }
}

export async function getWorkflowRunDetails(runId: string): Promise<{
  run_id: string;
  exists: boolean;
  status: string;
  workflow_name: string | null;
  created_at: string | null;
  started_at: string | null;
  completed_at: string | null;
}> {
  if (!runId || !isWorkflowRuntimeEnabled() || runId.startsWith("wfrun_")) {
    return {
      run_id: runId,
      exists: false,
      status: runId.startsWith("wfrun_") ? "durable_store_managed" : "unknown",
      workflow_name: "swarmDagWorkflow",
      created_at: null,
      started_at: null,
      completed_at: null,
    };
  }

  try {
    const run = getRun(runId);
    const exists = await run.exists;
    if (!exists) {
      return {
        run_id: runId,
        exists: false,
        status: "not_found",
        workflow_name: null,
        created_at: null,
        started_at: null,
        completed_at: null,
      };
    }
    const [status, workflowName, createdAt, startedAt, completedAt] = await Promise.all([
      run.status,
      run.workflowName.catch(() => "swarmDagWorkflow"),
      run.createdAt.then((d: Date) => d.toISOString()).catch(() => null),
      run.startedAt.then((d: Date | undefined) => (d ? d.toISOString() : null)).catch(() => null),
      run.completedAt.then((d: Date | undefined) => (d ? d.toISOString() : null)).catch(() => null),
    ]);
    return {
      run_id: runId,
      exists: true,
      status: String(status),
      workflow_name: workflowName,
      created_at: createdAt,
      started_at: startedAt,
      completed_at: completedAt,
    };
  } catch (err) {
    return {
      run_id: runId,
      exists: false,
      status: err instanceof Error ? err.message : "unavailable",
      workflow_name: "swarmDagWorkflow",
      created_at: null,
      started_at: null,
      completed_at: null,
    };
  }
}
