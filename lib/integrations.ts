import crypto from "node:crypto";
import { metric } from "@vercel/functions";
import {
  callUserMcpTool,
  isAgentSwarmConfigured,
  listAgentSwarmOverview,
  registerAgentSwarmRepo,
  sendAgentSwarmTask,
  triggerAgentSwarmWorkflow,
} from "./agent-swarm-client";
import {
  listC2Nodes,
  listC2Probes,
  listDomainIntelRuns,
  listMcpBridgeRuns,
  listProjectConnections,
  recordC2Probe,
  recordDomainIntelRun,
  recordMcpBridgeRun,
  upsertC2Node,
  upsertProjectConnection,
} from "./db";
import { dispatchDag } from "./dag-workflow";
import { publishToSwarmQueue } from "./queue";
import { sanitizeId, scrubSecrets, scrubString } from "./security";
import type {
  C2EdgeNodeRecord,
  C2ProbeRecord,
  DomainIntelRunRecord,
  McpBridgeRunRecord,
  ProjectConnectionRecord,
} from "./types";

export const MCP_BRIDGE_TOOLS = [
  {
    name: "openrouter_code_review",
    provider: "OpenRouter / Claude 5.6 -> Kimi K3.1",
    description: "Cross-family adversarial code review with automatic model fallback.",
    defaultModel: "anthropic/claude-sonnet-5.6",
  },
  {
    name: "deepseek_v4_reason",
    provider: "DeepSeek V4 Direct",
    description: "1M-context reasoning, architecture audit, and root-cause verification.",
    defaultModel: "deepseek-v4-pro",
  },
  {
    name: "deepseek_web_search",
    provider: "DeepSeek Search",
    description: "Raw web search via /v1/tools/search with rerank_score filtering.",
    defaultModel: "deepseek-search",
  },
  {
    name: "openrouter_grounded_research",
    provider: "OpenRouter Web Plugin",
    description: "Live web-grounded technical research via exa, firecrawl, or perplexity.",
    defaultModel: "moonshotai/kimi-k3.1-pro",
  },
] as const;

export const DOMAIN_INTEL_TOOLS = [
  {
    id: "whoxy-lookup",
    label: "Whoxy WHOIS & History",
    actions: ["whois", "history", "reverse", "balance"],
    description: "Live domain ownership, registrar records, reverse WHOIS, and quota balance.",
  },
  {
    id: "leakix-lookup",
    label: "LeakIX Exposure Recon",
    actions: ["domain", "host", "subdomains", "search"],
    description: "Exposed services, subdomains, host ports, and leak events.",
  },
  {
    id: "viewdns-lookup",
    label: "ViewDNS Network & DNS",
    actions: [
      "dnsrecord",
      "iphistory",
      "subdomains",
      "reverseip",
      "reversedns",
      "reversens",
      "reversemx",
      "whois",
      "reversewhois",
      "httpheaders",
      "iplocation",
      "abuselookup",
      "portscan",
      "balance",
    ],
    description: "Authoritative DNS records, reverse IP/NS/MX/WHOIS, IP history, and port scan.",
  },
] as const;

export function getMcpBridgeUrl(): string {
  return (process.env.MCP_BRIDGE_URL || "https://mcp.nodemesh.uk").trim().replace(/\/+$/, "");
}

function getMcpBridgeToken(): string {
  return (process.env.MCP_BRIDGE_TOKEN || process.env.SWARM_BRIDGE_MCP_AUTH || "").trim();
}

export function isValidExternalHttpsUrl(rawUrl: string): { ok: boolean; normalized?: string; error?: string } {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:") {
      return { ok: false, error: "URL must use https://" };
    }
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === "localhost" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host === "::1" ||
      host === "[::1]"
    ) {
      return { ok: false, error: "Private or loopback hostnames are not permitted." };
    }
    return { ok: true, normalized: parsed.toString() };
  } catch {
    return { ok: false, error: "Invalid URL syntax." };
  }
}

export function validateDomainIntelInput(input: {
  tool: string;
  action?: string;
  target?: string;
}): {
  tool: DomainIntelRunRecord["tool"];
  action: string;
  target: string;
} {
  const tool = input.tool as DomainIntelRunRecord["tool"];
  if (tool !== "whoxy-lookup" && tool !== "leakix-lookup" && tool !== "viewdns-lookup") {
    throw new Error("tool must be 'whoxy-lookup', 'leakix-lookup', or 'viewdns-lookup'.");
  }
  const defaultAction =
    tool === "whoxy-lookup" ? "whois" : tool === "leakix-lookup" ? "domain" : "dnsrecord";
  const action = sanitizeId(input.action || defaultAction, defaultAction);
  const target = String(input.target || "").trim();

  if ((tool === "whoxy-lookup" || tool === "viewdns-lookup") && action === "balance") {
    return { tool, action: "balance", target: target || "account" };
  }

  if (!target) {
    throw new Error(`target is required for ${tool} (${action}).`);
  }
  if (target.length > 253 || !/^[A-Za-z0-9._:@/+ -]{1,253}$/.test(target)) {
    throw new Error("target contains invalid characters or exceeds maximum length.");
  }
  return { tool, action, target };
}

