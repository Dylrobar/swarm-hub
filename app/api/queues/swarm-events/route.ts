import { getVercelQueueClient } from "@/lib/queue";
import { processSwarmEventMessage, type QueueEnvelope } from "@/lib/queue-handlers";

export const dynamic = "force-dynamic";

const queue = getVercelQueueClient();

const callbackHandler = queue.handleCallback<QueueEnvelope>(
  async (message, metadata) => {
    await processSwarmEventMessage(message, {
      messageId: metadata.messageId,
      deliveryCount: metadata.deliveryCount,
      topicName: metadata.topicName,
      createdAt: metadata.createdAt,
    });
  },
  {
    visibilityTimeoutSeconds: 180,
    retry: (_err, metadata) => {
      if (metadata.deliveryCount >= 5) return { acknowledge: true };
      return { afterSeconds: Math.min(300, 2 ** metadata.deliveryCount * 5) };
    },
  },
);

export async function POST(request: Request): Promise<Response> {
  return callbackHandler(request);
}
