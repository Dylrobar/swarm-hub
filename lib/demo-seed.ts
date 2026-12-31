import { dispatchDag } from "./dag-workflow";
import { recordGatewayUsageEvents } from "./gateway";
import { publishToSwarmQueue } from "./queue";
import { sanitizeId } from "./security";
import { createRemoteAction, storeArtifact, syncSwarmSnapshot } from "./storage";
import { ingestTelemetrySample } from "./telemetry";
import { runOrRecordSandbox } from "./sandboxes";

export async function seedDemoSwarmData(swarmIdRaw = "demo-cloud-swarm") {
  const swarmId = sanitizeId(swarmIdRaw, "demo-cloud-swarm");
  const now = new Date().toISOString();

  const recentMessages = [
    {
      seq: 1,
      agent: "coordinator",
      channel: "main",
      kind: "brief",
      text: "Unified Swarm Hub v0.9.0 active: bridging Vercel Fluid, Agent Swarm (swarm.nodemesh.uk), MCP Bridge, Domain Intel, and NodeMesh C2 Edge.",
      ts: now,
    },
    {
      seq: 2,
      agent: "Reviewer",
      channel: "main",
      kind: "update",
      text: "Connected mcp.nodemesh.uk Streamable HTTP bridge + deepseek-reasoner fallback lane.",
      ts: now,
    },
    {
      seq: 3,
      agent: "intel-worker",
      channel: "intel",
      kind: "done",
      text: "Verified whoxy-lookup, leakix-lookup, and viewdns-lookup bindings via Swarm /mcp-user.",
      ts: now,
    },
  ];

  await syncSwarmSnapshot({
    swarm_id: swarmId,
    idempotency_key: `seed-${swarmId}-${now.slice(0, 13)}`,
    snapshot: {
      title: "Unified NodeMesh Swarm Topology",
      members: [
        {
          name: "coordinator",
          role: "coordinator",
          state: "working",
          model: "google/gemini-2.5-pro",
          workspace_mode: "vercel_fluid",
          channels: ["main", "alerts"],
        },
        {
          name: "Lead",
          role: "orchestrator",
          state: "working",
          model: "moonshotai/kimi-k2-thinking",
          workspace_mode: "cloudflare_container",
          channels: ["main", "remote"],
        },
        {
          name: "Reviewer",
          role: "code_review",
          state: "waiting",
          model: "deepseek/deepseek-reasoner",
          workspace_mode: "mcp_bridge",
          channels: ["main", "intel"],
        },
        {
          name: "Builder",
          role: "builder",
          state: "working",
          model: "anthropic/claude-sonnet-4.6",
          workspace_mode: "firecracker_sandbox",
          channels: ["main"],
        },
      ],
      channels: [
        { name: "main", topic: "Unified orchestration & steering", message_count: 3 },
        { name: "intel", topic: "Domain & MCP bridge scans", message_count: 1 },
        { name: "remote", topic: "Agent Swarm container tasks", message_count: 1 },
      ],
      recent_messages: recentMessages,
      backends: {
        vercel: { name: "vercel", label: "Vercel Fluid", status: "online", detail: "iad1 · 800s max" },
        swarm: { name: "swarm", label: "Agent Swarm", status: "online", detail: "swarm.nodemesh.uk" },
        mcp: { name: "mcp", label: "MCP Bridge", status: "online", detail: "mcp.nodemesh.uk" },
        c2: { name: "c2", label: "C2 Edge", status: "degraded", detail: "c2.nodemesh.uk/edge" },
      },
    },
  });

  const artifactRes = await storeArtifact({
    swarm_id: swarmId,
    uri: `artifact://${swarmId}/unified-topology.md`,
    mime_type: "text/markdown",
    content: `# Unified NodeMesh Swarm Topology\n\n- Hub: \`swarm-v2-cloud-hub.vercel.app\`\n- Agent Swarm: \`swarm.nodemesh.uk\`\n- MCP Bridge: \`mcp.nodemesh.uk/mcp\`\n- Domain Intel: Whoxy + LeakIX + ViewDNS\n- C2 Edge: \`c2.nodemesh.uk/edge/*\`\n`,
    metadata: { seeded: true },
  });

  const actionRes = await createRemoteAction({
    swarm_id: swarmId,
    type: "steer",
    target: "coordinator",
    channel: "main",
    payload: { note: "Seeded control action: verify Flagship policy + C2 tunnel heartbeat" },
    created_by: "demo-seed",
  });

  const dagRes = await dispatchDag({
    swarm_id: swarmId,
    title: "Unified Recon -> Review -> Dispatch Pipeline",
    idempotency_key: `seed-dag-${swarmId}-${now.slice(0, 16)}`,
    nodes: [
      {
        id: "intel_scan",
        backend: "remote",
        depends_on: [],
        task: "Run Whoxy + LeakIX baseline domain recon via Agent Swarm MCP",
      },
      {
        id: "mcp_review",
        backend: "vercel",
        depends_on: ["intel_scan"],
        task: "Synthesize findings with OpenRouter + DeepSeek MCP bridge",
      },
      {
        id: "sandbox_verify",
        backend: "vercel",
        depends_on: ["mcp_review"],
        task: "Verify generated remediation inside isolated Firecracker Sandbox",
      },
    ],
  });

  const sbxRes = await runOrRecordSandbox({
    op: "record",
    mode: "record",
    swarm_id: swarmId,
    sandbox_name: "demo-verifier-sbx",
    runtime: "node24",
    vcpus: 4,
    region: "iad1",
    command: "node --version && npm test",
    status: "completed",
    exit_code: 0,
    stdout: "v22.x\nAll verification assertions passed (demo seed).",
    duration_ms: 420,
  });

  const gwRes = await recordGatewayUsageEvents([
    {
      swarm_id: swarmId,
      model: "google/gemini-2.5-pro",
      role: "coordinator",
      worker: "coordinator",
      input_tokens: 1850,
      output_tokens: 620,
      latency_ms: 910,
    },
    {
      swarm_id: swarmId,
      model: "deepseek/deepseek-r1",
      role: "reviewer",
      worker: "Reviewer",
      input_tokens: 1200,
      output_tokens: 940,
      latency_ms: 1450,
    },
  ]);

  const telRes = await ingestTelemetrySample({
    swarm_id: swarmId,
    host_label: "local-devbox-seed",
    cpu: { cores: 16, load_1m: 3.4, load_pct: 21.3 },
    memory: { total_mb: 15886, used_mb: 6120, free_mb: 9766, free_pct: 61.5, heap_used_mb: 340, heap_limit_mb: 4096, rss_mb: 610 },
    event_loop: { p50_ms: 2.1, p95_ms: 5.8, p99_ms: 11.4 },
    concurrency: {
      uv_threadpool_size: 16,
      max_parallel_workers: 12,
      merge_batch_concurrency: 4,
      max_parallel_verifiers: 4,
    },
  });

  await publishToSwarmQueue({
    topic: "swarm-events",
    event_type: "swarm.demo_seeded",
    swarm_id: swarmId,
    payload: { dag_id: dagRes.dag_id, artifact_id: artifactRes.artifact.id },
  });

  return {
    swarm_id: swarmId,
    messages: recentMessages.length,
    artifacts: 1,
    dag_id: dagRes.dag_id,
    action_id: actionRes.id,
    sandbox_id: sbxRes.sandbox.id,
    gateway_events: gwRes.length,
    telemetry_id: telRes.sample.id,
  };
}