export function classifyC2ProbeResult(input: {
  httpStatus: number | null;
  edgeHeader: string | null;
  cfRay: string | null;
  bodySnippet: string;
  errorMessage: string | null;
}): C2ProbeRecord["status"] {
  if (input.errorMessage) {
    return "error";
  }
  const status = input.httpStatus;
  if (status === 530 || /error\s*1033|cloudflare tunnel error|argo tunnel/i.test(input.bodySnippet)) {
    return "tunnel_offline";
  }
  if (status !== null && status >= 200 && status < 400) {
    return "online";
  }
  if (input.edgeHeader) {
    return status !== null && status >= 500 && status !== 502 && status !== 503
      ? "tunnel_offline"
      : "edge_only";
  }
  if (status !== null && status >= 500) {
    return "tunnel_offline";
  }
  return status !== null && status >= 400 ? "edge_only" : "error";
}

const DEFAULT_C2_NODES: C2EdgeNodeRecord[] = [
  {
    id: "nodemesh-c2-edge",
    label: "NodeMesh C2 Edge Proxy (nm-edge)",
    edge_url: "https://c2.nodemesh.uk/edge/health",
    origin_url: "https://c2.nodemesh.uk",
    tunnel_id: "e4e121e8-eee9-4321-adf0-bfe54501334f",
    status: "unknown",
    http_status: null,
    edge_header: null,
    latency_ms: null,
    last_error: null,
    last_checked_at: null,
    metadata: { worker: "nm-edge", route: "c2.nodemesh.uk/edge/*" },
  },
  {
    id: "nodemesh-c2-origin",
    label: "NodeMesh C2 Origin Tunnel",
    edge_url: "https://c2.nodemesh.uk",
    origin_url: "https://c2.nodemesh.uk",
    tunnel_id: "e4e121e8-eee9-4321-adf0-bfe54501334f",
    status: "unknown",
    http_status: null,
    edge_header: null,
    latency_ms: null,
    last_error: null,
    last_checked_at: null,
    metadata: { cname: "e4e121e8-eee9-4321-adf0-bfe54501334f.cfargotunnel.com" },
  },
  {
    id: "nodemesh-swarm-runtime",
    label: "Agent Swarm Control Plane",
    edge_url: "https://swarm.nodemesh.uk/health",
    origin_url: "https://swarm.nodemesh.uk",
    tunnel_id: null,
    status: "unknown",
    http_status: null,
    edge_header: null,
    latency_ms: null,
    last_error: null,
    last_checked_at: null,
    metadata: { service: "agent-swarm-runtime" },
  },
  {
    id: "nodemesh-mcp-bridge",
    label: "OpenRouter + DeepSeek MCP Bridge",
    edge_url: "https://mcp.nodemesh.uk/health",
    origin_url: "https://mcp.nodemesh.uk/mcp",
    tunnel_id: null,
    status: "unknown",
    http_status: null,
    edge_header: null,
    latency_ms: null,
    last_error: null,
    last_checked_at: null,
    metadata: { worker: "openrouter-deepseek-mcp" },
  },
  {
    id: "nodemesh-flagship-edge",
    label: "Cloudflare Flagship Edge Worker",
    edge_url: "https://swarm-v2-flagship-edge.demonrobar.workers.dev/api/health",
    origin_url: "https://swarm-v2-flagship-edge.demonrobar.workers.dev",
    tunnel_id: null,
    status: "unknown",
    http_status: null,
    edge_header: null,
    latency_ms: null,
    last_error: null,
    last_checked_at: null,
    metadata: { app_id: "5d651616-659f-4c24-8402-d98f9e0d0a34" },
  },
];

// --- MCP Bridge ---

