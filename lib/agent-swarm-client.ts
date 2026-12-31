import { metric } from "@vercel/functions";
import { scrubSecrets, scrubString } from "./security";
import { syncSwarmSnapshot } from "./storage";
import type {
  AgentSwarmAgentSummary,
  AgentSwarmMcpServerSummary,
  AgentSwarmTaskSummary,
} from "./types";

function getAgentSwarmUrl(): string {
  const raw = (process.env.AGENT_SWARM_URL || "https://swarm.nodemesh.uk").trim().replace(/\/+$/, "");
  try {
    return new URL(raw).origin;
  } catch {
    return raw;
  }
}

function getAgentSwarmToken(): string {
  return (process.env.AGENT_SWARM_TOKEN || "").trim();
}

export function isAgentSwarmConfigured(): boolean {
  if (process.env.SWARM_V2_AGENT_SWARM_OFFLINE === "1") return false;
  return Boolean(getAgentSwarmUrl() && getAgentSwarmToken());
}

export function getAgentSwarmConfigStatus(): {
  configured: boolean;
  endpoint_host: string | null;
} {
  const raw = getAgentSwarmUrl();
  let host: string | null = null;
  if (raw) {
    try {
      host = new URL(raw).host;
    } catch {
      host = null;
    }
  }
  return {
    configured: isAgentSwarmConfigured(),
    endpoint_host: host,
  };
}

async function swarmRest<T = Record<string, unknown>>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const url = `${getAgentSwarmUrl()}${path}`;
  const token = getAgentSwarmToken();
  if (!url || !token) {
    throw new Error("AGENT_SWARM_URL and AGENT_SWARM_TOKEN are not configured.");
  }
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("User-Agent", "Swarm-v2-Vercel-Hub/0.9");
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const resp = await fetch(url, {
    ...init,
    headers,
    signal: AbortSignal.timeout(25_000),
    cache: "no-store",
  });
  const text = await resp.text();
  let parsed: unknown = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text.slice(0, 1000) };
  }
  if (!resp.ok) {
    const errMsg =
      (parsed && typeof parsed === "object" && "error" in parsed
        ? String((parsed as { error: unknown }).error)
        : "") || `HTTP ${resp.status}`;
    throw new Error(`Swarm API ${path} failed: ${errMsg}`);
  }
  return parsed as T;
}

function parseSseOrJson(rawText: string, contentType: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  if (!trimmed) return {};
  if (
    contentType.includes("text/event-stream") ||
    trimmed.startsWith("event:") ||
    trimmed.startsWith("data:")
  ) {
    const dataLines = trimmed
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .filter(Boolean);
    for (let i = dataLines.length - 1; i >= 0; i -= 1) {
      try {
        return JSON.parse(dataLines[i]) as Record<string, unknown>;
      } catch {
        // continue
      }
    }
    return { raw: trimmed.slice(0, 2000) };
  }
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return { raw: trimmed.slice(0, 2000) };
  }
}

export async function callUserMcpTool(
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ contentText: string; structured?: unknown; isError: boolean }> {
  const baseUrl = getAgentSwarmUrl();
  const token = getAgentSwarmToken();
  if (!baseUrl || !token) {
    throw new Error("AGENT_SWARM_URL and AGENT_SWARM_TOKEN are not configured.");
  }
  const startedAt = performance.now();
  const mcpUrl = `${baseUrl}/mcp-user`;
  const commonHeaders: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "User-Agent": "Swarm-v2-Vercel-Hub/0.9",
  };

  const initResp = await fetch(mcpUrl, {
    method: "POST",
    headers: commonHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "swarm-v2-cloud-hub", version: "0.9.0" },
      },
    }),
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });

  if (!initResp.ok) {
    throw new Error(`Swarm MCP initialize failed (HTTP ${initResp.status})`);
  }
  const sessionId = initResp.headers.get("mcp-session-id") || "";

  const callHeaders: Record<string, string> = {
    ...commonHeaders,
    ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
  };

  const callResp = await fetch(mcpUrl, {
    method: "POST",
    headers: callHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: toolName,
        arguments: args,
      },
    }),
    signal: AbortSignal.timeout(45_000),
    cache: "no-store",
  });

  const rawText = await callResp.text();
  if (!callResp.ok) {
    metric("swarm.mcp_user.call_ms", performance.now() - startedAt, {
      tool: toolName,
      outcome: "error",
    });
    throw new Error(`Swarm MCP tool ${toolName} failed (HTTP ${callResp.status}): ${rawText.slice(0, 300)}`);
  }

  const parsed = parseSseOrJson(rawText, callResp.headers.get("content-type") || "");
  if (parsed.error && typeof parsed.error === "object") {
    const errObj = parsed.error as { message?: string };
    metric("swarm.mcp_user.call_ms", performance.now() - startedAt, {
      tool: toolName,
      outcome: "error",
    });
    throw new Error(errObj.message || `MCP JSON-RPC error calling ${toolName}`);
  }

  const result = (parsed.result || {}) as {
    content?: Array<{ type?: string; text?: string }>;
    structuredContent?: unknown;
    isError?: boolean;
  };
  const contentText = (result.content || [])
    .map((c) => c.text || "")
    .filter(Boolean)
    .join("\n");

  metric("swarm.mcp_user.call_ms", performance.now() - startedAt, {
    tool: toolName,
    outcome: result.isError ? "error" : "success",
  });

  return {
    contentText,
    structured: result.structuredContent,
    isError: Boolean(result.isError),
  };
}

