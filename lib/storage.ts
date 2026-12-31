import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { del, get, list, put } from "@vercel/blob";
import {
  deleteArtifactFromPostgres,
  isPostgresConfigured,
  loadHubStateFromPostgres,
  saveHubStateToPostgres,
  upsertArtifactInPostgres,
} from "./db";
import { sanitizeId, scrubSecrets, scrubString, sha256Hex } from "./security";
import type {
  GatewayRoutingPolicy,
  HubStateDocument,
  RemoteAction,
  StorageMode,
  StoredArtifactMeta,
  StoredSwarmRecord,
  SwarmSnapshot,
} from "./types";

export const HUB_VERSION = "0.9.0";
const MAX_IDEMPOTENCY_KEYS = 200;
const MAX_ACTIONS = 500;
const MAX_MESSAGES_PER_SWARM = 300;

function getBlobToken(): string {
  return (process.env.BLOB_READ_WRITE_TOKEN || "").trim();
}

export function isBlobConfigured(): boolean {
  return Boolean(getBlobToken());
}

export function getStorageMode(): StorageMode {
  if (isPostgresConfigured()) return "neon_postgres";
  if (isBlobConfigured()) return "vercel_blob";
  return "ephemeral_fallback";
}

function getBlobAccess(): "public" | "private" {
  return process.env.SWARM_V2_BLOB_ACCESS === "private" ? "private" : "public";
}

function getBlobPrefix(): string {
  const raw = (process.env.SWARM_V2_BLOB_PREFIX || "swarm-v2-hub").trim();
  return raw.replace(/^\/+|\/+$/g, "") || "swarm-v2-hub";
}

function getFallbackFile(): string {
  return (
    process.env.SWARM_V2_STATE_FILE ||
    path.join(os.tmpdir(), "swarm-v2-hub-state.json")
  );
}

export function createEmptyHubState(): HubStateDocument {
  return {
    version: HUB_VERSION,
    updated_at: new Date().toISOString(),
    swarms: {},
    actions: [],
    artifacts: {},
    dags: {},
    dag_idempotency_index: {},
    sandboxes: [],
    gateway_policy: {
      default_chain: [
        "google/gemini-2.5-pro",
        "anthropic/claude-sonnet-4.6",
        "openai/gpt-5",
        "google/gemini-2.5-flash",
      ],
      provider_order: ["google", "anthropic", "openai", "deepseek"],
      auto_failover: true,
      max_cost_usd: 50,
    },
    gateway_events: [],
    telemetry_samples: [],
    queue_events: [],
    processed_queue_ids: [],
  };
}

function normalizeState(raw: Partial<HubStateDocument> | null | undefined): HubStateDocument {
  const base = createEmptyHubState();
  if (!raw || typeof raw !== "object") return base;
  return {
    ...base,
    ...raw,
    version: HUB_VERSION,
    swarms: raw.swarms && typeof raw.swarms === "object" ? raw.swarms : {},
    actions: Array.isArray(raw.actions) ? raw.actions : [],
    artifacts: raw.artifacts && typeof raw.artifacts === "object" ? raw.artifacts : {},
    dags: raw.dags && typeof raw.dags === "object" ? raw.dags : {},
    dag_idempotency_index:
      raw.dag_idempotency_index && typeof raw.dag_idempotency_index === "object"
        ? raw.dag_idempotency_index
        : {},
    sandboxes: Array.isArray(raw.sandboxes) ? raw.sandboxes : [],
    gateway_policy:
      raw.gateway_policy && typeof raw.gateway_policy === "object"
        ? (raw.gateway_policy as GatewayRoutingPolicy)
        : base.gateway_policy,
    gateway_events: Array.isArray(raw.gateway_events) ? raw.gateway_events : [],
    telemetry_samples: Array.isArray(raw.telemetry_samples) ? raw.telemetry_samples : [],
    queue_events: Array.isArray(raw.queue_events) ? raw.queue_events : [],
    processed_queue_ids: Array.isArray(raw.processed_queue_ids) ? raw.processed_queue_ids : [],
  };
}

