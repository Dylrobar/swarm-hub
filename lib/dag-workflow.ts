import crypto from "node:crypto";
import { metric } from "@vercel/functions";
import { publishToSwarmQueue } from "./queue";
import { sanitizeId, scrubString } from "./security";
import { loadHubState, mutateHubState } from "./storage";
import {
  getActiveWorkflowMode,
  resumeDagWorkflowHook,
  startDagWorkflowRun,
} from "./workflow-bridge";
import type {
  DagBackend,
  DagCounts,
  DagNodeInput,
  DagNodeRecord,
  DurableDagRecord,
  WorkflowMode,
} from "./types";

const MAX_DAG_EVENTS = 150;

export function topologicalSortDagNodes(nodes: DagNodeInput[]): {
  order: string[];
  nodeMap: Map<string, DagNodeInput>;
} {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    throw new Error("DAG must contain at least one node.");
  }

  const nodeMap = new Map<string, DagNodeInput>();
  for (const raw of nodes) {
    const id = sanitizeId(raw.id, "");
    if (!id) {
      throw new Error("Every DAG node requires a non-empty id.");
    }
    if (nodeMap.has(id)) {
      throw new Error(`Duplicate DAG node id: ${id}`);
    }
    nodeMap.set(id, {
      ...raw,
      id,
      depends_on: Array.isArray(raw.depends_on)
        ? Array.from(new Set(raw.depends_on.map((d) => sanitizeId(d, "")).filter(Boolean)))
        : [],
    });
  }

  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const [id] of nodeMap) {
    inDegree.set(id, 0);
    adjacency.set(id, []);
  }

  for (const [id, node] of nodeMap) {
    for (const dep of node.depends_on || []) {
      if (dep === id) {
        throw new Error(`DAG node '${id}' cannot depend on itself.`);
      }
      if (!nodeMap.has(dep)) {
        throw new Error(`DAG node '${id}' references missing dependency '${dep}'.`);
      }
      adjacency.get(dep)!.push(id);
      inDegree.set(id, (inDegree.get(id) || 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree) {
    if (deg === 0) queue.push(id);
  }

  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    order.push(current);
    for (const next of adjacency.get(current) || []) {
      const nextDeg = (inDegree.get(next) || 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  if (order.length !== nodeMap.size) {
    throw new Error("Cycle detected in DAG dependencies.");
  }

  return { order, nodeMap };
}

function computeDagCounts(nodes: Record<string, DagNodeRecord>): DagCounts {
  const vals = Object.values(nodes);
  return {
    total: vals.length,
    pending: vals.filter((n) => n.status === "pending").length,
    running: vals.filter((n) => n.status === "running").length,
    done: vals.filter((n) => n.status === "done").length,
    failed: vals.filter((n) => n.status === "failed").length,
    blocked_upstream: vals.filter((n) => n.status === "blocked_upstream").length,
  };
}

function computeDagOverallStatus(counts: DagCounts): DurableDagRecord["status"] {
  if (counts.total > 0 && counts.done === counts.total) return "completed";
  if (counts.running === 0 && counts.pending === 0 && (counts.failed > 0 || counts.blocked_upstream > 0)) {
    return "failed";
  }
  if (counts.running > 0) return "running";
  return "pending";
}

function normalizeBackend(raw?: string): DagBackend {
  if (raw === "vercel" || raw === "local" || raw === "remote" || raw === "auto") {
    return raw;
  }
  return "vercel";
}

export async function listDags(swarmId = "*"): Promise<{
  workflow_mode: WorkflowMode;
  dags: DurableDagRecord[];
  total: number;
}> {
  const state = await loadHubState();
  const cleanSwarm = swarmId === "*" ? "*" : sanitizeId(swarmId);
  const all = Object.values(state.dags)
    .filter((d) => (cleanSwarm === "*" ? true : d.swarm_id === cleanSwarm))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  return {
    workflow_mode: getActiveWorkflowMode(),
    dags: all,
    total: all.length,
  };
}

export async function getDagById(dagId: string): Promise<DurableDagRecord | null> {
  const state = await loadHubState();
  return state.dags[dagId] || state.dags[sanitizeId(dagId)] || null;
}

export async function dispatchDag(input: {
  swarm_id?: string;
  dag_id?: string;
  idempotency_key?: string;
  title?: string;
  nodes: DagNodeInput[];
  start_workflow?: boolean;
}): Promise<{
  dag_id: string;
  workflow_run_id: string;
  workflow_mode: WorkflowMode;
  wf: { started: boolean; run_id: string };
  deduplicated: boolean;
  dispatched_nodes: string[];
  dag: DurableDagRecord;
}> {
  const swarmId = sanitizeId(input.swarm_id || "default", "default");
  const { order, nodeMap } = topologicalSortDagNodes(input.nodes);
  const idempotencyKey = (input.idempotency_key || "").trim();

  if (idempotencyKey) {
    const state = await loadHubState();
    const existingDagId = state.dag_idempotency_index[idempotencyKey];
    const existing = existingDagId ? state.dags[existingDagId] : undefined;
    if (existing) {
      const runningIds = Object.values(existing.nodes)
        .filter((n) => n.status === "running")
        .map((n) => n.id);
      return {
        dag_id: existing.dag_id,
        workflow_run_id: existing.workflow_run_id,
        workflow_mode: existing.workflow_mode,
        wf: { started: false, run_id: existing.workflow_run_id },
        deduplicated: true,
        dispatched_nodes: runningIds,
        dag: existing,
      };
    }
  }

  const dagId = sanitizeId(
    input.dag_id || `dag_${crypto.randomBytes(5).toString("hex")}`,
    `dag_${crypto.randomBytes(5).toString("hex")}`,
  );
  const title = scrubString(String(input.title || dagId).trim()).value || dagId;
  const now = new Date().toISOString();

  const wfRes =
    input.start_workflow === false
      ? { workflow_run_id: `wfrun_${crypto.randomBytes(6).toString("hex")}`, workflow_mode: getActiveWorkflowMode(), started: false }
      : await startDagWorkflowRun({
          dagId,
          swarmId,
          title,
          topologicalOrder: order,
        });

  const nodes: Record<string, DagNodeRecord> = {};
  const dispatchedNodes: string[] = [];

  for (const id of order) {
    const raw = nodeMap.get(id)!;
    const deps = raw.depends_on || [];
    const isRoot = deps.length === 0;
    if (isRoot) dispatchedNodes.push(id);

    nodes[id] = {
      id,
      backend: normalizeBackend(raw.backend),
      depends_on: deps,
      task: scrubString(String(raw.task || id)).value,
      status: isRoot ? "running" : "pending",
      attempts: isRoot ? 1 : 0,
      max_retries: Math.max(0, Math.min(10, Number(raw.max_retries ?? 2))),
      summary: null,
      error: null,
      artifact_uris: [],
      dispatched_at: isRoot ? now : null,
      settled_at: null,
      metadata: raw.metadata,
    };
  }

  const counts = computeDagCounts(nodes);
  const record: DurableDagRecord = {
    dag_id: dagId,
    workflow_run_id: wfRes.workflow_run_id,
    swarm_id: swarmId,
    title,
    idempotency_key: idempotencyKey || `idem_${dagId}`,
    status: computeDagOverallStatus(counts),
    workflow_mode: wfRes.workflow_mode,
    topological_order: order,
    nodes,
    counts,
    events: [
      {
        seq: 1,
        timestamp: now,
        type: "dag.dispatched",
        message: `Dispatched DAG '${title}' with ${order.length} nodes (${dispatchedNodes.length} initial roots: ${dispatchedNodes.join(", ")})`,
      },
    ],
    created_at: now,
    updated_at: now,
  };

  await mutateHubState((state) => {
    state.dags[dagId] = record;
    if (idempotencyKey) {
      state.dag_idempotency_index[idempotencyKey] = dagId;
    }
  });

  await publishToSwarmQueue({
    topic: "swarm-tasks",
    event_type: "dag.dispatched",
    swarm_id: swarmId,
    idempotency_key: `dag-dispatch-${dagId}`,
    payload: {
      dag_id: dagId,
      title,
      dispatched_nodes: dispatchedNodes,
      workflow_run_id: wfRes.workflow_run_id,
    },
  }).catch(() => {});

  metric("swarm.dag.dispatched", 1, {
    workflow_mode: wfRes.workflow_mode,
  });

  return {
    dag_id: dagId,
    workflow_run_id: wfRes.workflow_run_id,
    workflow_mode: wfRes.workflow_mode,
    wf: { started: wfRes.started, run_id: wfRes.workflow_run_id },
    deduplicated: false,
    dispatched_nodes: dispatchedNodes,
    dag: record,
  };
}

export async function settleDagNode(
  dagId: string,
  input: {
    node_id: string;
    succeeded: boolean;
    retryable?: boolean;
    summary?: string;
    error?: string;
    artifact_uris?: string[];
  },
): Promise<{
  node_status: DagNodeRecord["status"];
  dag_status: DurableDagRecord["status"];
  dispatched_nodes: string[];
  blocked_nodes: string[];
  dag: DurableDagRecord;
}> {
  const nodeId = sanitizeId(input.node_id, "");
  if (!nodeId) {
    throw new Error("node_id is required.");
  }

  const now = new Date().toISOString();
  const dispatchedNodes: string[] = [];
  const blockedNodes: string[] = [];

  const updated = await mutateHubState((state) => {
    const dag = state.dags[dagId] || state.dags[sanitizeId(dagId)];
    if (!dag) {
      throw new Error(`DAG '${dagId}' not found.`);
    }
    const target = dag.nodes[nodeId];
    if (!target) {
      throw new Error(`Node '${nodeId}' not found in DAG '${dag.dag_id}'.`);
    }

    if (input.succeeded) {
      target.status = "done";
      target.summary = input.summary ? scrubString(input.summary).value : "Completed";
      target.error = null;
      target.settled_at = now;
      if (Array.isArray(input.artifact_uris)) {
        target.artifact_uris = Array.from(
          new Set([...(target.artifact_uris || []), ...input.artifact_uris.map(String)]),
        );
      }
      dag.events.push({
        seq: dag.events.length + 1,
        timestamp: now,
        type: "node.done",
        node_id: nodeId,
        message: `Node '${nodeId}' completed${target.summary ? `: ${target.summary}` : ""}`,
      });
    } else if (input.retryable && target.attempts <= target.max_retries) {
      target.status = "running";
      target.attempts += 1;
      target.error = input.error ? scrubString(input.error).value : "Retry requested";
      target.dispatched_at = now;
      dispatchedNodes.push(nodeId);
      dag.events.push({
        seq: dag.events.length + 1,
        timestamp: now,
        type: "node.retry",
        node_id: nodeId,
        message: `Node '${nodeId}' scheduled retry #${target.attempts}: ${target.error}`,
      });
    } else {
      target.status = "failed";
      target.error = input.error ? scrubString(input.error).value : "Execution failed";
      target.settled_at = now;
      dag.events.push({
        seq: dag.events.length + 1,
        timestamp: now,
        type: "node.failed",
        node_id: nodeId,
        message: `Node '${nodeId}' failed permanently: ${target.error}`,
      });
    }

    // Cascade failure & unlock downstream nodes in topological order
    for (const id of dag.topological_order) {
      const n = dag.nodes[id];
      if (!n || n.status !== "pending") continue;
      const depStatuses = n.depends_on.map((depId) => dag.nodes[depId]?.status);
      if (depStatuses.some((s) => s === "failed" || s === "blocked_upstream")) {
        n.status = "blocked_upstream";
        n.settled_at = now;
        n.error = `Blocked by upstream failure in [${n.depends_on.join(", ")}]`;
        blockedNodes.push(id);
        dag.events.push({
          seq: dag.events.length + 1,
          timestamp: now,
          type: "node.blocked_upstream",
          node_id: id,
          message: `Node '${id}' blocked due to failed dependency`,
        });
      } else if (depStatuses.every((s) => s === "done")) {
        n.status = "running";
        n.attempts = Math.max(1, n.attempts + 1);
        n.dispatched_at = now;
        dispatchedNodes.push(id);
        dag.events.push({
          seq: dag.events.length + 1,
          timestamp: now,
          type: "node.dispatched",
          node_id: id,
          message: `Unlocked & dispatched node '${id}' -> ${n.backend}`,
        });
      }
    }

    dag.events = dag.events.slice(-MAX_DAG_EVENTS);
    dag.counts = computeDagCounts(dag.nodes);
    dag.status = computeDagOverallStatus(dag.counts);
    dag.updated_at = now;
    return dag;
  });

  await resumeDagWorkflowHook(updated.dag_id, {
    node_id: nodeId,
    succeeded: input.succeeded,
    dag_status: updated.status,
    done: updated.status === "completed" || updated.status === "failed",
    summary: input.summary,
  }).catch(() => {});

  metric("swarm.dag.node_settled", 1, {
    outcome: updated.nodes[nodeId].status,
  });

  return {
    node_status: updated.nodes[nodeId].status,
    dag_status: updated.status,
    dispatched_nodes: dispatchedNodes,
    blocked_nodes: blockedNodes,
    dag: updated,
  };
}
