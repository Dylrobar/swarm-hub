import { NextResponse } from "next/server";
import { getAgentSwarmConfigStatus } from "@/lib/agent-swarm-client";
import { getPostgresHealthSummary, isPostgresConfigured } from "@/lib/db";
import { getFlagshipAppId, getFlagshipWorkerUrl, isFlagshipConfigured } from "@/lib/flagship";
import { isGatewayAuthConfigured } from "@/lib/gateway";
import { getMcpBridgeUrl } from "@/lib/integrations";
import { getMem0Status } from "@/lib/mem0";
import { getQueueStatus } from "@/lib/queue";
import { isSandboxApiConfigured } from "@/lib/sandboxes";
import { getAuthStatus } from "@/lib/security";
import { getHubCounts, getStorageMode, HUB_VERSION, isBlobConfigured } from "@/lib/storage";
import { getVercelPlanLimits } from "@/lib/telemetry";
import { getActiveWorkflowMode, getWorkflowCapabilities } from "@/lib/workflow-bridge";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = getAuthStatus();
  const [pg, counts] = await Promise.all([
    getPostgresHealthSummary(),
    getHubCounts(),
  ]);

  const workflow = getWorkflowCapabilities();
  const queue = getQueueStatus();
  const mem0 = getMem0Status();
  const swarm = getAgentSwarmConfigStatus();

  return NextResponse.json({
    ok: true,
    service: "swarm-v2-vercel-hub",
    version: HUB_VERSION,
    status: "healthy",
    plan_profile: getVercelPlanLimits(),
    runtime_limits: getVercelPlanLimits(),
    storage_mode: getStorageMode(),
    postgres_configured: isPostgresConfigured(),
    postgres: pg,
    blob_configured: isBlobConfigured(),
    workflow_mode: getActiveWorkflowMode(),
    workflows: workflow,
    queues: queue,
    mem0,
    agent_swarm: swarm,
    mcp_bridge: {
      url: getMcpBridgeUrl(),
      direct_token: Boolean((process.env.MCP_BRIDGE_TOKEN || process.env.SWARM_BRIDGE_MCP_AUTH || "").trim()),
      swarm_delegation: swarm.configured,
    },
    c2_edge: {
      edge_url: "https://c2.nodemesh.uk/edge/health",
      origin_url: "https://c2.nodemesh.uk",
      tunnel_id: "e4e121e8-eee9-4321-adf0-bfe54501334f",
    },
    domain_intel: {
      tools: ["whoxy-lookup", "leakix-lookup", "viewdns-lookup"],
      mode: swarm.configured ? "swarm_mcp" : "unconfigured",
    },
    auth_mode: auth.auth_mode,
    auth_required: auth.auth_required,
    region: process.env.VERCEL_REGION || "iad1",
    flagship: {
      configured: isFlagshipConfigured(),
      app_id: getFlagshipAppId(),
      worker_url: getFlagshipWorkerUrl(),
    },
    features: {
      sandbox_api_configured: isSandboxApiConfigured(),
      gateway_auth_configured: isGatewayAuthConfigured(),
      mem0_configured: mem0.configured,
      agent_swarm_configured: swarm.configured,
      vercel_workflows: workflow.workflow_runtime_enabled,
      vercel_queues: queue.configured,
      mcp_bridge: true,
      domain_intel: true,
      c2_edge: true,
      signalwatch_bridge: true,
    },
    counts,
    timestamp: new Date().toISOString(),
  });
}
