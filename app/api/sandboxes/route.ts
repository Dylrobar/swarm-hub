import { NextResponse } from "next/server";
import { listSandboxRuns, runOrRecordSandbox } from "@/lib/sandboxes";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const { searchParams } = new URL(request.url);
  const swarmId = searchParams.get("swarmId") || "*";
  const status = searchParams.get("status") || "all";
  const limit = Number(searchParams.get("limit") || 50);
  const requestOidcToken = request.headers.get("x-vercel-oidc-token");

  const res = await listSandboxRuns({ swarmId, status, limit, requestOidcToken });
  return NextResponse.json({ ok: true, ...res });
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const command = String(body.command || "").trim();
    if (!command) {
      return NextResponse.json({ ok: false, error: "command is required." }, { status: 400 });
    }
    const res = await runOrRecordSandbox({
      op: typeof body.op === "string" ? (body.op as "run" | "record" | "snapshot") : undefined,
      mode: typeof body.mode === "string" ? (body.mode as "auto" | "api" | "simulated" | "record") : "auto",
      swarm_id: typeof body.swarm_id === "string" ? body.swarm_id : "default",
      sandbox_id: typeof body.sandbox_id === "string" ? body.sandbox_id : undefined,
      sandbox_name: typeof body.sandbox_name === "string" ? body.sandbox_name : undefined,
      runtime: typeof body.runtime === "string" ? body.runtime : undefined,
      vcpus: typeof body.vcpus === "number" ? body.vcpus : undefined,
      timeout_ms: typeof body.timeout_ms === "number" ? body.timeout_ms : undefined,
      region: typeof body.region === "string" ? body.region : undefined,
      failover_regions: Array.isArray(body.failover_regions)
        ? body.failover_regions.map(String)
        : undefined,
      command,
      args: Array.isArray(body.args) ? body.args.map(String) : undefined,
      shards: typeof body.shards === "number" ? body.shards : undefined,
      status:
        body.status === "running" ||
        body.status === "completed" ||
        body.status === "failed" ||
        body.status === "timeout"
          ? body.status
          : undefined,
      exit_code: typeof body.exit_code === "number" ? body.exit_code : undefined,
      stdout: typeof body.stdout === "string" ? body.stdout : undefined,
      stderr: typeof body.stderr === "string" ? body.stderr : undefined,
      duration_ms: typeof body.duration_ms === "number" ? body.duration_ms : undefined,
      snapshot_id: typeof body.snapshot_id === "string" ? body.snapshot_id : undefined,
      requestOidcToken: request.headers.get("x-vercel-oidc-token"),
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
