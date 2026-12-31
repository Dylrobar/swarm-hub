import crypto from "node:crypto";
import { Sandbox } from "@vercel/sandbox";
import { metric } from "@vercel/functions";
import { sanitizeId, scrubString } from "./security";
import { getStorageMode, loadHubState, mutateHubState } from "./storage";
import type { SandboxExecutionMode, SandboxRunRecord, StorageMode } from "./types";

export const DEFAULT_SANDBOX_REGION = "iad1";
export const DEFAULT_SANDBOX_FAILOVER_REGIONS = ["cle1", "sfo1", "pdx1", "fra1"] as const;
export const VALID_SANDBOX_RUNTIMES = ["node24", "python3.13", "universal"] as const;

const MAX_SANDBOX_RUNS = 200;

function getVercelSandboxAuthToken(requestOidcToken?: string | null): string {
  return (
    requestOidcToken ||
    process.env.VERCEL_OIDC_TOKEN ||
    process.env.VERCEL_TOKEN ||
    ""
  ).trim();
}

function getVercelProjectId(): string {
  return (
    process.env.VERCEL_PROJECT_ID ||
    process.env.SWARM_V2_VERCEL_PROJECT_ID ||
    ""
  ).trim();
}

export function isSandboxApiConfigured(requestOidcToken?: string | null): boolean {
  return Boolean(getVercelSandboxAuthToken(requestOidcToken) && getVercelProjectId());
}

function mapRuntimeToImage(runtime: string): `vercel/sandbox/${"universal" | "node:24" | "python:3.14"}` {
  if (runtime === "node24" || runtime === "node:24") return "vercel/sandbox/node:24";
  if (runtime === "python3.13" || runtime === "python3.14" || runtime === "python:3.14") {
    return "vercel/sandbox/python:3.14";
  }
  return "vercel/sandbox/universal";
}

export interface CreateSandboxInput {
  op?: "run" | "record" | "snapshot";
  mode?: "auto" | "api" | "simulated" | "record";
  swarm_id?: string;
  sandbox_id?: string;
  sandbox_name?: string;
  runtime?: string;
  vcpus?: number;
  timeout_ms?: number;
  region?: string;
  failover_regions?: string[];
  command: string;
  args?: string[];
  shards?: number;
  status?: "running" | "completed" | "failed" | "timeout";
  exit_code?: number;
  stdout?: string;
  stderr?: string;
  duration_ms?: number;
  snapshot_id?: string | null;
  requestOidcToken?: string | null;
}

export async function listSandboxRuns(options: {
  swarmId?: string;
  status?: string;
  limit?: number;
  requestOidcToken?: string | null;
}): Promise<{
  storage_mode: StorageMode;
  sandbox_api_configured: boolean;
  sandboxes: SandboxRunRecord[];
  total: number;
}> {
  const state = await loadHubState();
  const swarmId = options.swarmId || "*";
  const status = options.status || "all";
  const limit = Math.min(200, Math.max(1, options.limit || 50));

  const filtered = state.sandboxes
    .filter((s) => {
      if (swarmId !== "*" && s.swarm_id !== sanitizeId(swarmId)) return false;
      if (status !== "all" && s.status !== status) return false;
      return true;
    })
    .sort((a, b) => b.started_at.localeCompare(a.started_at));

  return {
    storage_mode: getStorageMode(),
    sandbox_api_configured: isSandboxApiConfigured(options.requestOidcToken),
    sandboxes: filtered.slice(0, limit),
    total: filtered.length,
  };
}