export async function probeMcpBridgeHealth(): Promise<{
  reachable: boolean;
  status: string;
  server: string | null;
  version: string | null;
  tools: string[];
  latency_ms: number;
  error?: string;
}> {
  const startedAt = performance.now();
  try {
    const resp = await fetch(`${getMcpBridgeUrl()}/health`, {
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    return {
      reachable: resp.ok && data.status === "ok",
      status: String(data.status || `http_${resp.status}`),
      server: data.server ? String(data.server) : null,
      version: data.version ? String(data.version) : null,
      tools: Array.isArray(data.tools) ? data.tools.map(String) : MCP_BRIDGE_TOOLS.map((t) => t.name),
      latency_ms: Math.round(performance.now() - startedAt),
    };
  } catch (err) {
    return {
      reachable: false,
      status: "offline",
      server: null,
      version: null,
      tools: MCP_BRIDGE_TOOLS.map((t) => t.name),
      latency_ms: Math.round(performance.now() - startedAt),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function normalizeMcpBridgeArgs(
  toolName: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (toolName === "openrouter_code_review") {
    const codeOrDiff = String(args.code_or_diff ?? args.code ?? args.prompt ?? "").trim();
    const task = String(args.task ?? args.context ?? "Audit code and architecture").trim();
    const out: Record<string, unknown> = { task, code_or_diff: codeOrDiff };
    if (args.primary_model || args.model) out.primary_model = String(args.primary_model ?? args.model);
    if (args.effort) out.effort = String(args.effort);
    if (typeof args.max_tokens === "number") out.max_tokens = args.max_tokens;
    return out;
  }
  if (toolName === "deepseek_v4_reason") {
    const prompt = String(args.prompt ?? args.problem ?? args.question ?? args.query ?? "").trim();
    const out: Record<string, unknown> = { prompt };
    if (args.model) out.model = String(args.model);
    if (args.effort) out.effort = String(args.effort);
    if (args.system_prompt) out.system_prompt = String(args.system_prompt);
    return out;
  }
  if (toolName === "deepseek_web_search") {
    const query = String(args.query ?? args.question ?? args.prompt ?? "").trim();
    const out: Record<string, unknown> = { query };
    if (typeof args.count === "number") out.count = args.count;
    if (typeof args.min_rerank_score === "number") out.min_rerank_score = args.min_rerank_score;
    if (typeof args.need_content === "boolean") out.need_content = args.need_content;
    return out;
  }
  if (toolName === "openrouter_grounded_research") {
    const question = String(args.question ?? args.query ?? args.prompt ?? "").trim();
    const out: Record<string, unknown> = { question };
    if (args.model) out.model = String(args.model);
    if (args.search_engine) out.search_engine = String(args.search_engine);
    return out;
  }
  return args;
}

export async function invokeMcpBridgeTool(input: {
  tool: string;
  args: Record<string, unknown>;
  mode?: "auto" | "direct" | "swarm_delegated";
  agentId?: string;
}): Promise<McpBridgeRunRecord> {
  const startedAt = performance.now();
  const id = `mcp_${crypto.randomBytes(6).toString("hex")}`;
  const rawCleanArgs = scrubSecrets(input.args || {}).value;
  const toolName = sanitizeId(input.tool, "openrouter_code_review");
  const cleanArgs = normalizeMcpBridgeArgs(toolName, rawCleanArgs);
  const modelMeta = MCP_BRIDGE_TOOLS.find((t) => t.name === toolName);
  const model = cleanArgs.model
    ? String(cleanArgs.model)
    : cleanArgs.primary_model
      ? String(cleanArgs.primary_model)
      : modelMeta?.defaultModel || null;
  const token = getMcpBridgeToken();

  const shouldTryDirect = input.mode !== "swarm_delegated" && Boolean(token);

  if (shouldTryDirect) {
    try {
      const rpcRes = await fetch(`${getMcpBridgeUrl()}/mcp`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: toolName,
            arguments: cleanArgs,
          },
        }),
        signal: AbortSignal.timeout(45_000),
        cache: "no-store",
      });

      const bodyText = await rpcRes.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(bodyText) as Record<string, unknown>;
      } catch {
        const dataLines = bodyText
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim())
          .filter(Boolean);
        for (let i = dataLines.length - 1; i >= 0; i -= 1) {
          try {
            parsed = JSON.parse(dataLines[i]) as Record<string, unknown>;
            break;
          } catch {
            // continue
          }
        }
      }

      if (!rpcRes.ok || parsed.error) {
        const errText = parsed.error
          ? JSON.stringify(parsed.error)
          : `HTTP ${rpcRes.status}: ${bodyText.slice(0, 300)}`;
        throw new Error(errText);
      }

      const resultObj = (parsed.result || parsed) as Record<string, unknown>;
      const content = Array.isArray(resultObj.content) ? resultObj.content : [];
      const outputText = scrubString(
        content
          .map((c) => (c && typeof c === "object" && "text" in c ? String((c as { text: unknown }).text) : ""))
          .filter(Boolean)
          .join("\n") || JSON.stringify(resultObj, null, 2),
      ).value;

      const record: McpBridgeRunRecord = {
        id,
        tool: toolName,
        model,
        mode: "direct_mcp",
        status: resultObj.isError ? "failed" : "completed",
        latency_ms: Math.round(performance.now() - startedAt),
        input: cleanArgs,
        output_text: outputText,
        swarm_task_id: null,
        error: resultObj.isError ? outputText.slice(0, 400) : null,
        created_at: new Date().toISOString(),
      };
      await recordMcpBridgeRun(record).catch(() => {});
      metric("swarm.mcp_bridge.call", 1, { tool: toolName, mode: "direct_mcp", outcome: record.status });
      return record;
    } catch (err) {
      if (input.mode === "direct" || !isAgentSwarmConfigured()) {
        const record: McpBridgeRunRecord = {
          id,
          tool: toolName,
          model,
          mode: "direct_mcp",
          status: "failed",
          latency_ms: Math.round(performance.now() - startedAt),
          input: cleanArgs,
          output_text: "",
          swarm_task_id: null,
          error: scrubString(err instanceof Error ? err.message : String(err)).value,
          created_at: new Date().toISOString(),
        };
        await recordMcpBridgeRun(record).catch(() => {});
        metric("swarm.mcp_bridge.call", 1, { tool: toolName, mode: "direct_mcp", outcome: "failed" });
        return record;
      }
      // Fall through to Swarm delegation
    }
  }

  if (!isAgentSwarmConfigured()) {
    const record: McpBridgeRunRecord = {
      id,
      tool: toolName,
      model,
      mode: "direct_mcp",
      status: "failed",
      latency_ms: Math.round(performance.now() - startedAt),
      input: cleanArgs,
      output_text: "",
      swarm_task_id: null,
      error: "Neither MCP_BRIDGE_TOKEN nor AGENT_SWARM_TOKEN is configured for remote MCP execution.",
      created_at: new Date().toISOString(),
    };
    await recordMcpBridgeRun(record).catch(() => {});
    return record;
  }

  try {
    const taskPrompt = [
      `Invoke MCP tool \`${toolName}\` (via OpenRouter/DeepSeek MCP Bridge \`openrouter-deepseek-mcp\` or configured MCP tools) with these exact arguments:`,
      "```json",
      JSON.stringify(cleanArgs, null, 2),
      "```",
      "Return the complete tool result concisely.",
    ].join("\n");

    const swarmRes = await sendAgentSwarmTask({
      agentId: input.agentId || "9a068622-9906-4ece-b739-71643aae2469",
      task: taskPrompt,
      taskType: "mcp-bridge",
      priority: 75,
      tags: ["mcp-bridge", toolName],
    });

    const taskId =
      typeof swarmRes.id === "string"
        ? swarmRes.id
        : typeof (swarmRes.task as Record<string, unknown> | undefined)?.id === "string"
          ? String((swarmRes.task as Record<string, unknown>).id)
          : null;

    const outputText = scrubString(
      typeof swarmRes.message === "string"
        ? swarmRes.message
        : `Dispatched ${toolName} to Agent Swarm Reviewer${taskId ? ` (Task ${taskId})` : ""}.`,
    ).value;

    const record: McpBridgeRunRecord = {
      id,
      tool: toolName,
      model,
      mode: "swarm_delegated",
      status: "dispatched",
      latency_ms: Math.round(performance.now() - startedAt),
      input: cleanArgs,
      output_text: outputText,
      swarm_task_id: taskId,
      error: null,
      created_at: new Date().toISOString(),
    };
    await recordMcpBridgeRun(record).catch(() => {});
    metric("swarm.mcp_bridge.call", 1, { tool: toolName, mode: "swarm_delegated", outcome: "dispatched" });
    return record;
  } catch (err) {
    const record: McpBridgeRunRecord = {
      id,
      tool: toolName,
      model,
      mode: "swarm_delegated",
      status: "failed",
      latency_ms: Math.round(performance.now() - startedAt),
      input: cleanArgs,
      output_text: "",
      swarm_task_id: null,
      error: scrubString(err instanceof Error ? err.message : String(err)).value,
      created_at: new Date().toISOString(),
    };
    await recordMcpBridgeRun(record).catch(() => {});
    metric("swarm.mcp_bridge.call", 1, { tool: toolName, mode: "swarm_delegated", outcome: "failed" });
    return record;
  }
}

