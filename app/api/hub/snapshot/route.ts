import { NextResponse } from "next/server";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";
import { getStorageMode, getSwarmSnapshot, syncSwarmSnapshot } from "@/lib/storage";
import { publishToSwarmQueue } from "@/lib/queue";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const { searchParams } = new URL(request.url);
  const swarmId = searchParams.get("swarmId") || "default";
  const res = await getSwarmSnapshot(swarmId);
  return NextResponse.json({
    ok: true,
    storage_mode: getStorageMode(),
    ...res,
  });
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const res = await syncSwarmSnapshot({
      swarm_id: typeof body.swarm_id === "string" ? body.swarm_id : "default",
      version: typeof body.version === "string" ? body.version : undefined,
      idempotency_key:
        typeof body.idempotency_key === "string" ? body.idempotency_key : undefined,
      snapshot:
        body.snapshot && typeof body.snapshot === "object"
          ? (body.snapshot as Record<string, unknown>)
          : undefined,
      recent_messages: Array.isArray(body.recent_messages) ? body.recent_messages : undefined,
      dags: Array.isArray(body.dags) ? body.dags : undefined,
    });

    if (body.publish_event !== false) {
      await publishToSwarmQueue({
        topic: "swarm-events",
        event_type: "swarm.snapshot_synced",
        swarm_id: res.swarm_id,
        idempotency_key:
          typeof body.idempotency_key === "string" ? `sync-${body.idempotency_key}` : undefined,
        payload: {
          stored_messages: res.stored_messages,
          stored_dags: res.stored_dags,
        },
      }).catch(() => {});
    }

    return NextResponse.json({
      ok: true,
      storage_mode: getStorageMode(),
      ...res,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
