import { NextResponse } from "next/server";
import {
  cancelAgentSwarmTask,
  getAgentSwarmConfigStatus,
  getAgentSwarmTaskDetails,
  listAgentSwarmOverview,
  registerAgentSwarmRepo,
  sendAgentSwarmTask,
  steerAgentSwarmTask,
  syncRemoteAgentSwarmToHub,
  triggerAgentSwarmWorkflow,
} from "@/lib/agent-swarm-client";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const status = getAgentSwarmConfigStatus();
  if (!status.configured) {
    return NextResponse.json({
      ok: true,
      agent_swarm: status,
      agents: [],
      mcp_servers: [],
      recent_tasks: [],
      workflows: [],
      schedules: [],
      skills: [],
      scripts: [],
      repos: [],
      pages: [],
      health: null,
      onboarding: null,
      note: "AGENT_SWARM_TOKEN is not configured.",
    });
  }

  const { searchParams } = new URL(request.url);
  const taskId = (searchParams.get("taskId") || "").trim();

  if (taskId) {
    try {
      const task = await getAgentSwarmTaskDetails(taskId);
      return NextResponse.json({ ok: true, agent_swarm: status, task });
    } catch (err) {
      return NextResponse.json(
        { ok: false, agent_swarm: status, error: err instanceof Error ? err.message : String(err) },
        { status: 400 },
      );
    }
  }

  const overview = await listAgentSwarmOverview();
  return NextResponse.json({
    ok: true,
    agent_swarm: status,
    ...overview,
  });
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const status = getAgentSwarmConfigStatus();
  if (!status.configured) {
    return NextResponse.json(
      { ok: false, error: "AGENT_SWARM_TOKEN is not configured." },
      { status: 400 },
    );
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const op = String(body.op || "sync");

    if (op === "sync") {
      const res = await syncRemoteAgentSwarmToHub(
        typeof body.swarm_id === "string" ? body.swarm_id : "remote-agent-swarm",
      );
      return NextResponse.json({ ok: true, op, ...res });
    }

    if (op === "send_task") {
      const task = String(body.task || "").trim();
      if (!task) {
        return NextResponse.json({ ok: false, error: "task is required." }, { status: 400 });
      }
      const res = await sendAgentSwarmTask({
        task,
        priority: typeof body.priority === "number" ? body.priority : undefined,
        agentId: typeof body.agentId === "string" ? body.agentId : undefined,
        tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
        taskType: typeof body.taskType === "string" ? body.taskType : undefined,
      });
      return NextResponse.json({ ok: true, op, result: res });
    }

    if (op === "steer_task") {
      const taskId = String(body.taskId || "").trim();
      const message = String(body.message || "").trim();
      if (!taskId || !message) {
        return NextResponse.json({ ok: false, error: "taskId and message are required." }, { status: 400 });
      }
      const res = await steerAgentSwarmTask(taskId, message);
      return NextResponse.json({ ok: true, op, result: res });
    }

    if (op === "cancel_task") {
      const taskId = String(body.taskId || "").trim();
      if (!taskId) {
        return NextResponse.json({ ok: false, error: "taskId is required." }, { status: 400 });
      }
      const res = await cancelAgentSwarmTask(
        taskId,
        typeof body.reason === "string" ? body.reason : undefined,
      );
      return NextResponse.json({ ok: true, op, result: res });
    }

    if (op === "register_repo") {
      const name = String(body.name || "").trim();
      const url = String(body.url || "").trim();
      if (!name || !url) {
        return NextResponse.json({ ok: false, error: "name and url are required." }, { status: 400 });
      }
      const res = await registerAgentSwarmRepo({
        name,
        url,
        clonePath: typeof body.clonePath === "string" ? body.clonePath : undefined,
        defaultBranch: typeof body.defaultBranch === "string" ? body.defaultBranch : "main",
        autoClone: body.autoClone !== false,
      });
      return NextResponse.json({ ok: true, op, result: res });
    }

    if (op === "trigger_workflow") {
      const workflowId = String(body.workflowId || body.workflow_id || "").trim();
      if (!workflowId) {
        return NextResponse.json({ ok: false, error: "workflowId is required." }, { status: 400 });
      }
      const res = await triggerAgentSwarmWorkflow(workflowId);
      return NextResponse.json({ ok: true, op, result: res });
    }

    return NextResponse.json({ ok: false, error: `Unsupported op: ${op}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
