import { NextResponse } from "next/server";
import { dispatchDag } from "@/lib/dag-workflow";
import { verifyWriteAuth } from "@/lib/security";
import type { DagNodeInput } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const nodes = Array.isArray(body.nodes) ? (body.nodes as DagNodeInput[]) : [];
    const res = await dispatchDag({
      swarm_id: typeof body.swarm_id === "string" ? body.swarm_id : "default",
      dag_id: typeof body.dag_id === "string" ? body.dag_id : undefined,
      idempotency_key:
        typeof body.idempotency_key === "string" ? body.idempotency_key : undefined,
      title: typeof body.title === "string" ? body.title : undefined,
      nodes,
      start_workflow: body.start_workflow !== false,
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
