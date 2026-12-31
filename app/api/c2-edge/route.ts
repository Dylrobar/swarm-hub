import { NextResponse } from "next/server";
import {
  getC2EdgeOverview,
  probeAllC2Nodes,
  registerC2EdgeNode,
} from "@/lib/integrations";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const overview = await getC2EdgeOverview();
  return NextResponse.json({ ok: true, ...overview });
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const op = String(body.op || "probe");

    if (op === "register") {
      const label = String(body.label || "").trim();
      const edgeUrl = String(body.edge_url || "").trim();
      if (!label || !edgeUrl) {
        return NextResponse.json(
          { ok: false, error: "label and edge_url are required." },
          { status: 400 },
        );
      }
      const node = await registerC2EdgeNode({
        id: typeof body.id === "string" ? body.id : undefined,
        label,
        edge_url: edgeUrl,
        origin_url: typeof body.origin_url === "string" ? body.origin_url : undefined,
        tunnel_id: typeof body.tunnel_id === "string" ? body.tunnel_id : null,
      });
      const probeRes = await probeAllC2Nodes(node.id);
      return NextResponse.json({ ok: true, op, node, ...probeRes });
    }

    const targetNodeId = typeof body.node_id === "string" && body.node_id.trim() ? body.node_id.trim() : undefined;
    const probeRes = await probeAllC2Nodes(targetNodeId);
    return NextResponse.json({ ok: true, op: "probe", ...probeRes });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