export async function runOrRecordSandbox(input: CreateSandboxInput): Promise<{
  storage_mode: StorageMode;
  execution_mode: SandboxExecutionMode;
  sandbox: SandboxRunRecord;
}> {
  const startedAt = new Date().toISOString();
  const perfStart = performance.now();
  const swarmId = sanitizeId(input.swarm_id || "default", "default");
  const vcpus = [2, 4, 8].includes(Number(input.vcpus)) ? Number(input.vcpus) : 4;
  const memoryMb = vcpus * 2048;
  const runtime = input.runtime || "node24";
  const region = input.region || DEFAULT_SANDBOX_REGION;
  const cleanCmd = scrubString(input.command.trim());
  const cleanArgs = (input.args || []).map((a) => scrubString(a).value);

  const runId = `sbxrun_${crypto.randomBytes(5).toString("hex")}`;
  const sandboxName = sanitizeId(
    input.sandbox_name || `swarm-${swarmId}-${crypto.randomBytes(3).toString("hex")}`,
    "sandbox",
  );

  let executionMode: SandboxExecutionMode = "hub_recorded";
  let sandboxId = input.sandbox_id || `rec_${crypto.randomBytes(5).toString("hex")}`;
  let status: SandboxRunRecord["status"] = input.status || "completed";
  let exitCode = typeof input.exit_code === "number" ? input.exit_code : 0;
  let stdout = scrubString(input.stdout || "").value;
  let stderr = scrubString(input.stderr || "").value;
  let redacted = cleanCmd.redacted || Boolean(input.stdout && scrubString(input.stdout).redacted);
  let snapshotId: string | null = input.snapshot_id ?? null;

  const canUseApi =
    input.mode !== "record" &&
    input.mode !== "simulated" &&
    input.op !== "record" &&
    isSandboxApiConfigured(input.requestOidcToken);

  if (canUseApi) {
    let sbx: (Sandbox & AsyncDisposable) | null = null;
    try {
      const failover = (input.failover_regions || [...DEFAULT_SANDBOX_FAILOVER_REGIONS]).filter(
        (r) => r !== region,
      );
      sbx = await Sandbox.create({
        name: sandboxName,
        image: mapRuntimeToImage(runtime),
        resources: { vcpus },
        timeout: Math.min(2_700_000, Math.max(10_000, Number(input.timeout_ms || 300_000))),
        persistent: false,
        region,
        failoverRegions: failover.length > 0 ? failover : undefined,
      });
      sandboxId = sbx.name || sandboxName;

      const parts = cleanCmd.value.split(/\s+/).filter(Boolean);
      const cmdBin = parts[0] || "sh";
      const cmdArgs = parts.length > 1 ? [...parts.slice(1), ...cleanArgs] : cleanArgs;
      const cmdRes =
        cmdArgs.length > 0
          ? await sbx.runCommand({ cmd: cmdBin, args: cmdArgs })
          : await sbx.runCommand({ cmd: "sh", args: ["-lc", cleanCmd.value] });

      const [rawOut, rawErr] = await Promise.all([cmdRes.stdout(), cmdRes.stderr()]);
      const scrubbedOut = scrubString(rawOut);
      const scrubbedErr = scrubString(rawErr);
      stdout = scrubbedOut.value;
      stderr = scrubbedErr.value;
      if (scrubbedOut.redacted || scrubbedErr.redacted) redacted = true;
      exitCode = typeof cmdRes.exitCode === "number" ? cmdRes.exitCode : 0;
      status = exitCode === 0 ? "completed" : "failed";
      executionMode = "vercel_sandbox";

      const stopInfo = await sbx.stop().catch(() => null);
      if (stopInfo?.snapshot?.id) {
        snapshotId = stopInfo.snapshot.id;
      }
      metric("swarm.sandbox.run_ms", performance.now() - perfStart, {
        mode: "vercel_sandbox",
        outcome: status,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      stderr = scrubString(stderr ? `${stderr}\n${errMsg}` : errMsg).value;
      status = "failed";
      exitCode = 1;
      executionMode = "vercel_sandbox";
      if (sbx) {
        await sbx.stop().catch(() => {});
      }
      metric("swarm.sandbox.run_ms", performance.now() - perfStart, {
        mode: "vercel_sandbox",
        outcome: "error",
      });
    }
  } else if (!stdout && !stderr && input.op !== "record") {
    stdout = `[Hub Recorded Mode] Command validated & queued for ${vcpus} vCPU (${memoryMb} MB RAM, ${runtime}, ${region}): ${cleanCmd.value}`;
    executionMode = "hub_recorded";
  }

  const finishedAt = new Date().toISOString();
  const durationMs =
    typeof input.duration_ms === "number"
      ? input.duration_ms
      : Math.max(1, Math.round(performance.now() - perfStart));

  const record: SandboxRunRecord = {
    id: runId,
    sandbox_id: sandboxId,
    sandbox_name: sandboxName,
    swarm_id: swarmId,
    runtime,
    vcpus,
    memory_mb: memoryMb,
    region,
    execution_mode: executionMode,
    command: cleanCmd.value,
    args: cleanArgs,
    status,
    exit_code: exitCode,
    stdout,
    stderr,
    duration_ms: durationMs,
    shards: input.shards,
    snapshot_id: snapshotId,
    redacted,
    started_at: startedAt,
    finished_at: finishedAt,
  };

  await mutateHubState((state) => {
    state.sandboxes.push(record);
    if (state.sandboxes.length > MAX_SANDBOX_RUNS) {
      state.sandboxes = state.sandboxes.slice(-MAX_SANDBOX_RUNS);
    }
  });

  return {
    storage_mode: getStorageMode(),
    execution_mode: executionMode,
    sandbox: record,
  };
}
