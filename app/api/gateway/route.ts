import { NextResponse } from "next/server";
import {
  getGatewayOverview,
  recordGatewayUsageEvents,
  resolveGatewayRouteLocal,
  updateGatewayPolicy,
  type GatewayEventInput,
} from "@/lib/gateway";
import { verifyReadAuth, verifyWriteAuth } from "@/lib/security";
import type { GatewayRoutingPolicy } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = verifyReadAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  const { searchParams } = new URL(request.url);
  const swarmId = searchParams.get("swarmId") || "*";
  const provider = searchParams.get("provider") || "";
  const search = searchParams.get("search") || "";
  const limit = Number(searchParams.get("limit") || 200);
  const refresh = searchParams.get("refresh") === "1";

  const overview = await getGatewayOverview({ swarmId, provider, search, limit, refresh });
  return NextResponse.json({ ok: true, ...overview });
}

export async function POST(request: Request) {
  const auth = verifyWriteAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status || 401 });
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const action = String(body.action || "resolve_route");

    if (action === "update_policy") {
      const patch =
        body.policy && typeof body.policy === "object"
          ? (body.policy as Partial<GatewayRoutingPolicy>)
          : (body as Partial<GatewayRoutingPolicy>);
      const policy = await updateGatewayPolicy(patch);
      return NextResponse.json({ ok: true, policy });
    }

    if (action === "record_events") {
      const eventsInput = Array.isArray(body.events)
        ? (body.events as GatewayEventInput[])
        : [body as unknown as GatewayEventInput];
      const recorded = await recordGatewayUsageEvents(eventsInput);
      return NextResponse.json({ ok: true, recorded_count: recorded.length, events: recorded });
    }

    const overview = await getGatewayOverview({ limit: 50 });
    const role = typeof body.role === "string" ? body.role : "coder";
    const exhausted = Array.isArray(body.exhausted_models)
      ? body.exhausted_models.map(String)
      : [];
    const route = resolveGatewayRouteLocal(overview.policy, role, exhausted);
    return NextResponse.json({ ok: true, route, policy: overview.policy });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
