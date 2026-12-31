import { NextResponse } from "next/server";
import { listRecentQueueEvents, publishToSwarmQueue } from "@/lib/queue";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const { searchParams } = new URL(request.url);
  const topic = searchParams.get("topic") || undefined;
  const limit = Number(searchParams.get("limit") || 40);

  const res = await listRecentQueueEvents({ topic, limit });
  return NextResponse.json({ ok: true, ...res });
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const res = await publishToSwarmQueue({
      topic: typeof body.topic === "string" ? body.topic : "swarm-events",
      event_type: typeof body.event_type === "string" ? body.event_type : "swarm.event",
      swarm_id: typeof body.swarm_id === "string" ? body.swarm_id : "default",
      payload:
        body.payload && typeof body.payload === "object"
          ? (body.payload as Record<string, unknown>)
          : {},
      idempotency_key:
        typeof body.idempotency_key === "string" ? body.idempotency_key : undefined,
      delay_seconds: typeof body.delay_seconds === "number" ? body.delay_seconds : undefined,
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
