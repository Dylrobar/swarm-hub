import { NextResponse } from "next/server";
import {
  addSwarmMemory,
  deleteSwarmMemory,
  getMem0Status,
  isMem0Configured,
  listSwarmMemories,
  searchSwarmMemories,
} from "@/lib/mem0";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const status = getMem0Status();
  if (!isMem0Configured()) {
    return NextResponse.json({
      ok: true,
      ...status,
      memories: [],
      note: "MEM0_API_KEY is not configured.",
    });
  }

  const { searchParams } = new URL(request.url);
  const query = (searchParams.get("query") || "").trim();
  const userId = searchParams.get("user_id") || undefined;
  const limit = Number(searchParams.get("limit") || 25);

  try {
    const memories = query
      ? await searchSwarmMemories({ query, userId, limit })
      : await listSwarmMemories({ userId, limit });
    return NextResponse.json({
      ok: true,
      ...status,
      memories,
      total: memories.length,
    });
  } catch (err) {
    return NextResponse.json({
      ok: false,
      ...status,
      memories: [],
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  if (!isMem0Configured()) {
    return NextResponse.json({ ok: false, error: "MEM0_API_KEY is not configured." }, { status: 400 });
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const text = String(body.text || body.memory || "").trim();
    if (!text) {
      return NextResponse.json({ ok: false, error: "text is required." }, { status: 400 });
    }
    const res = await addSwarmMemory({
      text,
      userId: typeof body.user_id === "string" ? body.user_id : "default",
      agentId: typeof body.agent_id === "string" ? body.agent_id : undefined,
      runId: typeof body.run_id === "string" ? body.run_id : undefined,
      metadata:
        body.metadata && typeof body.metadata === "object"
          ? (body.metadata as Record<string, unknown>)
          : undefined,
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}

export async function DELETE(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const { searchParams } = new URL(request.url);
  const id = (searchParams.get("id") || "").trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: "id query param is required." }, { status: 400 });
  }

  try {
    await deleteSwarmMemory(id);
    return NextResponse.json({ ok: true, deleted: true, id });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
