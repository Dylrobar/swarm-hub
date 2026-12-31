export type StorageMode = "neon_postgres" | "vercel_blob" | "ephemeral_fallback";
export type WorkflowMode = "vercel_workflow" | "vercel_queue" | "durable_store";
export type AuthMode = "bearer" | "open";
export type BoardMessageKind = "update" | "done" | "blocked" | "decision" | "brief" | string;
export type RemoteActionType = "steer" | "pause" | "resume" | "board_post" | "dag_settle" | "custom";
export type DagBackend = "vercel" | "local" | "remote" | "auto";
export type DagNodeStatus = "pending" | "running" | "done" | "failed" | "blocked_upstream";
export type DagStatus = "pending" | "running" | "completed" | "failed";
export type SandboxExecutionMode = "vercel_sandbox" | "hub_recorded";

export interface SwarmMemberSummary {
  name: string;
  role?: string;
  state: string;
  model?: string;
  workspace_mode?: string;
  channels?: string[];
  last_active?: string;
}

export interface SwarmChannelSummary {
  name: string;
  topic?: string;
  message_count?: number;
}

export interface SwarmBoardMessage {
  seq: number;
  agent: string;
  channel?: string;
  kind?: BoardMessageKind;
  text: string;
  time?: string;
  ts?: string;
}

export interface BackendHealthSummary {
  name?: string;
  label?: string;
  status: "online" | "degraded" | "offline" | "unconfigured";
  detail?: string;
}

