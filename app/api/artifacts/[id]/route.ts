import { NextResponse } from "next/server";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";
import { deleteArtifactById, getArtifactById } from "@/lib/storage";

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
  const res = await getArtifactById(decodeURIComponent(id));
  if (!res) {
    return NextResponse.json({ ok: false, error: "Artifact not found." }, { status: 404 });
  }
  return NextResponse.json({ ok: true, ...res });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const { id } = await context.params;
  const deleted = await deleteArtifactById(decodeURIComponent(id));
  if (!deleted) {
    return NextResponse.json({ ok: false, error: "Artifact not found." }, { status: 404 });
  }
  return NextResponse.json({ ok: true, deleted: true });
}
