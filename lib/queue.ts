import crypto from "node:crypto";
import { QueueClient } from "@vercel/queue";
import { metric } from "@vercel/functions";
import {
  hasProcessedQueueMessage,
  isPostgresConfigured,
  listQueueEventsFromPostgres,
  recordQueueEventInPostgres,
} from "./db";
import { sanitizeId, scrubSecrets } from "./security";
import { loadHubState, mutateHubState } from "./storage";
import type { QueueEventRecord } from "./types";

const MAX_QUEUE_EVENTS_IN_STATE = 250;
const MAX_PROCESSED_IDS_IN_STATE = 500;

let cachedQueueClient: QueueClient | null = null;

export function getVercelQueueClient(): QueueClient {
  if (!cachedQueueClient) {
    cachedQueueClient = new QueueClient({
      region: (process.env.VERCEL_REGION || "iad1").trim(),
    });
  }
  return cachedQueueClient;
}

export function isVercelQueueConfigured(): boolean {
  if (process.env.SWARM_V2_DISABLE_QUEUE === "1") return false;
  return Boolean(
    (process.env.VERCEL_OIDC_TOKEN || "").trim() ||
      (process.env.VERCEL_TOKEN || "").trim() ||
      process.env.VERCEL === "1" ||
      (process.env.VERCEL_QUEUE_BASE_URL || "").trim(),
  );
}

export function getQueueStatus() {
  return {
    configured: isVercelQueueConfigured(),
    region: (process.env.VERCEL_REGION || "iad1").trim(),
    topics: ["swarm-events", "swarm-tasks"],
  };
}

export interface PublishQueueInput {
  topic?: string;
  event_type: string;
  swarm_id?: string;
  payload?: Record<string, unknown>;
  idempotency_key?: string;
  delay_seconds?: number;
}

function normalizeTopic(raw?: string): string {
  const cleaned = String(raw || "swarm-events")
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-");
  return cleaned || "swarm-events";
}

export async function publishToSwarmQueue(input: PublishQueueInput): Promise<{
  message_id: string;
  topic: string;
  delivery_mode: "vercel_queue" | "durable_store";
  record: QueueEventRecord;
}> {
  const topic = normalizeTopic(input.topic);
  const swarmId = sanitizeId(input.swarm_id || "default", "default");
  const eventType = String(input.event_type || "swarm.event").trim() || "swarm.event";
  const cleanPayload = scrubSecrets(input.payload || {}).value;
  const now = new Date().toISOString();

  let messageId = `qmsg_${crypto.randomBytes(8).toString("hex")}`;
  let deliveryMode: "vercel_queue" | "durable_store" = "durable_store";

  const envelope = {
    event_type: eventType,
    swarm_id: swarmId,
    payload: cleanPayload,
    published_at: now,
  };

  if (isVercelQueueConfigured()) {
    try {
      const client = getVercelQueueClient();
      const sendRes = await client.send(topic, envelope, {
        idempotencyKey: input.idempotency_key || undefined,
        delaySeconds:
          typeof input.delay_seconds === "number" && input.delay_seconds > 0
            ? Math.min(86400, Math.round(input.delay_seconds))
            : undefined,
        headers: {
          "x-swarm-id": swarmId,
          "x-event-type": eventType,
        },
      });
      if (sendRes.messageId) {
        messageId = sendRes.messageId;
      }
      deliveryMode = "vercel_queue";
    } catch (err) {
      console.warn("[queue] @vercel/queue send fallback to durable_store:", err);
      deliveryMode = "durable_store";
    }
  }

  const record: QueueEventRecord = {
    message_id: messageId,
    topic,
    event_type: eventType,
    swarm_id: swarmId,
    idempotency_key: input.idempotency_key ?? null,
    status: "queued",
    delivery_count: 1,
    payload: cleanPayload,
    created_at: now,
    processed_at: null,
  };

  await recordQueueEventInPostgres(record).catch((err) => {
    console.warn("[queue] recordQueueEventInPostgres failed:", err);
  });

  await mutateHubState((state) => {
    state.queue_events.push(record);
    if (state.queue_events.length > MAX_QUEUE_EVENTS_IN_STATE) {
      state.queue_events = state.queue_events.slice(-MAX_QUEUE_EVENTS_IN_STATE);
    }
  });

  metric("swarm.queue.published", 1, {
    topic,
    delivery_mode: deliveryMode,
  });

  return {
    message_id: messageId,
    topic,
    delivery_mode: deliveryMode,
    record,
  };
}

export async function listRecentQueueEvents(options: {
  topic?: string;
  limit?: number;
} = {}): Promise<{
  delivery_mode: "vercel_queue" | "durable_store";
  events: QueueEventRecord[];
  total: number;
}> {
  const limit = Math.min(200, Math.max(1, options.limit || 40));
  const topic = options.topic?.trim() || undefined;

  if (isPostgresConfigured()) {
    try {
      const pgEvents = await listQueueEventsFromPostgres(topic, limit);
      if (pgEvents.length > 0) {
        return {
          delivery_mode: isVercelQueueConfigured() ? "vercel_queue" : "durable_store",
          events: pgEvents,
          total: pgEvents.length,
        };
      }
    } catch (err) {
      console.warn("[queue] Postgres read fallback:", err);
    }
  }

  const state = await loadHubState();
  const filtered = state.queue_events
    .filter((e) => (!topic ? true : e.topic === topic))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  return {
    delivery_mode: isVercelQueueConfigured() ? "vercel_queue" : "durable_store",
    events: filtered.slice(0, limit),
    total: filtered.length,
  };
}

export async function isQueueMessageAlreadyProcessed(messageId: string): Promise<boolean> {
  if (!messageId) return false;
  if (isPostgresConfigured()) {
    try {
      if (await hasProcessedQueueMessage(messageId)) return true;
    } catch {
      // fall through to hub state check
    }
  }
  const state = await loadHubState();
  return state.processed_queue_ids.includes(messageId);
}

export async function markQueueMessageProcessed(event: QueueEventRecord): Promise<void> {
  const finalized: QueueEventRecord = {
    ...event,
    status: "processed",
    processed_at: event.processed_at || new Date().toISOString(),
  };

  await recordQueueEventInPostgres(finalized).catch((err) => {
    console.warn("[queue] Postgres finalize fallback:", err);
  });

  await mutateHubState((state) => {
    if (!state.processed_queue_ids.includes(finalized.message_id)) {
      state.processed_queue_ids.push(finalized.message_id);
      if (state.processed_queue_ids.length > MAX_PROCESSED_IDS_IN_STATE) {
        state.processed_queue_ids = state.processed_queue_ids.slice(-MAX_PROCESSED_IDS_IN_STATE);
      }
    }
    const idx = state.queue_events.findIndex((q) => q.message_id === finalized.message_id);
    if (idx >= 0) {
      state.queue_events[idx] = finalized;
    } else {
      state.queue_events.push(finalized);
      if (state.queue_events.length > MAX_QUEUE_EVENTS_IN_STATE) {
        state.queue_events = state.queue_events.slice(-MAX_QUEUE_EVENTS_IN_STATE);
      }
    }
  });
}
