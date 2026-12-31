import { NextResponse } from "next/server";
import { getDomainIntelOverview, runDomainIntelQuery } from "@/lib/integrations";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const overview = await getDomainIntelOverview();
  return NextResponse.json({ ok: true, ...overview });
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const run = await runDomainIntelQuery({
      tool: String(body.tool || "whoxy-lookup"),
      action: typeof body.action === "string" ? body.action : undefined,
      target: typeof body.target === "string" ? body.target : undefined,
      extra:
        body.extra && typeof body.extra === "object"
          ? (body.extra as Record<string, unknown>)
          : undefined,
    });
    return NextResponse.json({ ok: run.status !== "failed", run });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
