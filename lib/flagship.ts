export const DEFAULT_FLAGSHIP_WORKER_URL =
  "https://swarm-v2-flagship-edge.demonrobar.workers.dev";
export const DEFAULT_FLAGSHIP_APP_ID = "5d651616-659f-4c24-8402-d98f9e0d0a34";

export interface FlagshipEvaluatedFlag {
  key: string;
  type: string;
  value: unknown;
  variant: string | null;
  reason: string;
  errorCode?: string | null;
}

export interface FlagshipEvalResponse {
  ok: boolean;
  source: "edge_worker" | "fallback";
  app_id: string;
  worker_url: string;
  binding_ready: boolean;
  colo: string;
  country: string | null;
  latency_ms: number;
  flag_count: number;
  flags: Record<string, FlagshipEvaluatedFlag>;
  values: Record<string, unknown>;
  policy: {
    compute_mode: string;
    sandbox_offload_cpu_pct: number;
    sandbox_offload_free_ram_pct: number;
    sandbox_default_vcpus: number;
    local_worker_pool_max_threads: number;
    ai_gateway_ab_model: string;
    ai_gateway_auto_failover: boolean;
    speculative_merge_enabled: boolean;
    emergency_kill_switch: boolean;
  };
  error?: string | null;
  timestamp: string;
}

export const FALLBACK_FLAGS: Record<string, FlagshipEvaluatedFlag> = {
  swarm_compute_mode: {
    key: "swarm_compute_mode",
    type: "string",
    value: "hybrid_auto",
    variant: "hybrid_auto",
    reason: "DEFAULT",
  },
  sandbox_offload_cpu_pct: {
    key: "sandbox_offload_cpu_pct",
    type: "number",
    value: 75,
    variant: "standard",
    reason: "DEFAULT",
  },
  sandbox_offload_free_ram_pct: {
    key: "sandbox_offload_free_ram_pct",
    type: "number",
    value: 15,
    variant: "standard",
    reason: "DEFAULT",
  },
  sandbox_default_vcpus: {
    key: "sandbox_default_vcpus",
    type: "number",
    value: 4,
    variant: "standard",
    reason: "DEFAULT",
  },
  local_worker_pool_max_threads: {
    key: "local_worker_pool_max_threads",
    type: "number",
    value: 16,
    variant: "standard",
    reason: "DEFAULT",
  },
  ai_gateway_ab_model: {
    key: "ai_gateway_ab_model",
    type: "string",
    value: "google/gemini-2.5-pro",
    variant: "primary",
    reason: "DEFAULT",
  },
  ai_gateway_auto_failover: {
    key: "ai_gateway_auto_failover",
    type: "boolean",
    value: false,
    variant: "off",
    reason: "DEFAULT",
  },
  speculative_merge_enabled: {
    key: "speculative_merge_enabled",
    type: "boolean",
    value: false,
    variant: "off",
    reason: "DEFAULT",
  },
  emergency_kill_switch: {
    key: "emergency_kill_switch",
    type: "boolean",
    value: false,
    variant: "off",
    reason: "DEFAULT",
  },
};

export function getFlagshipWorkerUrl(): string {
  return (
    process.env.SWARM_V2_FLAGSHIP_WORKER_URL || DEFAULT_FLAGSHIP_WORKER_URL
  )
    .trim()
    .replace(/\/+$/, "");
}

export function getFlagshipAppId(): string {
  return (process.env.CLOUDFLARE_FLAGSHIP_APP_ID || DEFAULT_FLAGSHIP_APP_ID).trim();
}

function getFlagshipSecret(): string {
  return (
    process.env.SWARM_V2_FLAGSHIP_SECRET ||
    process.env.FLAGSHIP_EDGE_TOKEN ||
    ""
  ).trim();
}

export function isFlagshipConfigured(): boolean {
  if (process.env.SWARM_V2_FLAGSHIP_OFFLINE === "1") return false;
  return Boolean(getFlagshipWorkerUrl() && getFlagshipAppId());
}

function buildPolicy(values: Record<string, unknown>): FlagshipEvalResponse["policy"] {
  return {
    compute_mode: String(values.swarm_compute_mode ?? "hybrid_auto"),
    sandbox_offload_cpu_pct: Number(values.sandbox_offload_cpu_pct ?? 75),
    sandbox_offload_free_ram_pct: Number(values.sandbox_offload_free_ram_pct ?? 15),
    sandbox_default_vcpus: Number(values.sandbox_default_vcpus ?? 4),
    local_worker_pool_max_threads: Number(values.local_worker_pool_max_threads ?? 16),
    ai_gateway_ab_model: String(values.ai_gateway_ab_model ?? "google/gemini-2.5-pro"),
    ai_gateway_auto_failover: Boolean(values.ai_gateway_auto_failover ?? false),
    speculative_merge_enabled: Boolean(values.speculative_merge_enabled ?? false),
    emergency_kill_switch: Boolean(values.emergency_kill_switch ?? false),
  };
}

function buildFallbackResponse(error?: string): FlagshipEvalResponse {
  const values = Object.fromEntries(
    Object.entries(FALLBACK_FLAGS).map(([k, v]) => [k, v.value]),
  );
  return {
    ok: true,
    source: "fallback",
    app_id: getFlagshipAppId(),
    worker_url: getFlagshipWorkerUrl(),
    binding_ready: false,
    colo: "LOCAL",
    country: null,
    latency_ms: 0,
    flag_count: Object.keys(FALLBACK_FLAGS).length,
    flags: FALLBACK_FLAGS,
    values,
    policy: buildPolicy(values),
    error: error ?? null,
    timestamp: new Date().toISOString(),
  };
}

export async function evaluateFlagshipFromEdge(
  context: Record<string, unknown> = {},
): Promise<FlagshipEvalResponse> {
  const workerUrl = getFlagshipWorkerUrl();
  if (!isFlagshipConfigured() || !workerUrl) {
    return buildFallbackResponse("Flagship Worker URL not configured.");
  }

  const startedAt = performance.now();
  try {
    const secret = getFlagshipSecret();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Swarm-Client": "swarm-v2-vercel-hub",
    };
    if (secret) {
      headers.Authorization = `Bearer ${secret}`;
    }

    const resp = await fetch(`${workerUrl}/api/evaluate/all`, {
      method: "POST",
      headers,
      body: JSON.stringify({ context }),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });

    const data = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
    if (!resp.ok || !data || data.binding_ready === false) {
      return buildFallbackResponse(
        data?.error ? String(data.error) : `Flagship Edge HTTP ${resp.status}`,
      );
    }

    const flags = (data.flags || FALLBACK_FLAGS) as Record<string, FlagshipEvaluatedFlag>;
    const values = (data.values || {}) as Record<string, unknown>;
    return {
      ok: true,
      source: "edge_worker",
      app_id: String(data.app_id || getFlagshipAppId()),
      worker_url: workerUrl,
      binding_ready: Boolean(data.binding_ready),
      colo: String(data.colo || "EDGE"),
      country: data.country ? String(data.country) : null,
      latency_ms: Math.round(
        typeof data.latency_ms === "number" ? data.latency_ms : performance.now() - startedAt,
      ),
      flag_count: Number(data.flag_count || Object.keys(flags).length),
      flags,
      values,
      policy: buildPolicy(values),
      error: null,
      timestamp: String(data.timestamp || new Date().toISOString()),
    };
  } catch (err) {
    return buildFallbackResponse(err instanceof Error ? err.message : String(err));
  }
}