export async function listAgentSwarmOverview(): Promise<{
  health: Record<string, unknown> | null;
  onboarding: Record<string, unknown> | null;
  agents: AgentSwarmAgentSummary[];
  mcp_servers: AgentSwarmMcpServerSummary[];
  recent_tasks: AgentSwarmTaskSummary[];
  workflows: Array<Record<string, unknown>>;
  schedules: Array<Record<string, unknown>>;
  skills: Array<Record<string, unknown>>;
  scripts: Array<Record<string, unknown>>;
  repos: Array<Record<string, unknown>>;
  pages: Array<Record<string, unknown>>;
  note: string | null;
}> {
  const [
    healthRes,
    onboardingRes,
    agentsRes,
    mcpRes,
    tasksRes,
    workflowsRes,
    schedulesRes,
    skillsRes,
    scriptsRes,
    reposRes,
    pagesRes,
  ] = await Promise.allSettled([
    fetch(`${getAgentSwarmUrl()}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    }).then((r) => r.json() as Promise<Record<string, unknown>>),
    swarmRest<Record<string, unknown>>("/api/onboarding"),
    swarmRest<{ agents?: Array<Record<string, unknown>> }>("/api/agents"),
    swarmRest<{ servers?: Array<Record<string, unknown>> }>("/api/mcp-servers"),
    swarmRest<{ tasks?: Array<Record<string, unknown>> }>("/api/tasks?limit=30"),
    swarmRest<Array<Record<string, unknown>> | { workflows?: Array<Record<string, unknown>> }>(
      "/api/workflows",
    ),
    swarmRest<{ schedules?: Array<Record<string, unknown>> }>("/api/schedules"),
    swarmRest<{ skills?: Array<Record<string, unknown>> }>("/api/skills"),
    swarmRest<{ scripts?: Array<Record<string, unknown>> }>("/api/scripts"),
    swarmRest<{ repos?: Array<Record<string, unknown>> }>("/api/repos"),
    swarmRest<{ pages?: Array<Record<string, unknown>> }>("/api/pages"),
  ]);

  const rawAgents =
    agentsRes.status === "fulfilled" && Array.isArray(agentsRes.value.agents)
      ? agentsRes.value.agents
      : [];
  const agents: AgentSwarmAgentSummary[] = rawAgents.map((a) => ({
    id: String(a.id || ""),
    name: String(a.name || ""),
    role: String(a.role || "worker"),
    status: String(a.status || "unknown"),
    provider:
      (a.provider ? String(a.provider) : undefined) ||
      ((a.harnessConfig as Record<string, unknown> | undefined)?.provider
        ? String((a.harnessConfig as Record<string, unknown>).provider)
        : undefined),
    model:
      (a.model ? String(a.model) : undefined) ||
      ((a.harnessConfig as Record<string, unknown> | undefined)?.model
        ? String((a.harnessConfig as Record<string, unknown>).model)
        : undefined),
    capabilities: Array.isArray(a.capabilities) ? a.capabilities.map(String) : [],
    capacity: a.capacity as AgentSwarmAgentSummary["capacity"],
  }));

  const rawServers =
    mcpRes.status === "fulfilled" && Array.isArray(mcpRes.value.servers)
      ? mcpRes.value.servers
      : [];
  const mcp_servers: AgentSwarmMcpServerSummary[] = rawServers.map((s) => ({
    id: String(s.id || ""),
    name: String(s.name || ""),
    description: s.description ? String(s.description) : undefined,
    transport: String(s.transport || "http"),
    url: s.url ? String(s.url) : undefined,
    isEnabled: Boolean(s.isEnabled),
    installCount: Number(s.installCount || 0),
  }));

  const rawTasks =
    tasksRes.status === "fulfilled" && Array.isArray(tasksRes.value.tasks)
      ? tasksRes.value.tasks
      : [];
  const recent_tasks: AgentSwarmTaskSummary[] = rawTasks.map((t) => ({
    id: String(t.id || ""),
    title: t.title ? String(t.title) : undefined,
    task: scrubString(String(t.task || "")).value,
    status: String(t.status || "pending"),
    agentId: t.agentId ? String(t.agentId) : undefined,
    provider: t.provider ? String(t.provider) : undefined,
    runModel: t.runModel ? String(t.runModel) : undefined,
    priority: typeof t.priority === "number" ? t.priority : undefined,
    progress: t.progress ? String(t.progress) : undefined,
    totalCostUsd: typeof t.totalCostUsd === "number" ? t.totalCostUsd : undefined,
    createdAt: t.createdAt ? String(t.createdAt) : undefined,
    finishedAt: t.finishedAt ? String(t.finishedAt) : undefined,
  }));

  const workflowsRaw = workflowsRes.status === "fulfilled" ? workflowsRes.value : [];
  const workflows = Array.isArray(workflowsRaw)
    ? workflowsRaw
    : Array.isArray(workflowsRaw?.workflows)
      ? workflowsRaw.workflows
      : [];

  const schedules =
    schedulesRes.status === "fulfilled" && Array.isArray(schedulesRes.value.schedules)
      ? schedulesRes.value.schedules
      : [];
  const skills =
    skillsRes.status === "fulfilled" && Array.isArray(skillsRes.value.skills)
      ? skillsRes.value.skills.map((s) => ({
          id: s.id,
          name: s.name,
          description: s.description,
          isEnabled: s.isEnabled,
          scope: s.scope,
          version: s.version,
        }))
      : [];
  const scripts =
    scriptsRes.status === "fulfilled" && Array.isArray(scriptsRes.value.scripts)
      ? scriptsRes.value.scripts.map((s) => ({
          id: s.id,
          name: s.name,
          description: s.description,
          intent: s.intent,
          scope: s.scope,
          version: s.version,
        }))
      : [];
  const repos =
    reposRes.status === "fulfilled" && Array.isArray(reposRes.value.repos)
      ? reposRes.value.repos
      : [];
  const pages =
    pagesRes.status === "fulfilled" && Array.isArray(pagesRes.value.pages)
      ? pagesRes.value.pages
      : [];

  const errors: string[] = [];
  if (agentsRes.status === "rejected") errors.push(`agents: ${String(agentsRes.reason)}`);
  if (tasksRes.status === "rejected") errors.push(`tasks: ${String(tasksRes.reason)}`);

  return {
    health: healthRes.status === "fulfilled" ? healthRes.value : null,
    onboarding: onboardingRes.status === "fulfilled" ? onboardingRes.value : null,
    agents,
    mcp_servers,
    recent_tasks,
    workflows,
    schedules,
    skills,
    scripts,
    repos,
    pages,
    note: errors.length > 0 ? errors.join(" | ") : null,
  };
}

export async function getAgentSwarmTaskDetails(
  taskId: string,
): Promise<Record<string, unknown>> {
  const res = await swarmRest<Record<string, unknown>>(
    `/api/tasks/${encodeURIComponent(taskId)}`,
  );
  return scrubSecrets(res).value;
}

export async function sendAgentSwarmTask(input: {
  task: string;
  priority?: number;
  agentId?: string;
  tags?: string[];
  taskType?: string;
}): Promise<Record<string, unknown>> {
  if (input.agentId) {
    const res = await swarmRest<Record<string, unknown>>("/api/tasks", {
      method: "POST",
      body: JSON.stringify({
        task: input.task,
        agentId: input.agentId,
        routingReason: "skill",
        priority: input.priority ?? 60,
        tags: input.tags || ["cloud-hub"],
        taskType: input.taskType || "hub-dispatch",
      }),
    });
    return scrubSecrets(res).value;
  }

  const mcpRes = await callUserMcpTool("send-task", {
    task: input.task,
    priority: input.priority ?? 60,
    tags: input.tags || ["cloud-hub"],
    taskType: input.taskType || "hub-dispatch",
  });
  return {
    ok: !mcpRes.isError,
    message: mcpRes.contentText,
    structured: scrubSecrets(mcpRes.structured || {}).value,
  };
}

export async function steerAgentSwarmTask(
  taskId: string,
  message: string,
): Promise<Record<string, unknown>> {
  const mcpRes = await callUserMcpTool("steer-task", { taskId, message });
  return { ok: !mcpRes.isError, message: mcpRes.contentText };
}

export async function cancelAgentSwarmTask(
  taskId: string,
  reason = "Cancelled from Vercel Cloud Hub",
): Promise<Record<string, unknown>> {
  const mcpRes = await callUserMcpTool("cancel-task", { taskId, reason });
  return { ok: !mcpRes.isError, message: mcpRes.contentText };
}

export async function registerAgentSwarmRepo(input: {
  name: string;
  url: string;
  clonePath?: string;
  defaultBranch?: string;
  autoClone?: boolean;
}): Promise<Record<string, unknown>> {
  const res = await swarmRest<Record<string, unknown>>("/api/repos", {
    method: "POST",
    body: JSON.stringify({
      name: input.name,
      url: input.url,
      clonePath: input.clonePath || `/workspace/repos/${input.name}`,
      defaultBranch: input.defaultBranch || "main",
      autoClone: input.autoClone ?? true,
    }),
  });
  return scrubSecrets(res).value;
}

export async function triggerAgentSwarmWorkflow(
  workflowId: string,
): Promise<Record<string, unknown>> {
  const res = await swarmRest<Record<string, unknown>>(
    `/api/workflows/${encodeURIComponent(workflowId)}/trigger`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
  return scrubSecrets(res).value;
}

export async function syncRemoteAgentSwarmToHub(
  swarmId = "remote-agent-swarm",
): Promise<{
  swarm_id: string;
  agents_count: number;
  tasks_count: number;
  synced_at: string;
}> {
  const overview = await listAgentSwarmOverview();

  const members = overview.agents.map((a) => ({
    name: a.name,
    role: a.role,
    state: a.status === "busy" ? "working" : a.status === "idle" ? "waiting" : a.status,
    model: a.model || a.provider || "default",
    workspace_mode: "container",
    channels: ["main", "remote"],
  }));

  const recentMessages = overview.recent_tasks.slice(0, 40).map((t, idx) => ({
    seq: idx + 1,
    agent:
      overview.agents.find((a) => a.id === t.agentId)?.name ||
      t.provider ||
      "swarm",
    channel: "remote",
    kind:
      t.status === "completed"
        ? "done"
        : t.status === "failed"
          ? "blocked"
          : t.status === "in_progress"
            ? "update"
            : "brief",
    text: `${t.title ? `${t.title}: ` : ""}${t.task.slice(0, 400)}`,
    ts: t.finishedAt || t.createdAt || new Date().toISOString(),
  }));

  const syncRes = await syncSwarmSnapshot({
    swarm_id: swarmId,
    version: String(overview.health?.version || "2.25.4"),
    snapshot: {
      title: `Remote Agent Swarm (${getAgentSwarmConfigStatus().endpoint_host || "swarm.nodemesh.uk"})`,
      members,
      channels: [
        { name: "main", topic: "Core remote swarm stream", message_count: recentMessages.length },
        { name: "remote", topic: "Tasks & delegations", message_count: recentMessages.length },
      ],
      recent_messages: recentMessages,
      backends: {
        remote: {
          name: "remote",
          label: "Remote Swarm",
          status: overview.health?.status === "ok" ? "online" : "degraded",
          detail: `${overview.agents.length} agents · ${overview.mcp_servers.length} MCP`,
        },
      },
    },
  });

  return {
    swarm_id: syncRes.swarm_id,
    agents_count: overview.agents.length,
    tasks_count: overview.recent_tasks.length,
    synced_at: syncRes.synced_at,
  };
}
