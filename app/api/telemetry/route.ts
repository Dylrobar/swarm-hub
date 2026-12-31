import { NextResponse } from "next/server";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";
import { getTelemetryHistory, ingestTelemetrySample, type IngestTelemetryInput } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const { searchParams } = new URL(request.url);
  const swarmId = searchParams.get("swarmId") || "*";
  const limit = Number(searchParams.get("limit") || 30);
  const res = await getTelemetryHistory({ swarmId, limit });
  return NextResponse.json({ ok: true, ...res });
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const body = (await request.json()) as IngestTelemetryInput;
    const res = await ingestTelemetrySample(body);
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
