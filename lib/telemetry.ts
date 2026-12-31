import crypto from "node:crypto";
import { metric } from "@vercel/functions";
import { sanitizeId } from "./security";
import { getStorageMode, loadHubState, mutateHubState } from "./storage";
import type { StorageMode, TelemetrySample } from "./types";

const MAX_TELEMETRY_SAMPLES = 250;

export function getVercelPlanLimits() {
  return {
    plan_profile: "vercel_pro_fluid",
    fluid_compute: true,
    default_region: process.env.VERCEL_REGION || "iad1",
    function_max_duration_sec: 800,
    queue_consumer_max_duration_sec: 300,
    sandbox_default_vcpus: 4,
    sandbox_max_vcpus: 8,
    event_loop_warn_ms: 40,
  };
}

export function getVercelRuntimeInfo() {
  return {
    region: process.env.VERCEL_REGION || "iad1",
    env: process.env.VERCEL_ENV || process.env.NODE_ENV || "development",
    vercel: process.env.VERCEL === "1",
    fluid: true,
    node_version: process.version,
    git_commit_sha: process.env.VERCEL_GIT_COMMIT_SHA || null,
    deployment_url: process.env.VERCEL_URL || null,
    ...getVercelPlanLimits(),
  };
}

export interface IngestTelemetryInput {
  id?: string;
  swarm_id?: string;
  host_label?: string;
  timestamp?: string;
  cpu?: Partial<TelemetrySample["cpu"]>;
  memory?: Partial<TelemetrySample["memory"]>;
  event_loop?: Partial<TelemetrySample["event_loop"]>;
  concurrency?: Partial<TelemetrySample["concurrency"]>;
  offload?: Partial<TelemetrySample["offload"]>;
}

function finiteOr(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export async function ingestTelemetrySample(input: IngestTelemetryInput): Promise<{
  storage_mode: StorageMode;
  sample: TelemetrySample;
  total: number;
}> {
  const swarmId = sanitizeId(input.swarm_id || "default", "default");
  const cpuCores = Math.max(1, Math.round(finiteOr(input.cpu?.cores, 16)));
  const cpuLoad1m = Math.max(0, finiteOr(input.cpu?.load_1m, 0));
  const cpuLoadPct = Math.max(
    0,
    Math.min(100, finiteOr(input.cpu?.load_pct, Number(((cpuLoad1m / cpuCores) * 100).toFixed(1)))),
  );

  const totalMb = Math.max(256, Math.round(finiteOr(input.memory?.total_mb, 15886)));
  const usedMb = Math.max(0, Math.min(totalMb, Math.round(finiteOr(input.memory?.used_mb, 0))));
  const freeMb = Math.max(
    0,
    Math.round(finiteOr(input.memory?.free_mb, Math.max(0, totalMb - usedMb))),
  );
  const freePct = Math.max(
    0,
    Math.min(100, finiteOr(input.memory?.free_pct, Number(((freeMb / totalMb) * 100).toFixed(1)))),
  );

  const computedOffload = cpuLoadPct >= 75 || freePct <= 15;
  const offloadFlag =
    typeof input.offload?.offload === "boolean" ? input.offload.offload : computedOffload;
  const offloadReason =
    (input.offload?.reason || "").trim() ||
    (offloadFlag
      ? cpuLoadPct >= 75
        ? `CPU load ${cpuLoadPct.toFixed(1)}% exceeded 75% threshold`
        : `Free RAM ${freePct.toFixed(1)}% below 15% threshold`
      : "Within local node headroom");

  const sample: TelemetrySample = {
    id: input.id || `tel_${crypto.randomBytes(6).toString("hex")}`,
    swarm_id: swarmId,
    host_label: String(input.host_label || "swarm-worker").slice(0, 80),
    timestamp: input.timestamp || new Date().toISOString(),
    cpu: {
      cores: cpuCores,
      load_1m: Number(cpuLoad1m.toFixed(2)),
      load_pct: Number(cpuLoadPct.toFixed(1)),
    },
    memory: {
      total_mb: totalMb,
      used_mb: usedMb,
      free_mb: freeMb,
      free_pct: Number(freePct.toFixed(1)),
      heap_used_mb: Math.max(0, Math.round(finiteOr(input.memory?.heap_used_mb, 0))),
      heap_limit_mb: Math.max(0, Math.round(finiteOr(input.memory?.heap_limit_mb, 4096))),
      rss_mb: Math.max(0, Math.round(finiteOr(input.memory?.rss_mb, 0))),
    },
    event_loop: {
      p50_ms: Math.max(0, Number(finiteOr(input.event_loop?.p50_ms, 0).toFixed(2))),
      p95_ms: Math.max(0, Number(finiteOr(input.event_loop?.p95_ms, 0).toFixed(2))),
      p99_ms: Math.max(0, Number(finiteOr(input.event_loop?.p99_ms, 0).toFixed(2))),
    },
    concurrency: {
      uv_threadpool_size: Math.max(1, Math.round(finiteOr(input.concurrency?.uv_threadpool_size, 16))),
      max_parallel_workers: Math.max(
        1,
        Math.round(finiteOr(input.concurrency?.max_parallel_workers, 8)),
      ),
      merge_batch_concurrency: Math.max(
        1,
        Math.round(finiteOr(input.concurrency?.merge_batch_concurrency, 4)),
      ),
      max_parallel_verifiers: Math.max(
        1,
        Math.round(finiteOr(input.concurrency?.max_parallel_verifiers, 4)),
      ),
    },
    offload: {
      offload: offloadFlag,
      reason: offloadReason,
    },
  };

  const total = await mutateHubState((state) => {
    state.telemetry_samples.push(sample);
    if (state.telemetry_samples.length > MAX_TELEMETRY_SAMPLES) {
      state.telemetry_samples = state.telemetry_samples.slice(-MAX_TELEMETRY_SAMPLES);
    }
    return state.telemetry_samples.length;
  });

  metric("telemetry.sample_ingested", 1, {
    offload: offloadFlag ? "true" : "false",
  });
  metric("telemetry.cpu_load_pct", sample.cpu.load_pct);

  return {
    storage_mode: getStorageMode(),
    sample,
    total,
  };
}

export async function getTelemetryHistory(options: {
  swarmId?: string;
  limit?: number;
} = {}): Promise<{
  storage_mode: StorageMode;
  swarm_id: string;
  latest: TelemetrySample | null;
  history: TelemetrySample[];
  total: number;
  runtime_info: ReturnType<typeof getVercelRuntimeInfo>;
}> {
  const state = await loadHubState();
  const swarmId = options.swarmId || "*";
  const limit = Math.min(200, Math.max(1, options.limit || 30));

  const filtered = state.telemetry_samples
    .filter((s) => (swarmId === "*" ? true : s.swarm_id === sanitizeId(swarmId)))
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  const slice = filtered.slice(0, limit);
  return {
    storage_mode: getStorageMode(),
    swarm_id: swarmId,
    latest: slice[0] || null,
    history: slice,
    total: filtered.length,
    runtime_info: getVercelRuntimeInfo(),
  };
}
