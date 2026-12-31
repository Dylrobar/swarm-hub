import { NextResponse } from "next/server";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";
import { listArtifacts, storeArtifact } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const { searchParams } = new URL(request.url);
  const swarmId = searchParams.get("swarmId") || "*";
  const prefix = searchParams.get("prefix") || "";
  const limit = Number(searchParams.get("limit") || 100);

  const res = await listArtifacts({ swarmId, prefix, limit });
  return NextResponse.json({ ok: true, ...res });
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const content = typeof body.content === "string" ? body.content : JSON.stringify(body.content ?? "", null, 2);
    const res = await storeArtifact({
      swarm_id: typeof body.swarm_id === "string" ? body.swarm_id : "default",
      uri: typeof body.uri === "string" ? body.uri : undefined,
      mime_type: typeof body.mime_type === "string" ? body.mime_type : undefined,
      content,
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
