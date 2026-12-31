import { NextResponse } from "next/server";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";
import { ackRemoteActions, createRemoteAction, listRemoteActions } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const { searchParams } = new URL(request.url);
  const swarmId = searchParams.get("swarmId") || "*";
  const statusParam = searchParams.get("status") || "all";
  const status = statusParam === "pending" || statusParam === "acked" ? statusParam : "all";
  const limit = Number(searchParams.get("limit") || 100);

  const res = await listRemoteActions({ swarmId, status, limit });
  return NextResponse.json({ ok: true, ...res });
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const swarmId = typeof body.swarm_id === "string" ? body.swarm_id : "default";

    if (body.op === "ack") {
      const actionIds = Array.isArray(body.action_ids)
        ? body.action_ids.map(String)
        : body.action_id
          ? [String(body.action_id)]
          : [];
      const ackRes = await ackRemoteActions(swarmId, actionIds);
      return NextResponse.json({ ok: true, ...ackRes });
    }

    const action = await createRemoteAction({
      swarm_id: swarmId,
      type: typeof body.type === "string" ? body.type : "steer",
      target: typeof body.target === "string" ? body.target : null,
      channel: typeof body.channel === "string" ? body.channel : "main",
      payload:
        body.payload && typeof body.payload === "object"
          ? (body.payload as Record<string, unknown>)
          : { note: body.note ? String(body.note) : "" },
      created_by: typeof body.created_by === "string" ? body.created_by : "vercel-hub-ui",
    });

    return NextResponse.json({ ok: true, action });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