export async function getMcpBridgeOverview() {
  const [health, runs] = await Promise.all([
    probeMcpBridgeHealth(),
    listMcpBridgeRuns(25).catch(() => [] as McpBridgeRunRecord[]),
  ]);
  return {
    direct_url: getMcpBridgeUrl(),
    configured_token: Boolean(getMcpBridgeToken()),
    swarm_fallback_available: isAgentSwarmConfigured(),
    health,
    catalog: MCP_BRIDGE_TOOLS,
    runs,
  };
}

// --- Domain Intel (Whoxy + LeakIX + ViewDNS via Swarm MCP script-run) ---

export async function runDomainIntelQuery(input: {
  tool: string;
  action?: string;
  target?: string;
  extra?: Record<string, unknown>;
}): Promise<DomainIntelRunRecord> {
  const startedAt = performance.now();
  const validated = validateDomainIntelInput(input);
  const id = `intel_${crypto.randomBytes(6).toString("hex")}`;

  const scriptParams: Record<string, unknown> = {
    action: validated.action,
    ...(input.extra || {}),
  };

  if (validated.tool === "whoxy-lookup" && validated.action !== "balance") {
    scriptParams.domain = validated.target;
    scriptParams.target = validated.target;
    if (validated.action === "reverse") {
      scriptParams.reverseBy = (input.extra?.reverseBy as string) || "keyword";
      scriptParams.query = validated.target;
    }
  } else if (validated.tool === "leakix-lookup") {
    if (validated.action === "host") {
      scriptParams.ip = validated.target;
    } else if (validated.action === "search") {
      scriptParams.scope = (input.extra?.scope as string) || "service";
      scriptParams.query = validated.target;
    } else {
      scriptParams.domain = validated.target;
    }
    scriptParams.target = validated.target;
  } else if (validated.tool === "viewdns-lookup" && validated.action !== "balance") {
    scriptParams.target = validated.target;
    scriptParams.domain = validated.target;
    scriptParams.host = validated.target;
  }

  try {
    if (!isAgentSwarmConfigured()) {
      throw new Error("AGENT_SWARM_TOKEN is not configured to invoke Swarm intel scripts.");
    }

    const res = await callUserMcpTool("script-run", {
      name: validated.tool,
      args: scriptParams,
    });

    let parsedResult: unknown = res.structured ?? res.contentText ?? {};
    if (res.contentText) {
      try {
        parsedResult = JSON.parse(res.contentText);
      } catch {
        parsedResult = { text: scrubString(res.contentText).value };
      }
    }

    const cleanResult = scrubSecrets(parsedResult).value;
    const failed = Boolean(res.isError);
    const record: DomainIntelRunRecord = {
      id,
      tool: validated.tool,
      action: validated.action,
      target: validated.target,
      mode: "swarm_mcp",
      status: failed ? "failed" : "completed",
      duration_ms: Math.round(performance.now() - startedAt),
      result: cleanResult,
      error: failed ? scrubString(res.contentText || "Script returned error").value : null,
      created_at: new Date().toISOString(),
    };

    await recordDomainIntelRun(record).catch(() => {});
    metric("swarm.domain_intel.run", 1, {
      tool: validated.tool,
      outcome: record.status,
    });
    return record;
  } catch (err) {
    const record: DomainIntelRunRecord = {
      id,
      tool: validated.tool,
      action: validated.action,
      target: validated.target,
      mode: "swarm_mcp",
      status: "failed",
      duration_ms: Math.round(performance.now() - startedAt),
      result: {},
      error: scrubString(err instanceof Error ? err.message : String(err)).value,
      created_at: new Date().toISOString(),
    };
    await recordDomainIntelRun(record).catch(() => {});
    metric("swarm.domain_intel.run", 1, {
      tool: validated.tool,
      outcome: "failed",
    });
    return record;
  }
}

