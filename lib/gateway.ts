import crypto from "node:crypto";
import { scrubSecrets } from "./security";
import { loadHubState, mutateHubState } from "./storage";
import type {
  GatewayLedgerSummary,
  GatewayModelInfo,
  GatewayRoutingPolicy,
  GatewayUsageEvent,
} from "./types";

const GATEWAY_MODELS_URL = "https://ai-gateway.vercel.sh/v1/models";
const CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_GATEWAY_EVENTS = 500;

export const CURATED_FALLBACK_MODELS: GatewayModelInfo[] = [
  {
    id: "google/gemini-2.5-pro",
    name: "Gemini 2.5 Pro",
    provider: "google",
    context_window: 1_000_000,
    max_output_tokens: 65_536,
    pricing: { input_per_1m_usd: 1.25, output_per_1m_usd: 10 },
    capabilities: ["reasoning", "coding", "multimodal", "tool-use"],
  },
  {
    id: "google/gemini-2.5-flash",
    name: "Gemini 2.5 Flash",
    provider: "google",
    context_window: 1_000_000,
    max_output_tokens: 65_536,
    pricing: { input_per_1m_usd: 0.3, output_per_1m_usd: 2.5 },
    capabilities: ["fast", "multimodal", "tool-use"],
  },
  {
    id: "anthropic/claude-sonnet-4.6",
    name: "Claude Sonnet 4.6",
    provider: "anthropic",
    context_window: 200_000,
    max_output_tokens: 64_000,
    pricing: { input_per_1m_usd: 3, output_per_1m_usd: 15 },
    capabilities: ["coding", "reasoning", "tool-use"],
  },
  {
    id: "openai/gpt-5",
    name: "GPT-5",
    provider: "openai",
    context_window: 400_000,
    max_output_tokens: 128_000,
    pricing: { input_per_1m_usd: 1.25, output_per_1m_usd: 10 },
    capabilities: ["reasoning", "coding", "tool-use"],
  },
  {
    id: "deepseek/deepseek-r1",
    name: "DeepSeek R1",
    provider: "deepseek",
    context_window: 163_840,
    max_output_tokens: 16_384,
    pricing: { input_per_1m_usd: 0.55, output_per_1m_usd: 2.19 },
    capabilities: ["reasoning", "coding"],
  },
];

let cachedCatalog: { models: GatewayModelInfo[]; source: string; fetchedAt: number } | null = null;

export function clearGatewayCatalogCache(): void {
  cachedCatalog = null;
}

export function isGatewayAuthConfigured(): boolean {
  return Boolean(
    (process.env.AI_GATEWAY_API_KEY || "").trim() ||
      (process.env.VERCEL_OIDC_TOKEN || "").trim() ||
      process.env.VERCEL === "1",
  );
}

export function defaultGatewayPolicy(): GatewayRoutingPolicy {
  return {
    default_chain: [
      "google/gemini-2.5-pro",
      "anthropic/claude-sonnet-4.6",
      "openai/gpt-5",
      "google/gemini-2.5-flash",
    ],
    provider_order: ["google", "anthropic", "openai", "deepseek"],
    auto_failover: true,
    max_cost_usd: 50,
    role_tiers: {
      coordinator: {
        primary: "google/gemini-2.5-pro",
        fallbacks: ["anthropic/claude-sonnet-4.6", "openai/gpt-5"],
        max_cost_usd: 25,
      },
      coder: {
        primary: "anthropic/claude-sonnet-4.6",
        fallbacks: ["openai/gpt-5", "google/gemini-2.5-pro"],
        max_cost_usd: 25,
      },
      researcher: {
        primary: "google/gemini-2.5-flash",
        fallbacks: ["deepseek/deepseek-r1", "google/gemini-2.5-pro"],
        max_cost_usd: 15,
      },
      reviewer: {
        primary: "anthropic/claude-sonnet-4.6",
        fallbacks: ["deepseek/deepseek-r1", "google/gemini-2.5-pro"],
        max_cost_usd: 20,
      },
    },
  };
}

