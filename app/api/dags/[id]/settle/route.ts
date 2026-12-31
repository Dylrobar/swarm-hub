import { NextResponse } from "next/server";
import { settleDagNode } from "@/lib/dag-workflow";
import { verifyWriteAuth } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const { id } = await context.params;
    const body = (await request.json()) as Record<string, unknown>;
    const res = await settleDagNode(decodeURIComponent(id), {
      node_id: String(body.node_id || ""),
      succeeded: body.succeeded !== false,
      retryable: Boolean(body.retryable),
      summary: typeof body.summary === "string" ? body.summary : undefined,
      error: typeof body.error === "string" ? body.error : undefined,
      artifact_uris: Array.isArray(body.artifact_uris)
        ? body.artifact_uris.map(String)
        : undefined,
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { ok: false, error: msg },
      { status: msg.includes("not found") ? 404 : 400 },
    );
  }
}
