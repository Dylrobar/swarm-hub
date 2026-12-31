import { NextResponse } from "next/server";
import { seedDemoSwarmData } from "@/lib/demo-seed";
import { verifyWriteAuth } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const swarmId = typeof body.swarm_id === "string" ? body.swarm_id : "demo-cloud-swarm";
    const seeded = await seedDemoSwarmData(swarmId);
    return NextResponse.json({ ok: true, seeded });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