export async function fetchGatewayCatalog(forceRefresh = false): Promise<{
  models: GatewayModelInfo[];
  source: "live" | "curated_fallback";
}> {
  if (!forceRefresh && cachedCatalog && Date.now() - cachedCatalog.fetchedAt < CATALOG_CACHE_TTL_MS) {
    return {
      models: cachedCatalog.models,
      source: cachedCatalog.source as "live" | "curated_fallback",
    };
  }

  try {
    const resp = await fetch(GATEWAY_MODELS_URL, {
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = (await resp.json()) as { data?: Array<Record<string, unknown>> };
    const rawList = Array.isArray(data.data) ? data.data : [];
    const models: GatewayModelInfo[] = rawList
      .map((m) => {
        const id = String(m.id || "");
        const provider = id.includes("/") ? id.split("/")[0] : String(m.owned_by || "unknown");
        const pricing = (m.pricing && typeof m.pricing === "object"
          ? m.pricing
          : {}) as Record<string, unknown>;
        const inTok = Number(pricing.input ?? 0);
        const outTok = Number(pricing.output ?? 0);
        const toPer1M = (v: number) => (Number.isFinite(v) ? Number((v * 1_000_000).toFixed(4)) : 0);
        return {
          id,
          name: String(m.name || id),
          provider,
          context_window: Number(m.context_window || 128_000),
          max_output_tokens: m.max_tokens ? Number(m.max_tokens) : undefined,
          pricing: {
            input_per_1m_usd: toPer1M(inTok),
            output_per_1m_usd: toPer1M(outTok),
          },
          capabilities: Array.isArray(m.tags) ? m.tags.map(String) : ["text"],
        };
      })
      .filter((m) => m.id);

    if (models.length > 0) {
      cachedCatalog = { models, source: "live", fetchedAt: Date.now() };
      return { models, source: "live" };
    }
  } catch {
    // Fallback below
  }

  cachedCatalog = {
    models: CURATED_FALLBACK_MODELS,
    source: "curated_fallback",
    fetchedAt: Date.now(),
  };
  return { models: CURATED_FALLBACK_MODELS, source: "curated_fallback" };
}

export function estimateModelCostUsd(
  model: GatewayModelInfo | undefined,
  inputTokens: number,
  outputTokens: number,
): number {
  if (!model) return 0;
  const inCost = (inputTokens / 1_000_000) * model.pricing.input_per_1m_usd;
  const outCost = (outputTokens / 1_000_000) * model.pricing.output_per_1m_usd;
  return Number((inCost + outCost).toFixed(6));
}

export function computeGatewayLedger(events: GatewayUsageEvent[]): GatewayLedgerSummary {
  let total_cost_usd = 0;
  let total_input_tokens = 0;
  let total_output_tokens = 0;
  const by_model: Record<string, { requests: number; cost_usd: number; tokens: number }> = {};

  for (const ev of events) {
    total_cost_usd += ev.cost_usd || 0;
    total_input_tokens += ev.input_tokens || 0;
    total_output_tokens += ev.output_tokens || 0;
    const entry = by_model[ev.model] || { requests: 0, cost_usd: 0, tokens: 0 };
    entry.requests += 1;
    entry.cost_usd = Number((entry.cost_usd + (ev.cost_usd || 0)).toFixed(6));
    entry.tokens += ev.total_tokens || 0;
    by_model[ev.model] = entry;
  }

  return {
    total_cost_usd: Number(total_cost_usd.toFixed(6)),
    total_requests: events.length,
    total_input_tokens,
    total_output_tokens,
    total_tokens: total_input_tokens + total_output_tokens,
    by_model,
    recent_events: [...events].reverse().slice(0, 50),
  };
}

export async function getGatewayOverview(options: {
  swarmId?: string;
  provider?: string;
  search?: string;
  limit?: number;
  refresh?: boolean;
}): Promise<{
  source: "live" | "curated_fallback";
  models_total: number;
  models: GatewayModelInfo[];
  policy: GatewayRoutingPolicy;
  ledger: GatewayLedgerSummary;
}> {
  const [catalog, state] = await Promise.all([
    fetchGatewayCatalog(options.refresh),
    loadHubState(),
  ]);

  const search = (options.search || "").trim().toLowerCase();
  const provider = (options.provider || "").trim().toLowerCase();
  const limit = Math.min(500, Math.max(1, options.limit || 200));

  const filteredModels = catalog.models.filter((m) => {
    if (provider && provider !== "all" && m.provider.toLowerCase() !== provider) return false;
    if (
      search &&
      !m.id.toLowerCase().includes(search) &&
      !m.name.toLowerCase().includes(search)
    ) {
      return false;
    }
    return true;
  });

  const events = state.gateway_events.filter(
    (e) => !options.swarmId || options.swarmId === "*" || e.swarm_id === options.swarmId,
  );
  const policy: GatewayRoutingPolicy = {
    ...defaultGatewayPolicy(),
    ...(state.gateway_policy || {}),
  };

  return {
    source: catalog.source,
    models_total: catalog.models.length,
    models: filteredModels.slice(0, limit),
    policy,
    ledger: computeGatewayLedger(events),
  };
}

export async function updateGatewayPolicy(
  policyPatch: Partial<GatewayRoutingPolicy>,
): Promise<GatewayRoutingPolicy> {
  const clean = scrubSecrets(policyPatch).value;
  return mutateHubState((state) => {
    const merged: GatewayRoutingPolicy = {
      ...defaultGatewayPolicy(),
      ...(state.gateway_policy || {}),
      ...clean,
      updated_at: new Date().toISOString(),
    };
    state.gateway_policy = merged;
    return merged;
  });
}

export interface GatewayEventInput {
  swarm_id?: string;
  model: string;
  role?: string;
  worker?: string;
  status?: "completed" | "failover" | "failed";
  fallback_from?: string | null;
  input_tokens?: number;
  output_tokens?: number;
  cost_usd?: number;
  latency_ms?: number;
}

export async function recordGatewayUsageEvents(
  inputs: GatewayEventInput[],
): Promise<GatewayUsageEvent[]> {
  const { models } = await fetchGatewayCatalog(false);
  const byId = new Map(models.map((m) => [m.id, m]));

  const created: GatewayUsageEvent[] = inputs.map((raw) => {
    const inTok = Math.max(0, Number(raw.input_tokens || 0));
    const outTok = Math.max(0, Number(raw.output_tokens || 0));
    const modelInfo = byId.get(raw.model);
    const computedCost =
      typeof raw.cost_usd === "number"
        ? raw.cost_usd
        : estimateModelCostUsd(modelInfo, inTok, outTok);
    return {
      id: `gw_${crypto.randomBytes(5).toString("hex")}`,
      swarm_id: raw.swarm_id || "default",
      model: raw.model,
      provider: raw.model.includes("/") ? raw.model.split("/")[0] : "unknown",
      role: raw.role || "coder",
      worker: raw.worker || "worker",
      status: raw.status || "completed",
      fallback_from: raw.fallback_from ?? null,
      input_tokens: inTok,
      output_tokens: outTok,
      total_tokens: inTok + outTok,
      cost_usd: computedCost,
      latency_ms: Math.max(0, Number(raw.latency_ms || 0)),
      timestamp: new Date().toISOString(),
    };
  });

  await mutateHubState((state) => {
    state.gateway_events.push(...created);
    if (state.gateway_events.length > MAX_GATEWAY_EVENTS) {
      state.gateway_events = state.gateway_events.slice(-MAX_GATEWAY_EVENTS);
    }
  });

  return created;
}

export function resolveGatewayRouteLocal(
  policy: GatewayRoutingPolicy,
  role = "coder",
  exhaustedModels: string[] = [],
): { model: string; provider: string; fallback_chain: string[] } {
  const exhausted = new Set(exhaustedModels);
  const tier = policy.role_tiers?.[role];
  const chain = tier
    ? [tier.primary, ...tier.fallbacks, ...(policy.default_chain || [])]
    : [...(policy.default_chain || [])];
  const deduped = Array.from(new Set(chain)).filter(Boolean);
  const selected = deduped.find((m) => !exhausted.has(m)) || deduped[0] || "google/gemini-2.5-pro";
  return {
    model: selected,
    provider: selected.includes("/") ? selected.split("/")[0] : "google",
    fallback_chain: deduped,
  };
}
