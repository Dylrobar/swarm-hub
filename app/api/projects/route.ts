import { NextResponse } from "next/server";
import { triggerAgentSwarmWorkflow } from "@/lib/agent-swarm-client";
import {
  getUnifiedProjectsOverview,
  syncRepoToSwarmAndHub,
  triggerCrossProjectChain,
} from "@/lib/integrations";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";
import type { ProjectConnectionRecord } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const overview = await getUnifiedProjectsOverview();
  return NextResponse.json({ ok: true, ...overview });
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const op = String(body.op || "chain_pipeline");

    if (op === "register_repo") {
      const name = String(body.name || "").trim();
      const repo = String(body.repo || "").trim();
      if (!name || !repo) {
        return NextResponse.json(
          { ok: false, error: "name and repo (owner/repo) are required." },
          { status: 400 },
        );
      }
      const res = await syncRepoToSwarmAndHub({
        name,
        repo,
        url: typeof body.url === "string" ? body.url : undefined,
        kind: typeof body.kind === "string" ? (body.kind as ProjectConnectionRecord["kind"]) : undefined,
        defaultBranch: typeof body.defaultBranch === "string" ? body.defaultBranch : "main",
        autoClone: body.autoClone !== false,
      });
      return NextResponse.json({ ok: true, op, ...res });
    }

    if (op === "trigger_swarm_workflow") {
      const workflowId = String(body.workflow_id || "").trim();
      if (!workflowId) {
        return NextResponse.json({ ok: false, error: "workflow_id is required." }, { status: 400 });
      }
      const result = await triggerAgentSwarmWorkflow(workflowId);
      return NextResponse.json({ ok: true, op, result });
    }

    const res = await triggerCrossProjectChain({
      swarm_id: typeof body.swarm_id === "string" ? body.swarm_id : "default",
      target_domain: typeof body.target_domain === "string" ? body.target_domain : "nodemesh.uk",
      workflow_id: typeof body.workflow_id === "string" ? body.workflow_id : undefined,
    });
    return NextResponse.json({ ok: true, op: "chain_pipeline", ...res });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
