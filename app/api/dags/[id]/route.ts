import { NextResponse } from "next/server";
import { getDagById } from "@/lib/dag-workflow";
import { verifyReadAuth } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const { id } = await context.params;
  const dag = await getDagById(decodeURIComponent(id));
  if (!dag) {
    return NextResponse.json({ ok: false, error: "DAG not found." }, { status: 404 });
  }
  return NextResponse.json({
    ok: true,
    dag_id: dag.dag_id,
    workflow_run_id: dag.workflow_run_id,
    status: dag.status,
    workflow_mode: dag.workflow_mode,
    dag,
  });
}
