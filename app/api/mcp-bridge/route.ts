import { NextResponse } from "next/server";
import { getMcpBridgeOverview, invokeMcpBridgeTool } from "@/lib/integrations";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const overview = await getMcpBridgeOverview();
  return NextResponse.json({ ok: true, ...overview });
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const tool = String(body.tool || "openrouter_code_review");
    const args =
      body.args && typeof body.args === "object"
        ? (body.args as Record<string, unknown>)
        : {};
    const mode =
      body.mode === "direct" || body.mode === "swarm_delegated" ? body.mode : "auto";

    const run = await invokeMcpBridgeTool({
      tool,
      args,
      mode,
      agentId: typeof body.agentId === "string" ? body.agentId : undefined,
    });
    return NextResponse.json({ ok: run.status !== "failed", run });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