export interface SwarmSnapshot {
  title?: string;
  seq?: number;
  members?: SwarmMemberSummary[];
  channels?: SwarmChannelSummary[];
  recent_messages?: SwarmBoardMessage[];
  dags?: unknown[];
  artifacts?: unknown[];
  backends?: Record<string, BackendHealthSummary>;
  compute?: Record<string, unknown>;
  sandboxes?: Record<string, unknown>;
  gateway?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface StoredSwarmRecord {
  swarm_id: string;
  version: string;
  snapshot: SwarmSnapshot;
  synced_at: string;
  last_idempotency_key: string | null;
  seen_idempotency_keys: string[];
  stored_messages: number;
  stored_dags: number;
}

export interface RemoteAction {
  id: string;
  swarm_id: string;
  type: RemoteActionType | string;
  target: string | null;
  channel: string;
  payload: Record<string, unknown>;
  status: "pending" | "acked";
  created_by: string;
  created_at: string;
  acked_at: string | null;
}

export interface StoredArtifactMeta {
  id: string;
  swarm_id: string;
  uri: string;
  mime_type: string;
  sha256: string;
  byte_length: number;
  redacted: boolean;
  blob_url: string | null;
  blob_pathname?: string | null;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface DagNodeInput {
  id: string;
  backend?: DagBackend;
  depends_on?: string[];
  task?: string;
  max_retries?: number;
  metadata?: Record<string, unknown>;
}

export interface DagNodeRecord {
  id: string;
  backend: DagBackend;
  depends_on: string[];
  task: string;
  status: DagNodeStatus;
  attempts: number;
  max_retries: number;
  summary: string | null;
  error: string | null;
  artifact_uris: string[];
  dispatched_at: string | null;
  settled_at: string | null;
  metadata?: Record<string, unknown>;
}

export interface DagStepEvent {
  seq: number;
  timestamp: string;
  type: string;
  node_id?: string;
  message: string;
}

export interface DagCounts {
  total: number;
  pending: number;
  running: number;
  done: number;
  failed: number;
  blocked_upstream: number;
}

export interface DurableDagRecord {
  dag_id: string;
  workflow_run_id: string;
  swarm_id: string;
  title: string;
  idempotency_key: string;
  status: DagStatus;
  workflow_mode: WorkflowMode;
  topological_order: string[];
  nodes: Record<string, DagNodeRecord>;
  counts: DagCounts;
  events: DagStepEvent[];
  created_at: string;
  updated_at: string;
}

export interface SandboxRunRecord {
  id: string;
  sandbox_id: string;
  sandbox_name: string;
  swarm_id: string;
  runtime: string;
  vcpus: number;
  memory_mb: number;
  region: string;
  execution_mode: SandboxExecutionMode;
  command: string;
  args: string[];
  status: "running" | "completed" | "failed" | "timeout";
  exit_code: number;
  stdout: string;
  stderr: string;
  duration_ms: number;
  shards?: number;
  snapshot_id?: string | null;
  redacted: boolean;
  started_at: string;
  finished_at: string;
}

export interface GatewayModelInfo {
  id: string;
  name: string;
  provider: string;
  context_window: number;
  max_output_tokens?: number;
  pricing: {
    input_per_1m_usd: number;
    output_per_1m_usd: number;
    cache_read_per_1m_usd?: number;
    cache_write_per_1m_usd?: number;
  };
  capabilities: string[];
}

export interface GatewayRoleTierPolicy {
  primary: string;
  fallbacks: string[];
  max_cost_usd?: number;
}

export interface GatewayRoutingPolicy {
  default_chain: string[];
  provider_order: string[];
  auto_failover: boolean;
  max_cost_usd: number;
  role_tiers?: Record<string, GatewayRoleTierPolicy>;
  updated_at?: string;
}

export interface GatewayUsageEvent {
  id: string;
  swarm_id: string;
  model: string;
  provider: string;
  role: string;
  worker: string;
  status: "completed" | "failover" | "failed";
  fallback_from?: string | null;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cost_usd: number;
  latency_ms: number;
  timestamp: string;
}

export interface GatewayLedgerSummary {
  total_cost_usd: number;
  total_requests: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_tokens: number;
  by_model: Record<string, { requests: number; cost_usd: number; tokens: number }>;
  recent_events: GatewayUsageEvent[];
}

export interface TelemetrySample {
  id: string;
  swarm_id: string;
  host_label: string;
  timestamp: string;
  cpu: {
    cores: number;
    load_1m: number;
    load_pct: number;
  };
  memory: {
    total_mb: number;
    used_mb: number;
    free_mb: number;
    free_pct: number;
    heap_used_mb: number;
    heap_limit_mb: number;
    rss_mb: number;
  };
  event_loop: {
    p50_ms: number;
    p95_ms: number;
    p99_ms: number;
  };
  concurrency: {
    uv_threadpool_size: number;
    max_parallel_workers: number;
    merge_batch_concurrency: number;
    max_parallel_verifiers: number;
  };
  offload: {
    offload: boolean;
    reason: string;
  };
}

export interface Mem0MemoryRecord {
  id: string;
  memory: string;
  user_id?: string;
  agent_id?: string;
  run_id?: string;
  app_id?: string;
  score?: number;
  categories?: string[];
  metadata?: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
}

export interface AgentSwarmAgentSummary {
  id: string;
  name: string;
  role: string;
  status: string;
  provider?: string;
  model?: string;
  capabilities?: string[];
  capacity?: { current: number; max: number; available: number };
}

export interface AgentSwarmMcpServerSummary {
  id: string;
  name: string;
  description?: string;
  transport: string;
  url?: string;
  isEnabled: boolean;
  installCount: number;
}

export interface AgentSwarmTaskSummary {
  id: string;
  title?: string;
  task: string;
  status: string;
  agentId?: string;
  provider?: string;
  runModel?: string;
  priority?: number;
  progress?: string;
  totalCostUsd?: number;
  createdAt?: string;
  finishedAt?: string;
  output?: string;
  failureReason?: string;
}

export interface QueueEventRecord {
  message_id: string;
  topic: string;
  event_type: string;
  swarm_id: string;
  idempotency_key?: string | null;
  status: "queued" | "processed" | "failed";
  delivery_count: number;
  payload: Record<string, unknown>;
  created_at: string;
  processed_at?: string | null;
}

export interface McpBridgeRunRecord {
  id: string;
  tool: string;
  model: string | null;
  mode: "direct_mcp" | "swarm_delegated";
  status: "completed" | "dispatched" | "failed";
  latency_ms: number;
  input: Record<string, unknown>;
  output_text: string;
  swarm_task_id?: string | null;
  error?: string | null;
  created_at: string;
}

export interface DomainIntelRunRecord {
  id: string;
  tool: "whoxy-lookup" | "leakix-lookup" | "viewdns-lookup";
  action: string;
  target: string;
  mode: "swarm_mcp" | "direct_api";
  status: "completed" | "failed";
  duration_ms: number;
  result: unknown;
  error?: string | null;
  created_at: string;
}

export interface C2EdgeNodeRecord {
  id: string;
  label: string;
  edge_url: string;
  origin_url: string;
  tunnel_id: string | null;
  status: "online" | "edge_only" | "tunnel_offline" | "error" | "unknown";
  http_status: number | null;
  edge_header: string | null;
  latency_ms: number | null;
  last_error: string | null;
  last_checked_at: string | null;
  metadata?: Record<string, unknown>;
}

export interface C2ProbeRecord {
  id: string;
  node_id: string;
  url: string;
  status: "online" | "edge_only" | "tunnel_offline" | "error";
  http_status: number | null;
  latency_ms: number;
  cf_ray: string | null;
  edge_header: string | null;
  error: string | null;
  checked_at: string;
}

export interface ProjectConnectionRecord {
  id: string;
  kind: "github_repo" | "cloudflare_worker" | "vercel_project" | "signalwatch" | "mcp_server" | "c2_edge";
  name: string;
  repo: string | null;
  url: string;
  status: string;
  config: Record<string, unknown>;
  last_sync_at: string | null;
  updated_at: string;
}

export interface HubStateDocument {
  version: string;
  updated_at: string;
  swarms: Record<string, StoredSwarmRecord>;
  actions: RemoteAction[];
  artifacts: Record<string, StoredArtifactMeta & { content?: string }>;
  dags: Record<string, DurableDagRecord>;
  dag_idempotency_index: Record<string, string>;
  sandboxes: SandboxRunRecord[];
  gateway_policy: GatewayRoutingPolicy;
  gateway_events: GatewayUsageEvent[];
  telemetry_samples: TelemetrySample[];
  queue_events: QueueEventRecord[];
  processed_queue_ids: string[];
}