export async function getDomainIntelOverview() {
  const runs = await listDomainIntelRuns(30).catch(() => [] as DomainIntelRunRecord[]);
  return {
    swarm_configured: isAgentSwarmConfigured(),
    tools: DOMAIN_INTEL_TOOLS,
    runs,
  };
}

// --- NodeMesh C2 Edge ---

export async function ensureDefaultC2Nodes(): Promise<C2EdgeNodeRecord[]> {
  const existing = await listC2Nodes().catch(() => [] as C2EdgeNodeRecord[]);
  if (existing.length > 0) return existing;

  for (const node of DEFAULT_C2_NODES) {
    await upsertC2Node(node).catch(() => {});
  }
  return DEFAULT_C2_NODES;
}

export async function registerC2EdgeNode(input: {
  id?: string;
  label: string;
  edge_url: string;
  origin_url?: string;
  tunnel_id?: string | null;
}): Promise<C2EdgeNodeRecord> {
  const validEdge = isValidExternalHttpsUrl(input.edge_url);
  if (!validEdge.ok || !validEdge.normalized) {
    throw new Error(validEdge.error || "Invalid edge_url");
  }
  const validOrigin = input.origin_url
    ? isValidExternalHttpsUrl(input.origin_url)
    : validEdge;
  if (!validOrigin.ok || !validOrigin.normalized) {
    throw new Error(validOrigin.error || "Invalid origin_url");
  }

  const node: C2EdgeNodeRecord = {
    id: sanitizeId(input.id || input.label, `c2_${crypto.randomBytes(4).toString("hex")}`),
    label: scrubString(input.label.trim()).value || "Custom C2 Node",
    edge_url: validEdge.normalized,
    origin_url: validOrigin.normalized,
    tunnel_id: input.tunnel_id?.trim() || null,
    status: "unknown",
    http_status: null,
    edge_header: null,
    latency_ms: null,
    last_error: null,
    last_checked_at: null,
  };

  await upsertC2Node(node);
  return node;
}