async function loadStateFromBlob(): Promise<HubStateDocument | null> {
  if (!isBlobConfigured()) return null;
  const pathname = `${getBlobPrefix()}/state.json`;
  try {
    const { blobs } = await list({ prefix: pathname, limit: 5, token: getBlobToken() });
    const match = blobs.find((b) => b.pathname === pathname) || blobs[0];
    if (!match) return null;
    const blobRes = await get(match.url, { access: getBlobAccess(), token: getBlobToken() });
    if (!blobRes) return null;
    const text = await new Response(blobRes.stream).text();
    return normalizeState(JSON.parse(text) as Partial<HubStateDocument>);
  } catch {
    return null;
  }
}

async function saveStateToBlob(state: HubStateDocument): Promise<void> {
  if (!isBlobConfigured()) return;
  const pathname = `${getBlobPrefix()}/state.json`;
  await put(pathname, JSON.stringify(state), {
    access: getBlobAccess(),
    contentType: "application/json",
    addRandomSuffix: false,
    allowOverwrite: true,
    token: getBlobToken(),
  });
}

async function loadStateFromFile(): Promise<HubStateDocument> {
  try {
    const raw = await fs.readFile(getFallbackFile(), "utf8");
    return normalizeState(JSON.parse(raw) as Partial<HubStateDocument>);
  } catch {
    return createEmptyHubState();
  }
}

async function saveStateToFile(state: HubStateDocument): Promise<void> {
  const filePath = getFallbackFile();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(state, null, 2), "utf8");
}

export async function loadHubState(): Promise<HubStateDocument> {
  if (isPostgresConfigured()) {
    try {
      const pg = await loadHubStateFromPostgres();
      if (pg) return normalizeState(pg);
    } catch (err) {
      console.warn("[storage] Postgres load fallback:", err);
    }
  }
  if (isBlobConfigured()) {
    const blobState = await loadStateFromBlob();
    if (blobState) return blobState;
  }
  return loadStateFromFile();
}

export async function saveHubState(state: HubStateDocument): Promise<void> {
  state.version = HUB_VERSION;
  state.updated_at = new Date().toISOString();
  if (isPostgresConfigured()) {
    await saveHubStateToPostgres(state);
    return;
  }
  if (isBlobConfigured()) {
    await saveStateToBlob(state);
    return;
  }
  await saveStateToFile(state);
}

let stateMutationQueue: Promise<unknown> = Promise.resolve();

export async function mutateHubState<T>(
  mutator: (state: HubStateDocument) => Promise<T> | T,
): Promise<T> {
  const next = stateMutationQueue.then(async () => {
    const state = await loadHubState();
    const res = await mutator(state);
    await saveHubState(state);
    return res;
  });
  stateMutationQueue = next.catch(() => undefined);
  return next;
}

export interface SyncSwarmInput {
  swarm_id?: string;
  version?: string;
  idempotency_key?: string;
  snapshot?: SwarmSnapshot;
  recent_messages?: SwarmSnapshot["recent_messages"];
  dags?: unknown[];
}

export async function syncSwarmSnapshot(input: SyncSwarmInput): Promise<{
  swarm_id: string;
  synced_at: string;
  deduplicated: boolean;
  stored_messages: number;
  stored_dags: number;
}> {
  const swarmId = sanitizeId(input.swarm_id || "default", "default");
  const now = new Date().toISOString();

  return mutateHubState((state) => {
    const existing = state.swarms[swarmId];
    if (
      input.idempotency_key &&
      existing &&
      existing.seen_idempotency_keys.includes(input.idempotency_key)
    ) {
      return {
        swarm_id: swarmId,
        synced_at: existing.synced_at,
        deduplicated: true,
        stored_messages: existing.stored_messages,
        stored_dags: existing.stored_dags,
      };
    }

    const rawSnapshot: SwarmSnapshot = {
      ...(existing?.snapshot || {}),
      ...(input.snapshot || {}),
    };
    if (Array.isArray(input.recent_messages)) {
      rawSnapshot.recent_messages = input.recent_messages;
    }
    if (Array.isArray(input.dags)) {
      rawSnapshot.dags = input.dags;
    }
    if (Array.isArray(rawSnapshot.recent_messages)) {
      rawSnapshot.recent_messages = rawSnapshot.recent_messages.slice(-MAX_MESSAGES_PER_SWARM);
    }

    const scrubbed = scrubSecrets(rawSnapshot).value;
    const seen = [...(existing?.seen_idempotency_keys || [])];
    if (input.idempotency_key) {
      seen.push(input.idempotency_key);
    }

    const storedMessages = Array.isArray(scrubbed.recent_messages)
      ? scrubbed.recent_messages.length
      : 0;
    const storedDags = Array.isArray(scrubbed.dags) ? scrubbed.dags.length : 0;

    const record: StoredSwarmRecord = {
      swarm_id: swarmId,
      version: input.version || existing?.version || HUB_VERSION,
      snapshot: scrubbed,
      synced_at: now,
      last_idempotency_key: input.idempotency_key || existing?.last_idempotency_key || null,
      seen_idempotency_keys: seen.slice(-MAX_IDEMPOTENCY_KEYS),
      stored_messages: storedMessages,
      stored_dags: storedDags,
    };

    state.swarms[swarmId] = record;

    return {
      swarm_id: swarmId,
      synced_at: now,
      deduplicated: false,
      stored_messages: storedMessages,
      stored_dags: storedDags,
    };
  });
}

