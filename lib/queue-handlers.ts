import { metric } from "@vercel/functions";
import { isQueueMessageAlreadyProcessed, markQueueMessageProcessed } from "./queue";
import { createRemoteAction } from "./storage";
import { sanitizeId, scrubSecrets } from "./security";
import type { QueueEventRecord } from "./types";

export interface QueueEnvelope {
  event_type?: string;
  swarm_id?: string;
  payload?: Record<string, unknown>;
  published_at?: string;
}

export interface QueueCallbackMetadata {
  messageId: string;
  deliveryCount: number;
  topicName: string;
  createdAt?: Date;
}

export async function processSwarmEventMessage(
  message: QueueEnvelope,
  metadata: QueueCallbackMetadata,
): Promise<{ skipped: boolean; reason?: string }> {
  if (await isQueueMessageAlreadyProcessed(metadata.messageId)) {
    return { skipped: true, reason: "already_processed" };
  }

  const eventType = String(message?.event_type || "swarm.event");
  const swarmId = sanitizeId(String(message?.swarm_id || "default"), "default");
  const payload = scrubSecrets(message?.payload || {}).value;

  if (
    eventType === "signalwatch.alert" ||
    eventType === "c2_edge.offline" ||
    eventType === "swarm.escalation"
  ) {
    await createRemoteAction({
      swarm_id: swarmId,
      type: "steer",
      target: String(payload.target || "coordinator"),
      channel: "alerts",
      payload: {
        source: "vercel_queue",
        event_type: eventType,
        ...payload,
      },
      created_by: "queue-consumer",
    });
  }

  const record: QueueEventRecord = {
    message_id: metadata.messageId,
    topic: metadata.topicName || "swarm-events",
    event_type: eventType,
    swarm_id: swarmId,
    status: "processed",
    delivery_count: metadata.deliveryCount,
    payload,
    created_at: metadata.createdAt?.toISOString() || new Date().toISOString(),
    processed_at: new Date().toISOString(),
  };

  await markQueueMessageProcessed(record);
  metric("swarm.queue.consumed", 1, {
    topic: "swarm-events",
    event_type: eventType,
  });

  return { skipped: false };
}

export async function processSwarmTaskMessage(
  message: QueueEnvelope,
  metadata: QueueCallbackMetadata,
): Promise<{ skipped: boolean; reason?: string }> {
  if (await isQueueMessageAlreadyProcessed(metadata.messageId)) {
    return { skipped: true, reason: "already_processed" };
  }

  const eventType = String(message?.event_type || "task.queued");
  const swarmId = sanitizeId(String(message?.swarm_id || "default"), "default");
  const payload = scrubSecrets(message?.payload || {}).value;

  const record: QueueEventRecord = {
    message_id: metadata.messageId,
    topic: metadata.topicName || "swarm-tasks",
    event_type: eventType,
    swarm_id: swarmId,
    status: "processed",
    delivery_count: metadata.deliveryCount,
    payload,
    created_at: metadata.createdAt?.toISOString() || new Date().toISOString(),
    processed_at: new Date().toISOString(),
  };

  await markQueueMessageProcessed(record);
  metric("swarm.queue.consumed", 1, {
    topic: "swarm-tasks",
    event_type: eventType,
  });

  return { skipped: false };
}