export async function probeSingleC2Node(node: C2EdgeNodeRecord): Promise<C2ProbeRecord> {
  const startedAt = performance.now();
  const checkedAt = new Date().toISOString();
  let httpStatus: number | null = null;
  let cfRay: string | null = null;
  let edgeHeader: string | null = null;
  let bodySnippet = "";
  let errorMessage: string | null = null;

  try {
    const resp = await fetch(node.edge_url, {
      method: "GET",
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
      redirect: "manual",
    });
    httpStatus = resp.status;
    cfRay = resp.headers.get("cf-ray");
    edgeHeader = resp.headers.get("x-edge") || resp.headers.get("server");
    bodySnippet = (await resp.text().catch(() => "")).slice(0, 600);
  } catch (err) {
    errorMessage = err instanceof Error ? err.message : String(err);
  }

  const latencyMs = Math.round(performance.now() - startedAt);
  const status = classifyC2ProbeResult({
    httpStatus,
    edgeHeader,
    cfRay,
    bodySnippet,
    errorMessage,
  });

  const cleanError = errorMessage
    ? scrubString(errorMessage).value
    : status === "tunnel_offline"
      ? `Cloudflare Tunnel unreachable (HTTP ${httpStatus || 530})`
      : status === "edge_only"
        ? `Edge responded (HTTP ${httpStatus}), origin route did not return 2xx`
        : null;

  const probe: C2ProbeRecord = {
    id: `c2p_${crypto.randomBytes(6).toString("hex")}`,
    node_id: node.id,
    url: node.edge_url,
    status,
    http_status: httpStatus,
    latency_ms: latencyMs,
    cf_ray: cfRay,
    edge_header: edgeHeader,
    error: cleanError,
    checked_at: checkedAt,
  };

  await Promise.all([
    recordC2Probe(probe).catch(() => {}),
    upsertC2Node({
      ...node,
      status,
      http_status: httpStatus,
      edge_header: edgeHeader,
      latency_ms: latencyMs,
      last_error: cleanError,
      last_checked_at: checkedAt,
    }).catch(() => {}),
  ]);

  metric("swarm.c2.probe", 1, { node_id: node.id, status });
  return probe;
}

export async function probeAllC2Nodes(targetNodeId?: string): Promise<{
  nodes: C2EdgeNodeRecord[];
  probes: C2ProbeRecord[];
  recent_probes: C2ProbeRecord[];
}> {
  const nodes = await ensureDefaultC2Nodes();
  const targets = targetNodeId ? nodes.filter((n) => n.id === targetNodeId) : nodes;
  if (targetNodeId && targets.length === 0) {
    throw new Error(`C2 node '${targetNodeId}' not found.`);
  }

  const probes = await Promise.all(targets.map((n) => probeSingleC2Node(n)));
  const [updatedNodes, recentProbes] = await Promise.all([
    ensureDefaultC2Nodes(),
    listC2Probes(30).catch(() => probes),
  ]);

  const offlineNode = probes.find((p) => p.status === "tunnel_offline" || p.status === "error");
  if (offlineNode) {
    await publishToSwarmQueue({
      topic: "swarm-events",
      event_type: "c2_edge.degraded",
      swarm_id: "default",
      idempotency_key: `c2-${offlineNode.node_id}-${offlineNode.checked_at.slice(0, 16)}`,
      payload: {
        node_id: offlineNode.node_id,
        url: offlineNode.url,
        status: offlineNode.status,
        http_status: offlineNode.http_status,
      },
    }).catch(() => {});
  }

  return {
    nodes: updatedNodes,
    probes,
    recent_probes: recentProbes,
  };
}

export async function getC2EdgeOverview() {
  const [nodes, probes] = await Promise.all([
    ensureDefaultC2Nodes(),
    listC2Probes(30).catch(() => [] as C2ProbeRecord[]),
  ]);
  return {
    nodes,
    recent_probes: probes,
    summary: {
      total: nodes.length,
      online: nodes.filter((n) => n.status === "online").length,
      edge_only: nodes.filter((n) => n.status === "edge_only").length,
      tunnel_offline: nodes.filter((n) => n.status === "tunnel_offline" || n.status === "error").length,
    },
  };
}

// --- Connected Projects, GitHub Actions & SignalWatch Bridge ---

function getDefaultProjectConnections(): ProjectConnectionRecord[] {
  const now = new Date().toISOString();
  const signalwatchUrl = (process.env.SIGNALWATCH_URL || "").trim();
  return [
    {
      id: "conn_swarm_hub",
      kind: "vercel_project",
      name: "Swarm Cloud Hub",
      repo: "Dylrobar/swarm-hub",
      url: "https://swarm-v2-cloud-hub.vercel.app",
      status: "online",
      config: { project_id: "prj_ll487jjn4UAIFUlbXFo2ftHLL1KM", region: "iad1" },
      last_sync_at: now,
      updated_at: now,
    },
    {
      id: "conn_swarm_runtime",
      kind: "cloudflare_worker",
      name: "Agent Swarm Runtime",
      repo: "Dylrobar/swarm-hub",
      url: (process.env.AGENT_SWARM_URL || "https://swarm.nodemesh.uk").trim(),
      status: isAgentSwarmConfigured() ? "online" : "unconfigured",
      config: { version: "2.25.4" },
      last_sync_at: now,
      updated_at: now,
    },
    {
      id: "conn_mcp_bridge",
      kind: "mcp_server",
      name: "OpenRouter + DeepSeek MCP",
      repo: "Dylrobar/swarm",
      url: getMcpBridgeUrl(),
      status: "online",
      config: { tools: MCP_BRIDGE_TOOLS.map((t) => t.name) },
      last_sync_at: now,
      updated_at: now,
    },
    {
      id: "conn_flagship_edge",
      kind: "cloudflare_worker",
      name: "Flagship Edge Worker",
      repo: "Dylrobar/swarm-hub",
      url: (process.env.SWARM_V2_FLAGSHIP_WORKER_URL || "https://swarm-v2-flagship-edge.demonrobar.workers.dev").trim(),
      status: "online",
      config: { app_id: "5d651616-659f-4c24-8402-d98f9e0d0a34" },
      last_sync_at: now,
      updated_at: now,
    },
    {
      id: "conn_c2_edge",
      kind: "c2_edge",
      name: "NodeMesh C2 Edge (nm-edge)",
      repo: null,
      url: "https://c2.nodemesh.uk/edge/",
      status: "degraded",
      config: { tunnel_id: "e4e121e8-eee9-4321-adf0-bfe54501334f" },
      last_sync_at: now,
      updated_at: now,
    },
    {
      id: "conn_signalwatch",
      kind: "signalwatch",
      name: "External SignalWatch Bridge",
      repo: "Dylrobar/signalwatch",
      url: signalwatchUrl || "https://signalwatch.nodemesh.uk",
      status: signalwatchUrl ? "configured" : "optional",
      config: { configured_via_env: Boolean(signalwatchUrl) },
      last_sync_at: signalwatchUrl ? now : null,
      updated_at: now,
    },
  ];
}

