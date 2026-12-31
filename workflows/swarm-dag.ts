import { createHook, getWritable } from "workflow";

export interface SwarmDagWorkflowInput {
  dagId: string;
  swarmId: string;
  title: string;
  topologicalOrder: string[];
}

export interface SwarmDagHookEvent {
  node_id?: string;
  succeeded?: boolean;
  dag_status?: string;
  done?: boolean;
  summary?: string;
}

async function emitDagProgressStep(
  dagId: string,
  eventType: string,
  detail: string,
): Promise<void> {
  "use step";
  try {
    const writer = getWritable<{ dagId: string; eventType: string; detail: string; at: string }>({
      namespace: "dag:progress",
    }).getWriter();
    try {
      await writer.write({
        dagId,
        eventType,
        detail,
        at: new Date().toISOString(),
      });
    } finally {
      writer.releaseLock();
    }
  } catch {
    // Stream writing is best-effort
  }
}

export async function swarmDagWorkflow(input: SwarmDagWorkflowInput) {
  "use workflow";

  await emitDagProgressStep(
    input.dagId,
    "dag.started",
    `Initialized ${input.title} (${input.topologicalOrder.length} nodes)`,
  );

  const hook = createHook<SwarmDagHookEvent>({
    token: `dag:${input.dagId}`,
  });

  let settlements = 0;
  let finalStatus = "completed";

  for await (const event of hook) {
    settlements += 1;
    await emitDagProgressStep(
      input.dagId,
      "dag.node_settled",
      `${event.node_id || "node"} -> ${event.succeeded === false ? "failed" : "done"} (${event.dag_status || "running"})`,
    );
    if (event.dag_status) {
      finalStatus = event.dag_status;
    }
    if (event.done) {
      break;
    }
  }

  return {
    dagId: input.dagId,
    swarmId: input.swarmId,
    status: finalStatus,
    settlements,
  };
}
