import { NextResponse } from "next/server";
import { evaluateFlagshipFromEdge } from "@/lib/flagship";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const { searchParams } = new URL(request.url);
  const context: Record<string, unknown> = {};
  for (const [k, v] of searchParams.entries()) {
    const num = Number(v);
    context[k] = v !== "" && !Number.isNaN(num) && /^-?\d+(\.\d+)?$/.test(v) ? num : v;
  }

  const evalRes = await evaluateFlagshipFromEdge(context);
  return NextResponse.json(evalRes);
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const context =
    body.context && typeof body.context === "object"
      ? (body.context as Record<string, unknown>)
      : body;
  const evalRes = await evaluateFlagshipFromEdge(context);
  return NextResponse.json(evalRes);
}