export async function ensureProjectConnections(): Promise<ProjectConnectionRecord[]> {
  const existing = await listProjectConnections().catch(() => [] as ProjectConnectionRecord[]);
  if (existing.length > 0) return existing;

  const defaults = getDefaultProjectConnections();
  for (const conn of defaults) {
    await upsertProjectConnection(conn).catch(() => {});
  }
  return defaults;
}

export async function fetchGithubRepoSummary(fullName: string): Promise<{
  repo: string;
  reachable: boolean;
  visibility?: string;
  default_branch?: string;
  pushed_at?: string;
  latest_runs: Array<{
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    url: string;
    created_at: string;
  }>;
  error?: string;
}> {
  const cleanRepo = fullName.trim();
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "Swarm-v2-Vercel-Hub/0.9",
  };
  const ghToken = (process.env.GITHUB_TOKEN || "").trim();
  if (ghToken) {
    headers.Authorization = `Bearer ${ghToken}`;
  }

  try {
    const repoResp = await fetch(`https://api.github.com/repos/${cleanRepo}`, {
      headers,
      signal: AbortSignal.timeout(7_000),
      cache: "no-store",
    });
    if (!repoResp.ok) {
      return {
        repo: cleanRepo,
        reachable: false,
        latest_runs: [],
        error: `GitHub HTTP ${repoResp.status}`,
      };
    }
    const repoData = (await repoResp.json()) as Record<string, unknown>;
    const runsResp = await fetch(
      `https://api.github.com/repos/${cleanRepo}/actions/runs?per_page=5`,
      {
        headers,
        signal: AbortSignal.timeout(7_000),
        cache: "no-store",
      },
    ).catch(() => null);

    let latestRuns: Array<{
      id: number;
      name: string;
      status: string;
      conclusion: string | null;
      url: string;
      created_at: string;
    }> = [];

    if (runsResp && runsResp.ok) {
      const runsJson = (await runsResp.json().catch(() => ({}))) as {
        workflow_runs?: Array<Record<string, unknown>>;
      };
      latestRuns = (runsJson.workflow_runs || []).slice(0, 5).map((r) => ({
        id: Number(r.id || 0),
        name: String(r.name || "workflow"),
        status: String(r.status || "unknown"),
        conclusion: r.conclusion ? String(r.conclusion) : null,
        url: String(r.html_url || ""),
        created_at: String(r.created_at || ""),
      }));
    }

    return {
      repo: cleanRepo,
      reachable: true,
      visibility: String(repoData.visibility || (repoData.private ? "private" : "public")),
      default_branch: String(repoData.default_branch || "main"),
      pushed_at: repoData.pushed_at ? String(repoData.pushed_at) : undefined,
      latest_runs: latestRuns,
    };
  } catch (err) {
    return {
      repo: cleanRepo,
      reachable: false,
      latest_runs: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function getUnifiedProjectsOverview() {
  const [connections, swarmOverview] = await Promise.all([
    ensureProjectConnections(),
    isAgentSwarmConfigured() ? listAgentSwarmOverview().catch(() => null) : Promise.resolve(null),
  ]);

  const repoNames = Array.from(
    new Set(
      connections
        .map((c) => c.repo)
        .filter((r): r is string => Boolean(r && r.includes("/"))),
    ),
  );

  const githubRepos = await Promise.all(repoNames.map((r) => fetchGithubRepoSummary(r)));

  return {
    connections,
    github_repos: githubRepos,
    swarm_repos: swarmOverview?.repos || [],
    swarm_workflows: swarmOverview?.workflows || [],
    github_token_configured: Boolean((process.env.GITHUB_TOKEN || "").trim()),
  };
}

export async function syncRepoToSwarmAndHub(input: {
  name: string;
  repo: string;
  url?: string;
  kind?: ProjectConnectionRecord["kind"];
  defaultBranch?: string;
  autoClone?: boolean;
}) {
  const name = sanitizeId(input.name, "repo");
  const fullRepo = input.repo.trim();
  const repoUrl = input.url?.trim() || `https://github.com/${fullRepo}.git`;
  const now = new Date().toISOString();

  let swarmResult: Record<string, unknown> | null = null;
  if (isAgentSwarmConfigured()) {
    swarmResult = await registerAgentSwarmRepo({
      name,
      url: repoUrl,
      defaultBranch: input.defaultBranch || "main",
      autoClone: input.autoClone ?? true,
    });
  }

  const conn: ProjectConnectionRecord = {
    id: `conn_${name}`,
    kind: input.kind || "github_repo",
    name: input.name.trim(),
    repo: fullRepo,
    url: repoUrl.replace(/\.git$/, ""),
    status: "online",
    config: { registered_in_swarm: Boolean(swarmResult) },
    last_sync_at: now,
    updated_at: now,
  };

  await upsertProjectConnection(conn);
  return { connection: conn, swarm_result: swarmResult };
}

export async function triggerCrossProjectChain(input: {
  swarm_id?: string;
  target_domain?: string;
  workflow_id?: string;
}) {
  const swarmId = sanitizeId(input.swarm_id || "default", "default");
  const domain = (input.target_domain || "nodemesh.uk").trim();

  const dagRes = await dispatchDag({
    swarm_id: swarmId,
    title: `Unified Pipeline (${domain})`,
    nodes: [
      {
        id: "c2_edge_probe",
        backend: "vercel",
        depends_on: [],
        task: `Probe NodeMesh C2 Edge & tunnel availability before dispatch`,
      },
      {
        id: "domain_intel_scan",
        backend: "remote",
        depends_on: ["c2_edge_probe"],
        task: `Execute Whoxy + LeakIX + ViewDNS lookup for ${domain}`,
      },
      {
        id: "mcp_synthesis",
        backend: "remote",
        depends_on: ["domain_intel_scan"],
        task: `Analyze findings with OpenRouter/DeepSeek MCP bridge`,
      },
      {
        id: "sandbox_verify",
        backend: "vercel",
        depends_on: ["mcp_synthesis"],
        task: `Archive verified output artifact & check Flagship thresholds`,
      },
    ],
  });

  let workflowRes: Record<string, unknown> | null = null;
  if (input.workflow_id && isAgentSwarmConfigured()) {
    workflowRes = await triggerAgentSwarmWorkflow(input.workflow_id).catch((e) => ({
      error: e instanceof Error ? e.message : String(e),
    }));
  }

  return {
    dag_id: dagRes.dag_id,
    workflow_run_id: dagRes.workflow_run_id,
    swarm_workflow: workflowRes,
    dag: dagRes.dag,
  };
}

// --- SignalWatch Optional External Bridge ---

export async function configureAndProbeSignalWatch(input: {
  url: string;
  health_path?: string;
  trigger_alert?: boolean;
}) {
  const valid = isValidExternalHttpsUrl(input.url);
  if (!valid.ok || !valid.normalized) {
    throw new Error(valid.error || "Invalid SignalWatch URL");
  }
  const baseUrl = valid.normalized.replace(/\/+$/, "");
  const healthPath = (input.health_path || "/api/health").startsWith("/")
    ? input.health_path || "/api/health"
    : `/${input.health_path}`;

  const startedAt = performance.now();
  let reachable = false;
  let httpStatus: number | null = null;
  let error: string | null = null;
  let payload: unknown = null;

  try {
    const resp = await fetch(`${baseUrl}${healthPath}`, {
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    httpStatus = resp.status;
    reachable = resp.ok;
    const text = await resp.text().catch(() => "");
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text.slice(0, 500);
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  const now = new Date().toISOString();
  const conn: ProjectConnectionRecord = {
    id: "conn_signalwatch",
    kind: "signalwatch",
    name: "External SignalWatch Bridge",
    repo: "Dylrobar/signalwatch",
    url: baseUrl,
    status: reachable ? "online" : "degraded",
    config: {
      health_path: healthPath,
      http_status: httpStatus,
      latency_ms: Math.round(performance.now() - startedAt),
      last_error: error,
    },
    last_sync_at: now,
    updated_at: now,
  };

  await upsertProjectConnection(conn).catch(() => {});

  if (input.trigger_alert || !reachable) {
    await publishToSwarmQueue({
      topic: "swarm-events",
      event_type: "signalwatch.probe",
      swarm_id: "default",
      payload: {
        url: baseUrl,
        reachable,
        http_status: httpStatus,
        error,
      },
    }).catch(() => {});
  }

  return {
    connection: conn,
    probe: {
      url: `${baseUrl}${healthPath}`,
      reachable,
      http_status: httpStatus,
      latency_ms: Math.round(performance.now() - startedAt),
      payload: scrubSecrets(payload).value,
      error,
    },
  };
}