export async function getSwarmSnapshot(swarmId = "default"): Promise<{
  swarm_id: string;
  snapshot: SwarmSnapshot | null;
  synced_at: string | null;
  available_swarms: string[];
}> {
  const state = await loadHubState();
  const available = Object.keys(state.swarms).sort();
  const cleanId = sanitizeId(swarmId, "default");
  const record = state.swarms[cleanId] || null;
  return {
    swarm_id: cleanId,
    snapshot: record ? record.snapshot : null,
    synced_at: record ? record.synced_at : null,
    available_swarms: available,
  };
}

export async function listRemoteActions(options: {
  swarmId?: string;
  status?: "pending" | "acked" | "all";
  limit?: number;
}): Promise<{ swarm_id: string; actions: RemoteAction[]; total: number }> {
  const state = await loadHubState();
  const swarmId = options.swarmId || "*";
  const status = options.status || "pending";
  const limit = Math.min(200, Math.max(1, options.limit || 50));

  const filtered = state.actions.filter((a) => {
    if (swarmId !== "*" && a.swarm_id !== sanitizeId(swarmId)) return false;
    if (status !== "all" && a.status !== status) return false;
    return true;
  });
  return {
    swarm_id: swarmId,
    actions: filtered.slice(-limit),
    total: filtered.length,
  };
}

export async function createRemoteAction(input: {
  swarm_id?: string;
  type: string;
  target?: string | null;
  channel?: string;
  payload?: Record<string, unknown>;
  created_by?: string;
}): Promise<RemoteAction> {
  const swarmId = sanitizeId(input.swarm_id || "default", "default");
  const action: RemoteAction = {
    id: `act_${crypto.randomBytes(6).toString("hex")}`,
    swarm_id: swarmId,
    type: input.type || "steer",
    target: input.target ?? null,
    channel: input.channel || "main",
    payload: scrubSecrets(input.payload || {}).value,
    status: "pending",
    created_by: input.created_by || "vercel-hub-ui",
    created_at: new Date().toISOString(),
    acked_at: null,
  };

  await mutateHubState((state) => {
    state.actions.push(action);
    if (state.actions.length > MAX_ACTIONS) {
      state.actions = state.actions.slice(-MAX_ACTIONS);
    }
  });

  return action;
}

export async function ackRemoteActions(
  swarmId: string,
  actionIds: string[],
): Promise<{ acked: number; actions: RemoteAction[] }> {
  const idSet = new Set(actionIds);
  const now = new Date().toISOString();
  const updated: RemoteAction[] = [];

  await mutateHubState((state) => {
    for (const act of state.actions) {
      if (idSet.has(act.id) && (swarmId === "*" || act.swarm_id === sanitizeId(swarmId))) {
        act.status = "acked";
        act.acked_at = now;
        updated.push(act);
      }
    }
  });

  return { acked: updated.length, actions: updated };
}

export interface StoreArtifactInput {
  swarm_id?: string;
  uri?: string;
  mime_type?: string;
  content: string;
  metadata?: Record<string, unknown>;
}

