import MemoryClient from "mem0ai";
import { metric } from "@vercel/functions";
import { scrubSecrets, scrubString } from "./security";
import type { Mem0MemoryRecord } from "./types";

declare global {
  // eslint-disable-next-line no-var
  var __swarmV2Mem0Client: MemoryClient | undefined;
  // eslint-disable-next-line no-var
  var __swarmV2Mem0Key: string | undefined;
  // eslint-disable-next-line no-var
  var __swarmV2Mem0TestClient: Partial<MemoryClient> | undefined;
}

export function setMem0TestClientForTests(client: Partial<MemoryClient> | undefined): void {
  globalThis.__swarmV2Mem0TestClient = client;
}

export function isMem0Configured(): boolean {
  if (process.env.SWARM_V2_MEM0_OFFLINE === "1") return false;
  if (globalThis.__swarmV2Mem0TestClient) return true;
  return Boolean((process.env.MEM0_API_KEY || "").trim());
}

export function getMem0Status(): {
  configured: boolean;
  has_org_id: boolean;
  has_project_id: boolean;
  base_url: string;
} {
  return {
    configured: isMem0Configured(),
    has_org_id: Boolean((process.env.MEM0_ORG_ID || "").trim()),
    has_project_id: Boolean((process.env.MEM0_PROJECT_ID || "").trim()),
    base_url: (process.env.MEM0_BASE_URL || "https://api.mem0.ai").trim(),
  };
}

function getMem0Client(): MemoryClient {
  if (globalThis.__swarmV2Mem0TestClient) {
    return globalThis.__swarmV2Mem0TestClient as MemoryClient;
  }
  const apiKey = (process.env.MEM0_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("MEM0_API_KEY is not configured.");
  }
  if (!globalThis.__swarmV2Mem0Client || globalThis.__swarmV2Mem0Key !== apiKey) {
    globalThis.__swarmV2Mem0Client = new MemoryClient({
      apiKey,
      host: (process.env.MEM0_BASE_URL || "https://api.mem0.ai").trim(),
    });
    globalThis.__swarmV2Mem0Key = apiKey;
  }
  return globalThis.__swarmV2Mem0Client;
}

function mapMemoryRecord(raw: unknown): Mem0MemoryRecord {
  const m = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rawText = String(m.memory ?? m.data ?? m.text ?? "");
  return {
    id: String(m.id ?? ""),
    memory: scrubString(rawText).value,
    user_id: m.user_id ? String(m.user_id) : undefined,
    agent_id: m.agent_id ? String(m.agent_id) : undefined,
    run_id: m.run_id ? String(m.run_id) : undefined,
    app_id: m.app_id ? String(m.app_id) : undefined,
    score: typeof m.score === "number" ? m.score : undefined,
    categories: Array.isArray(m.categories) ? m.categories.map(String) : undefined,
    metadata:
      m.metadata && typeof m.metadata === "object"
        ? scrubSecrets(m.metadata as Record<string, unknown>).value
        : undefined,
    created_at: m.created_at ? String(m.created_at) : undefined,
    updated_at: m.updated_at ? String(m.updated_at) : undefined,
  };
}

export async function listSwarmMemories(options: {
  userId?: string;
  agentId?: string;
  runId?: string;
  appId?: string;
  limit?: number;
  page?: number;
}): Promise<Mem0MemoryRecord[]> {
  const client = getMem0Client();
  const filters: Record<string, unknown> = {};
  if (options.userId && options.userId !== "*") filters.user_id = options.userId;
  if (options.agentId) filters.agent_id = options.agentId;
  if (options.runId) filters.run_id = options.runId;
  if (options.appId) filters.app_id = options.appId;

  const startedAt = performance.now();
  const res = await client.getAll({
    filters: Object.keys(filters).length > 0 ? filters : undefined,
    page: options.page ?? 1,
    pageSize: Math.min(100, Math.max(1, options.limit ?? 25)),
  });
  metric("swarm.mem0.list_ms", performance.now() - startedAt, { outcome: "success" });

  const list = Array.isArray(res)
    ? res
    : Array.isArray((res as { results?: unknown[] })?.results)
      ? (res as { results: unknown[] }).results
      : [];
  return list.map(mapMemoryRecord).filter((m) => m.id || m.memory);
}

export async function searchSwarmMemories(options: {
  query: string;
  userId?: string;
  agentId?: string;
  runId?: string;
  appId?: string;
  limit?: number;
}): Promise<Mem0MemoryRecord[]> {
  const client = getMem0Client();
  const filters: Record<string, unknown> = {};
  if (options.userId && options.userId !== "*") filters.user_id = options.userId;
  if (options.agentId) filters.agent_id = options.agentId;
  if (options.runId) filters.run_id = options.runId;
  if (options.appId) filters.app_id = options.appId;

  const startedAt = performance.now();
  const res = await client.search(options.query, {
    filters: Object.keys(filters).length > 0 ? filters : undefined,
    topK: Math.min(100, Math.max(1, options.limit ?? 25)),
  });
  metric("swarm.mem0.search_ms", performance.now() - startedAt, { outcome: "success" });

  const list = Array.isArray(res)
    ? res
    : Array.isArray((res as { results?: unknown[] })?.results)
      ? (res as { results: unknown[] }).results
      : [];
  return list.map(mapMemoryRecord).filter((m) => m.id || m.memory);
}

export async function addSwarmMemory(input: {
  text: string;
  userId?: string;
  agentId?: string;
  runId?: string;
  appId?: string;
  metadata?: Record<string, unknown>;
}): Promise<{ memories: Mem0MemoryRecord[]; redacted: boolean }> {
  const client = getMem0Client();
  const scrubbedText = scrubString(input.text);
  const scrubbedMeta = scrubSecrets(input.metadata || {});
  const startedAt = performance.now();

  const res = await client.add([{ role: "user", content: scrubbedText.value }], {
    userId: input.userId || "default",
    agentId: input.agentId,
    runId: input.runId,
    appId: input.appId,
    metadata: scrubbedMeta.value,
  });

  metric("swarm.mem0.add_ms", performance.now() - startedAt, { outcome: "success" });
  const arr = Array.isArray(res) ? res : [];
  return {
    memories: arr.map(mapMemoryRecord),
    redacted: scrubbedText.redacted || scrubbedMeta.redacted,
  };
}

export async function deleteSwarmMemory(id: string): Promise<void> {
  const client = getMem0Client();
  await client.delete(id);
}
