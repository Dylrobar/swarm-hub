import { NextResponse } from "next/server";
import {
  configureAndProbeSignalWatch,
  ensureProjectConnections,
} from "@/lib/integrations";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const connections = await ensureProjectConnections();
  const signalwatch = connections.find((c) => c.kind === "signalwatch") || null;
  return NextResponse.json({ ok: true, signalwatch });
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const url = String(body.url || process.env.SIGNALWATCH_URL || "").trim();
    if (!url) {
      return NextResponse.json(
        { ok: false, error: "SignalWatch HTTPS URL is required." },
        { status: 400 },
      );
    }
    const res = await configureAndProbeSignalWatch({
      url,
      health_path: typeof body.health_path === "string" ? body.health_path : "/api/health",
      trigger_alert: Boolean(body.trigger_alert),
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
