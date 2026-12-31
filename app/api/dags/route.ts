import { NextResponse } from "next/server";
import { listDags } from "@/lib/dag-workflow";
import { verifyReadAuth } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const { searchParams } = new URL(request.url);
  const swarmId = searchParams.get("swarmId") || "*";
  const res = await listDags(swarmId);
  return NextResponse.json({ ok: true, ...res });
}