export async function storeArtifact(input: StoreArtifactInput): Promise<{
  storage_mode: StorageMode;
  artifact: StoredArtifactMeta;
}> {
  const swarmId = sanitizeId(input.swarm_id || "default", "default");
  const scrubbed = scrubString(String(input.content || ""));
  const content = scrubbed.value;
  const sha256 = sha256Hex(content);
  const id = `art_${sha256.slice(0, 12)}_${crypto.randomBytes(3).toString("hex")}`;
  const uri = (input.uri || `artifact://${swarmId}/${id}.md`).trim();
  const mimeType = (input.mime_type || "text/markdown").trim();
  const byteLength = Buffer.byteLength(content, "utf8");
  const createdAt = new Date().toISOString();

  let blobUrl: string | null = null;
  let blobPathname: string | null = null;

  if (isBlobConfigured()) {
    const safeName = uri.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80);
    blobPathname = `${getBlobPrefix()}/artifacts/${swarmId}/${id}-${safeName}`;
    const putRes = await put(blobPathname, content, {
      access: getBlobAccess(),
      contentType: mimeType,
      addRandomSuffix: false,
      allowOverwrite: true,
      token: getBlobToken(),
    });
    blobUrl = putRes.url;
  }

  const meta: StoredArtifactMeta = {
    id,
    swarm_id: swarmId,
    uri,
    mime_type: mimeType,
    sha256,
    byte_length: byteLength,
    redacted: scrubbed.redacted,
    blob_url: blobUrl,
    blob_pathname: blobPathname,
    metadata: scrubSecrets(input.metadata || {}).value,
    created_at: createdAt,
  };

  await upsertArtifactInPostgres(meta, content);
  await mutateHubState((state) => {
    state.artifacts[id] = {
      ...meta,
      content: isPostgresConfigured() || blobUrl ? undefined : content,
    };
  });

  return { storage_mode: getStorageMode(), artifact: meta };
}

export async function listArtifacts(options: {
  swarmId?: string;
  prefix?: string;
  limit?: number;
}): Promise<{ storage_mode: StorageMode; artifacts: StoredArtifactMeta[]; total: number }> {
  const state = await loadHubState();
  const swarmId = options.swarmId || "*";
  const prefix = (options.prefix || "").trim().toLowerCase();
  const limit = Math.min(200, Math.max(1, options.limit || 50));

  const items = Object.values(state.artifacts)
    .map(({ content: _omit, ...meta }) => meta)
    .filter((a) => {
      if (swarmId !== "*" && a.swarm_id !== sanitizeId(swarmId)) return false;
      if (prefix && !a.uri.toLowerCase().startsWith(prefix)) return false;
      return true;
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  return {
    storage_mode: getStorageMode(),
    artifacts: items.slice(0, limit),
    total: items.length,
  };
}

export async function getArtifactById(id: string): Promise<{
  storage_mode: StorageMode;
  artifact: StoredArtifactMeta;
  content: string;
} | null> {
  const state = await loadHubState();
  const found = state.artifacts[id];
  if (!found) return null;

  let content = found.content ?? "";
  if (!content && found.blob_url && isBlobConfigured()) {
    try {
      const blobRes = await get(found.blob_url, {
        access: getBlobAccess(),
        token: getBlobToken(),
      });
      if (blobRes) {
        content = await new Response(blobRes.stream).text();
      }
    } catch {
      // Fallback to stored content if blob fetch fails
    }
  }

  const { content: _omit, ...meta } = found;
  return {
    storage_mode: getStorageMode(),
    artifact: meta,
    content,
  };
}

export async function deleteArtifactById(id: string): Promise<boolean> {
  const state = await loadHubState();
  const found = state.artifacts[id];
  if (!found) return false;

  if (found.blob_url && isBlobConfigured()) {
    await del(found.blob_url, { token: getBlobToken() }).catch(() => {});
  }
  await deleteArtifactFromPostgres(id);
  await mutateHubState((s) => {
    delete s.artifacts[id];
  });
  return true;
}

export async function getHubCounts(): Promise<{
  swarms: number;
  artifacts: number;
  dags: number;
  active_dags: number;
  pending_actions: number;
  sandboxes: number;
  gateway_events: number;
  telemetry_samples: number;
}> {
  const state = await loadHubState();
  const dags = Object.values(state.dags);
  return {
    swarms: Object.keys(state.swarms).length,
    artifacts: Object.keys(state.artifacts).length,
    dags: dags.length,
    active_dags: dags.filter((d) => d.status === "running" || d.status === "pending").length,
    pending_actions: state.actions.filter((a) => a.status === "pending").length,
    sandboxes: state.sandboxes.length,
    gateway_events: state.gateway_events.length,
    telemetry_samples: state.telemetry_samples.length,
  };
}
