"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AgentSwarmAgentSummary,
  AgentSwarmMcpServerSummary,
  AgentSwarmTaskSummary,
  DurableDagRecord,
  GatewayLedgerSummary,
  GatewayModelInfo,
  GatewayRoutingPolicy,
  Mem0MemoryRecord,
  QueueEventRecord,
  RemoteAction,
  SandboxRunRecord,
  StoredArtifactMeta,
  SwarmSnapshot,
  TelemetrySample,
} from "@/lib/types";
import type { FlagshipEvalResponse } from "@/lib/flagship";
import {
  C2EdgePanel,
  DomainIntelPanel,
  McpBridgePanel,
  ProjectsPipelinesPanel,
  type C2OverviewState,
  type DomainIntelOverviewState,
  type McpOverviewState,
  type ProjectsOverviewState,
} from "./UnifiedPanels";

interface CommandCenterProps {
  initialAuthMode: string;
  initialAuthRequired: boolean;
  version: string;
}

type HubTabId =
  | "overview"
  | "agent_swarm"
  | "mcp_bridge"
  | "domain_intel"
  | "c2_edge"
  | "projects"
  | "board"
  | "dags"
  | "sandboxes"
  | "gateway"
  | "telemetry"
  | "flagship"
  | "memory"
  | "artifacts"
  | "connect";

interface HealthResponse {
  ok: boolean;
  version: string;
  status: string;
  storage_mode: string;
  workflow_mode: string;
  auth_mode: string;
  auth_required: boolean;
  region: string;
  postgres?: { ok?: boolean; counts?: Record<string, number> };
  agent_swarm?: { configured: boolean; endpoint_host: string | null };
  mcp_bridge?: { url: string; direct_token: boolean; swarm_delegation: boolean };
  c2_edge?: { edge_url: string; origin_url: string; tunnel_id: string };
  flagship?: { configured: boolean; app_id: string; worker_url: string };
  features?: Record<string, boolean>;
  counts?: {
    swarms: number;
    artifacts: number;
    dags: number;
    active_dags: number;
    pending_actions: number;
    sandboxes: number;
    gateway_events: number;
    telemetry_samples: number;
  };
}

interface AgentSwarmOverviewResponse {
  ok: boolean;
  agent_swarm: { configured: boolean; endpoint_host: string | null };
  agents: AgentSwarmAgentSummary[];
  mcp_servers: AgentSwarmMcpServerSummary[];
  recent_tasks: AgentSwarmTaskSummary[];
  workflows: Array<Record<string, unknown>>;
  schedules: Array<Record<string, unknown>>;
  skills: Array<Record<string, unknown>>;
  scripts: Array<Record<string, unknown>>;
  repos: Array<Record<string, unknown>>;
  note?: string | null;
}

const TOKEN_STORAGE_KEY = "swarm_v2_hub_bearer_token";

function badgeClass(status: string): string {
  const s = (status || "").toLowerCase();
  if (
    s === "online" ||
    s === "ok" ||
    s === "healthy" ||
    s === "completed" ||
    s === "done" ||
    s === "acked" ||
    s === "working" ||
    s === "idle" ||
    s === "busy"
  ) {
    return "pill pill-ok";
  }
  if (
    s === "running" ||
    s === "waiting" ||
    s === "pending" ||
    s === "degraded" ||
    s === "edge_only" ||
    s === "dispatched" ||
    s === "fallback"
  ) {
    return "pill pill-warn";
  }
  if (
    s === "failed" ||
    s === "blocked" ||
    s === "blocked_upstream" ||
    s === "tunnel_offline" ||
    s === "error" ||
    s === "offline"
  ) {
    return "pill pill-danger";
  }
  return "pill";
}

export default function CommandCenter({
  initialAuthMode,
  initialAuthRequired,
  version,
}: CommandCenterProps) {
  const [activeTab, setActiveTab] = useState<HubTabId>("overview");
  const [swarmId, setSwarmId] = useState("default");
  const [availableSwarms, setAvailableSwarms] = useState<string[]>(["default"]);
  const [tokenInput, setTokenInput] = useState("");
  const [appliedToken, setAppliedToken] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<{ text: string; isError?: boolean } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);

  // State buckets
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [snapshot, setSnapshot] = useState<SwarmSnapshot | null>(null);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const [actions, setActions] = useState<RemoteAction[]>([]);
  const [artifacts, setArtifacts] = useState<StoredArtifactMeta[]>([]);
  const [selectedArtifact, setSelectedArtifact] = useState<{
    meta: StoredArtifactMeta;
    content: string;
  } | null>(null);
  const [dags, setDags] = useState<DurableDagRecord[]>([]);
  const [selectedDagId, setSelectedDagId] = useState<string>("");
  const [sandboxes, setSandboxes] = useState<SandboxRunRecord[]>([]);
  const [sandboxApiConfigured, setSandboxApiConfigured] = useState(false);
  const [gatewayData, setGatewayData] = useState<{
    source: string;
    models: GatewayModelInfo[];
    models_total: number;
    policy: GatewayRoutingPolicy;
    ledger: GatewayLedgerSummary;
  } | null>(null);
  const [telemetryData, setTelemetryData] = useState<{
    latest: TelemetrySample | null;
    history: TelemetrySample[];
    runtime_info: Record<string, unknown>;
  } | null>(null);
  const [flagship, setFlagship] = useState<FlagshipEvalResponse | null>(null);
  const [memories, setMemories] = useState<Mem0MemoryRecord[]>([]);
  const [memConfigured, setMemConfigured] = useState(false);
  const [agentSwarm, setAgentSwarm] = useState<AgentSwarmOverviewResponse | null>(null);
  const [selectedSwarmTask, setSelectedSwarmTask] = useState<Record<string, unknown> | null>(null);
  const [queueEvents, setQueueEvents] = useState<QueueEventRecord[]>([]);
  const [mcpBridge, setMcpBridge] = useState<McpOverviewState | null>(null);
  const [domainIntel, setDomainIntel] = useState<DomainIntelOverviewState | null>(null);
  const [c2Edge, setC2Edge] = useState<C2OverviewState | null>(null);
  const [projects, setProjects] = useState<ProjectsOverviewState | null>(null);

  // Interactive form states
  const [steerTarget, setSteerTarget] = useState("coordinator");
  const [steerType, setSteerType] = useState("steer");
  const [steerNote, setSteerNote] = useState("");
  const [dagTitle, setDagTitle] = useState("Full Stack Swarm Dispatch");
  const [dagNodesJson, setDagNodesJson] = useState(
    JSON.stringify(
      [
        { id: "plan", backend: "remote", depends_on: [], task: "Analyze repo & plan tasks" },
        { id: "verify", backend: "vercel", depends_on: ["plan"], task: "Verify tests in sandbox" },
      ],
      null,
      2,
    ),
  );
  const [sbxCmd, setSbxCmd] = useState("node -e \"console.log(process.version, process.arch)\"");
  const [sbxRuntime, setSbxRuntime] = useState("node24");
  const [sbxVcpus, setSbxVcpus] = useState(4);
  const [sbxRegion, setSbxRegion] = useState("iad1");
  const [sbxMode, setSbxMode] = useState("auto");

  const [swarmTaskText, setSwarmTaskText] = useState("");
  const [swarmTaskAgentId, setSwarmTaskAgentId] = useState("");
  const [gwSearch, setGwSearch] = useState("");
  const [gwProvider, setGwProvider] = useState("all");
  const [gwRole, setGwRole] = useState("coder");
  const [gwRouteResult, setGwRouteResult] = useState<Record<string, unknown> | null>(null);

  const [memQuery, setMemQuery] = useState("");
  const [memUser, setMemUser] = useState("default");
  const [newMemoryText, setNewMemoryText] = useState("");

  const [artUri, setArtUri] = useState("artifact://default/note.md");
  const [artContent, setArtContent] = useState("# Swarm Checkpoint\nStatus: active\n");
  const [qTopic, setQTopic] = useState("swarm-events");
  const [qEventType, setQEventType] = useState("swarm.manual_ping");
  const [qPayloadJson, setQPayloadJson] = useState('{"source":"command-center"}');

  const notify = useCallback((text: string, isError = false) => {
    setStatusNotice({ text, isError });
  }, []);

  useEffect(() => {
    try {
      const saved = window.sessionStorage.getItem(TOKEN_STORAGE_KEY) || "";
      if (saved) {
        setTokenInput(saved);
        setAppliedToken(saved);
      }
    } catch {
      // ignore sessionStorage restrictions
    }
  }, []);

  const apiFetch = useCallback(
    async <T = Record<string, unknown>>(path: string, init: RequestInit = {}): Promise<T> => {
      const headers = new Headers(init.headers);
      if (appliedToken) {
        headers.set("Authorization", `Bearer ${appliedToken}`);
      }
      if (init.body && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
      }
      const resp = await fetch(path, {
        ...init,
        headers,
        cache: "no-store",
      });
      const json = (await resp.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
      if (resp.status === 401) {
        setAuthError(json.error || "Bearer token required.");
        throw new Error(json.error || "Unauthorized (enter SWARM_V2_HUB_SECRET Bearer token).");
      }
      setAuthError(null);
      if (!resp.ok) {
        throw new Error(json.error || `Request failed (${resp.status})`);
      }
      return json;
    },
    [appliedToken],
  );

  const loadHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as HealthResponse;
        setHealth(data);
      }
    } catch {
      // ignore
    }
  }, []);

  const refreshActiveData = useCallback(
    async (tab = activeTab) => {
      setBusy(true);
      try {
        await loadHealth();

        if (initialAuthRequired && !appliedToken) {
          return;
        }

        const corePromises: Promise<void>[] = [
          apiFetch<{
            snapshot: SwarmSnapshot | null;
            synced_at: string | null;
            available_swarms: string[];
          }>(`/api/hub/snapshot?swarmId=${encodeURIComponent(swarmId)}`).then((r) => {
            setSnapshot(r.snapshot);
            setSyncedAt(r.synced_at);
            if (Array.isArray(r.available_swarms) && r.available_swarms.length > 0) {
              setAvailableSwarms(Array.from(new Set(["default", ...r.available_swarms])));
            }
          }),
          apiFetch<{ actions: RemoteAction[] }>(
            `/api/actions?swarmId=${encodeURIComponent(swarmId)}&status=all&limit=100`,
          ).then((r) => setActions(r.actions || [])),
        ];

        if (tab === "overview" || tab === "dags") {
          corePromises.push(
            apiFetch<{ dags: DurableDagRecord[] }>(
              `/api/dags?swarmId=${encodeURIComponent(swarmId)}`,
            ).then((r) => {
              setDags(r.dags || []);
              if (!selectedDagId && r.dags && r.dags[0]) {
                setSelectedDagId(r.dags[0].dag_id);
              }
            }),
          );
        }
        if (tab === "overview" || tab === "agent_swarm") {
          corePromises.push(
            apiFetch<AgentSwarmOverviewResponse>("/api/agent-swarm").then((r) =>
              setAgentSwarm(r),
            ),
          );
        }
        if (tab === "overview" || tab === "mcp_bridge") {
          corePromises.push(
            apiFetch<McpOverviewState & { ok: boolean }>("/api/mcp-bridge").then((r) =>
              setMcpBridge(r),
            ),
          );
        }
        if (tab === "overview" || tab === "domain_intel") {
          corePromises.push(
            apiFetch<DomainIntelOverviewState & { ok: boolean }>("/api/domain-intel").then((r) =>
              setDomainIntel(r),
            ),
          );
        }
        if (tab === "overview" || tab === "c2_edge") {
          corePromises.push(
            apiFetch<C2OverviewState & { ok: boolean }>("/api/c2-edge").then((r) =>
              setC2Edge(r),
            ),
          );
        }
        if (tab === "overview" || tab === "projects") {
          corePromises.push(
            apiFetch<ProjectsOverviewState & { ok: boolean }>("/api/projects").then((r) =>
              setProjects(r),
            ),
          );
        }
        if (tab === "sandboxes") {
          corePromises.push(
            apiFetch<{
              sandboxes: SandboxRunRecord[];
              sandbox_api_configured: boolean;
            }>(`/api/sandboxes?swarmId=${encodeURIComponent(swarmId)}&limit=50`).then((r) => {
              setSandboxes(r.sandboxes || []);
              setSandboxApiConfigured(Boolean(r.sandbox_api_configured));
            }),
          );
        }
        if (tab === "gateway") {
          corePromises.push(
            apiFetch<{
              source: string;
              models: GatewayModelInfo[];
              models_total: number;
              policy: GatewayRoutingPolicy;
              ledger: GatewayLedgerSummary;
            }>(
              `/api/gateway?swarmId=${encodeURIComponent(swarmId)}&provider=${encodeURIComponent(
                gwProvider,
              )}&search=${encodeURIComponent(gwSearch)}&limit=150`,
            ).then((r) => setGatewayData(r)),
          );
        }
        if (tab === "telemetry") {
          corePromises.push(
            apiFetch<{
              latest: TelemetrySample | null;
              history: TelemetrySample[];
              runtime_info: Record<string, unknown>;
            }>(`/api/telemetry?swarmId=${encodeURIComponent(swarmId)}&limit=30`).then((r) =>
              setTelemetryData(r),
            ),
          );
        }
        if (tab === "flagship") {
          corePromises.push(
            apiFetch<FlagshipEvalResponse>("/api/flagship").then((r) => setFlagship(r)),
          );
        }
        if (tab === "memory") {
          corePromises.push(
            apiFetch<{ configured: boolean; memories: Mem0MemoryRecord[] }>(
              `/api/memory?query=${encodeURIComponent(memQuery)}&user_id=${encodeURIComponent(
                memUser,
              )}&limit=30`,
            ).then((r) => {
              setMemConfigured(Boolean(r.configured));
              setMemories(r.memories || []);
            }),
          );
        }
        if (tab === "artifacts") {
          corePromises.push(
            apiFetch<{ artifacts: StoredArtifactMeta[] }>(
              `/api/artifacts?swarmId=${encodeURIComponent(swarmId)}&limit=80`,
            ).then((r) => setArtifacts(r.artifacts || [])),
            apiFetch<{ events: QueueEventRecord[] }>("/api/queues/publish?limit=40").then((r) =>
              setQueueEvents(r.events || []),
            ),
          );
        }

        await Promise.allSettled(corePromises);
      } finally {
        setBusy(false);
      }
    },
    [
      activeTab,
      apiFetch,
      appliedToken,
      gwProvider,
      gwSearch,
      initialAuthRequired,
      loadHealth,
      memQuery,
      memUser,
      selectedDagId,
      swarmId,
    ],
  );

  useEffect(() => {
    void refreshActiveData(activeTab);
  }, [activeTab, appliedToken, swarmId, refreshActiveData]);

  function applyBearerToken(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = tokenInput.trim();
    setAppliedToken(trimmed);
    setAuthError(null);
    try {
      if (trimmed) {
        window.sessionStorage.setItem(TOKEN_STORAGE_KEY, trimmed);
      } else {
        window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
      }
    } catch {
      // ignore
    }
    notify(trimmed ? "Bearer token applied." : "Cleared Bearer token.");
  }

  async function handleSeedDemo() {
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; seeded: Record<string, unknown> }>(
        "/api/demo/seed",
        {
          method: "POST",
          body: JSON.stringify({ swarm_id: swarmId }),
        },
      );
      notify(`Seeded demo swarm topology (${String(res.seeded?.dag_id || "ready")}).`);
      await refreshActiveData(activeTab);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncRemoteSwarm() {
    setBusy(true);
    try {
      const res = await apiFetch<{ agents_count: number; tasks_count: number; swarm_id: string }>(
        "/api/agent-swarm",
        {
          method: "POST",
          body: JSON.stringify({ op: "sync", swarm_id: "remote-agent-swarm" }),
        },
      );
      notify(
        `Synced ${res.agents_count} remote agents & ${res.tasks_count} tasks to '${res.swarm_id}'.`,
      );
      await refreshActiveData(activeTab);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  }

  const activeDag = useMemo(
    () => dags.find((d) => d.dag_id === selectedDagId) || dags[0] || null,
    [dags, selectedDagId],
  );

  const tabs: Array<{ id: HubTabId; label: string; badge?: string | number }> = [
    { id: "overview", label: "Overview" },
    { id: "agent_swarm", label: "Agent Swarm", badge: agentSwarm?.agents.length || undefined },
    { id: "mcp_bridge", label: "MCP Bridge", badge: mcpBridge?.health.reachable ? "OK" : undefined },
    { id: "domain_intel", label: "Domain Intel", badge: domainIntel?.runs.length || undefined },
    {
      id: "c2_edge",
      label: "C2 Edge",
      badge: c2Edge ? `${c2Edge.summary.online}/${c2Edge.summary.total}` : undefined,
    },
    {
      id: "projects",
      label: "Projects & Pipelines",
      badge: projects?.connections.length || undefined,
    },
    { id: "board", label: "Board & Steer", badge: actions.filter((a) => a.status === "pending").length || undefined },
    { id: "dags", label: "Workflows & DAGs", badge: dags.length || undefined },
    { id: "sandboxes", label: "Sandboxes", badge: sandboxes.length || undefined },
    { id: "gateway", label: "AI Gateway" },
    { id: "telemetry", label: "Telemetry" },
    { id: "flagship", label: "Flagship Edge" },
    { id: "memory", label: "Mem0 Memory" },
    { id: "artifacts", label: "Artifacts & Queues" },
    { id: "connect", label: "Connect & API" },
  ];

  const authBlocked = (initialAuthRequired || health?.auth_required) && !appliedToken;

  return (
    <div className="hub-shell">
      <header className="hub-sticky">
        <div className="hub-bar">
          <div className="hub-brand">
            <div>
              <div className="hub-title">Swarm v2 Unified Cloud Hub</div>
              <div className="hub-subtitle">
                v{health?.version || version} · {health?.storage_mode || "checking"} ·{" "}
                {health?.workflow_mode || "vercel_workflow"} · region {health?.region || "iad1"}
              </div>
            </div>
          </div>

          <div className="hub-controls">
            <form
              onSubmit={applyBearerToken}
              style={{ display: "flex", alignItems: "center", gap: "0.4rem", flexWrap: "wrap" }}
            >
              <label className="sr-only" htmlFor="hub-bearer-token">
                SWARM_V2_HUB_SECRET Bearer Token
              </label>
              <input
                id="hub-bearer-token"
                type="password"
                className="hub-input hub-input-sm"
                placeholder={
                  authBlocked ? "Enter SWARM_V2_HUB_SECRET…" : "Bearer token active (optional update)"
                }
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
              />
              <button type="submit" className="hub-btn hub-btn-primary">
                Apply Token
              </button>
            </form>

            <label className="sr-only" htmlFor="hub-swarm-select">
              Select Swarm Scope
            </label>
            <select
              id="hub-swarm-select"
              className="hub-select"
              style={{ width: "auto" }}
              value={swarmId}
              onChange={(e) => setSwarmId(e.target.value)}
            >
              {availableSwarms.map((id) => (
                <option key={id} value={id}>
                  swarm: {id}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="hub-btn"
              onClick={() => void refreshActiveData(activeTab)}
              disabled={busy}
            >
              {busy ? "Syncing…" : "Refresh"}
            </button>
          </div>
        </div>

        <div className="backend-strip">
          <span className={badgeClass(health?.ok ? "online" : "degraded")}>
            Hub {health?.status || "loading"}
          </span>
          <span className={badgeClass(health?.postgres?.ok ? "online" : "warn")}>
            Neon Postgres {health?.postgres?.ok ? "ready" : health?.storage_mode || "check"}
          </span>
          <span className={badgeClass(health?.agent_swarm?.configured ? "online" : "offline")}>
            Swarm {health?.agent_swarm?.endpoint_host || "swarm.nodemesh.uk"}
          </span>
          <span className={badgeClass(mcpBridge?.health.reachable ? "online" : "degraded")}>
            MCP Bridge {mcpBridge?.health.reachable ? "online" : "mcp.nodemesh.uk"}
          </span>
          <span className={badgeClass(health?.flagship?.configured ? "online" : "warn")}>
            Flagship Edge
          </span>
          <span className={badgeClass(c2Edge?.summary.tunnel_offline ? "degraded" : "online")}>
            C2 Edge {c2Edge ? `${c2Edge.summary.online}/${c2Edge.summary.total} up` : "c2.nodemesh.uk/edge"}
          </span>
        </div>

        <nav className="tabs-bar" role="tablist" aria-label="Hub Workspace Tabs">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={activeTab === t.id}
              aria-controls="hub-tabpanel"
              className="tab-btn"
              onClick={() => setActiveTab(t.id)}
            >
              <span>{t.label}</span>
              {t.badge !== undefined && <span className="tab-badge">{t.badge}</span>}
            </button>
          ))}
        </nav>
      </header>

      <main className="hub-main">
        {statusNotice && (
          <div
            role="status"
            aria-live="polite"
            className={statusNotice.isError ? "banner banner-danger" : "banner"}
          >
            {statusNotice.text}
          </div>
        )}

        {(authBlocked || authError) && (
          <div className="banner banner-warn">
            <strong>Authentication required:</strong>{" "}
            {authError ||
              `Auth mode is '${initialAuthMode}'. Paste SWARM_V2_HUB_SECRET into the Bearer token field above to unlock all Swarm, MCP Bridge, Domain Intel, C2 Edge, and Vercel backend actions.`}
          </div>
        )}

        <section
          id="hub-tabpanel"
          role="tabpanel"
          aria-labelledby={`tab-${activeTab}`}
          style={{ display: "flex", flexDirection: "column", gap: "1rem" }}
        >
          {activeTab === "overview" && (
            <>
              <div className="kpi-grid">
                <div className="kpi-card">
                  <div className="kpi-label">Swarm Control Plane</div>
                  <div className="kpi-value">{agentSwarm?.agents.length ?? "—"} Agents</div>
                  <div className="kpi-sub">
                    {agentSwarm?.recent_tasks.length ?? 0} recent tasks · swarm.nodemesh.uk
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">MCP Bridge</div>
                  <div className="kpi-value">
                    {mcpBridge?.health.reachable ? "Online" : "Pending"}
                  </div>
                  <div className="kpi-sub">
                    {mcpBridge?.catalog.length ?? 4} OpenRouter/DeepSeek tools
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Domain Intel</div>
                  <div className="kpi-value">{domainIntel?.runs.length ?? 0} Runs</div>
                  <div className="kpi-sub">Whoxy · LeakIX · ViewDNS</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">C2 Edge Mesh</div>
                  <div className="kpi-value">
                    {c2Edge ? `${c2Edge.summary.online}/${c2Edge.summary.total}` : "—"}
                  </div>
                  <div className="kpi-sub">c2.nodemesh.uk/edge/* + tunnel watch</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Durable DAGs</div>
                  <div className="kpi-value">{health?.counts?.dags ?? dags.length}</div>
                  <div className="kpi-sub">{health?.counts?.active_dags ?? 0} active workflows</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Pending Actions & Artifacts</div>
                  <div className="kpi-value">
                    {health?.counts?.pending_actions ?? 0} / {health?.counts?.artifacts ?? 0}
                  </div>
                  <div className="kpi-sub">Storage: {health?.storage_mode || "checking"}</div>
                </div>
              </div>

              <div className="card">
                <h2 className="card-title">Unified Quick Actions</h2>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "0.55rem" }}>
                  <button
                    type="button"
                    className="hub-btn hub-btn-primary"
                    onClick={() => void handleSyncRemoteSwarm()}
                    disabled={busy || authBlocked}
                  >
                    Sync Agent Swarm Snapshot
                  </button>
                  <button
                    type="button"
                    className="hub-btn"
                    onClick={() => void handleSeedDemo()}
                    disabled={busy || authBlocked}
                  >
                    Seed Demo Swarm & DAG
                  </button>
                  <button
                    type="button"
                    className="hub-btn"
                    onClick={() => setActiveTab("mcp_bridge")}
                  >
                    Open MCP Bridge
                  </button>
                  <button
                    type="button"
                    className="hub-btn"
                    onClick={() => setActiveTab("domain_intel")}
                  >
                    Run Domain Intel
                  </button>
                  <button
                    type="button"
                    className="hub-btn"
                    onClick={() => setActiveTab("c2_edge")}
                  >
                    Inspect C2 Edge
                  </button>
                  <button
                    type="button"
                    className="hub-btn"
                    onClick={() => setActiveTab("projects")}
                  >
                    Connected Projects & Pipelines
                  </button>
                </div>
              </div>

              <div className="board-layout">
                <div className="card">
                  <h2 className="card-title">
                    <span>Synced Swarm Members ({snapshot?.members?.length || 0})</span>
                    <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                      {syncedAt ? `Synced ${new Date(syncedAt).toLocaleString()}` : "Not synced yet"}
                    </span>
                  </h2>
                  {(snapshot?.members || []).map((m, idx) => (
                    <div key={`${m.name}-${idx}`} className="row-item">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong>{m.name}</strong>
                        <span className={badgeClass(m.state)}>{m.state}</span>
                      </div>
                      <div style={{ fontSize: "0.76rem", color: "var(--text-muted)", marginTop: "0.2rem" }}>
                        {m.role || "worker"} · {m.model || "default"} · {m.workspace_mode || "inherit"}
                      </div>
                    </div>
                  ))}
                  {(!snapshot?.members || snapshot.members.length === 0) && (
                    <div className="empty-hero">
                      Click &ldquo;Sync Agent Swarm Snapshot&rdquo; or &ldquo;Seed Demo Swarm & DAG&rdquo;
                      above to populate live members.
                    </div>
                  )}
                </div>

                <div className="card">
                  <h2 className="card-title">Connected Ecosystem Overview</h2>
                  {(projects?.connections || []).map((c) => (
                    <div key={c.id} className="row-item">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong>{c.name}</strong>
                        <span className={badgeClass(c.status)}>{c.status}</span>
                      </div>
                      <div style={{ fontSize: "0.76rem", color: "var(--text-muted)", marginTop: "0.2rem" }}>
                        {c.kind} · {c.url}
                      </div>
                    </div>
                  ))}
                  {(!projects?.connections || projects.connections.length === 0) && (
                    <div className="empty-hero">
                      Apply your Bearer token to inspect live connected repos, Workers, and C2 endpoints.
                    </div>
                  )}
                </div>
              </div>
            </>
          )}

          {activeTab === "agent_swarm" && (
            <>
              <div className="board-layout">
                <form
                  className="card"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setBusy(true);
                    try {
                      await apiFetch("/api/agent-swarm", {
                        method: "POST",
                        body: JSON.stringify({
                          op: "send_task",
                          task: swarmTaskText,
                          agentId: swarmTaskAgentId || undefined,
                        }),
                      });
                      notify("Dispatched task to Agent Swarm.");
                      setSwarmTaskText("");
                      await refreshActiveData("agent_swarm");
                    } catch (err) {
                      notify(err instanceof Error ? err.message : String(err), true);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <h2 className="card-title">
                    <span>Dispatch Task to Agent Swarm (swarm.nodemesh.uk)</span>
                    <button
                      type="button"
                      className="hub-btn"
                      onClick={() => void handleSyncRemoteSwarm()}
                      disabled={busy}
                    >
                      Sync to Hub
                    </button>
                  </h2>
                  <div style={{ display: "grid", gap: "0.65rem" }}>
                    <div>
                      <label className="field-label" htmlFor="swarm-agent-select">
                        Target Agent (or Lead auto-route)
                      </label>
                      <select
                        id="swarm-agent-select"
                        className="hub-select"
                        value={swarmTaskAgentId}
                        onChange={(e) => setSwarmTaskAgentId(e.target.value)}
                      >
                        <option value="">Auto-route via Lead Coordinator (/mcp-user)</option>
                        {(agentSwarm?.agents || []).map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} ({a.role} · {a.status})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="field-label" htmlFor="swarm-task-prompt">
                        Task Instructions
                      </label>
                      <textarea
                        id="swarm-task-prompt"
                        className="hub-textarea"
                        rows={3}
                        value={swarmTaskText}
                        onChange={(e) => setSwarmTaskText(e.target.value)}
                        placeholder="Describe task for Lead/Builder/Reviewer/Researcher…"
                        required
                      />
                    </div>
                    <button type="submit" className="hub-btn hub-btn-primary" disabled={busy}>
                      Send Task to Swarm
                    </button>
                  </div>
                </form>

                <div className="card">
                  <h2 className="card-title">Selected Swarm Task Details</h2>
                  {selectedSwarmTask ? (
                    <pre className="code-block" style={{ maxHeight: "260px", overflowY: "auto" }}>
                      {JSON.stringify(selectedSwarmTask, null, 2)}
                    </pre>
                  ) : (
                    <div className="empty-hero">
                      Select any task below to inspect full agent output, progress, or cost.
                    </div>
                  )}
                </div>
              </div>

              <div className="card">
                <h2 className="card-title">
                  <span>Swarm Agents ({agentSwarm?.agents.length || 0})</span>
                  <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                    {agentSwarm?.skills.length || 0} skills · {agentSwarm?.scripts.length || 0} scripts ·{" "}
                    {agentSwarm?.workflows.length || 0} workflows
                  </span>
                </h2>
                <div className="table-wrap" role="region" aria-label="Agent Swarm Roster" tabIndex={0}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Role</th>
                        <th>Status</th>
                        <th>Provider / Model</th>
                        <th>Capacity</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(agentSwarm?.agents || []).map((a) => (
                        <tr key={a.id}>
                          <td><strong>{a.name}</strong></td>
                          <td>{a.role}</td>
                          <td><span className={badgeClass(a.status)}>{a.status}</span></td>
                          <td>{a.provider || "—"} / {a.model || "default"}</td>
                          <td>
                            {a.capacity
                              ? `${a.capacity.current}/${a.capacity.max} (${a.capacity.available} free)`
                              : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="card">
                <h2 className="card-title">Recent Agent Swarm Tasks</h2>
                <div className="table-wrap" role="region" aria-label="Recent Agent Swarm Tasks" tabIndex={0}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Status</th>
                        <th>Task</th>
                        <th>Cost</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(agentSwarm?.recent_tasks || []).map((t) => (
                        <tr key={t.id}>
                          <td><span className={badgeClass(t.status)}>{t.status}</span></td>
                          <td style={{ maxWidth: "460px" }}>
                            <div><strong>{t.title || t.id.slice(0, 8)}</strong></div>
                            <div style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                              {t.task.slice(0, 140)}
                            </div>
                          </td>
                          <td>{typeof t.totalCostUsd === "number" ? `$${t.totalCostUsd.toFixed(4)}` : "—"}</td>
                          <td style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                            <button
                              type="button"
                              className="hub-btn"
                              onClick={async () => {
                                const res = await apiFetch<{ task: Record<string, unknown> }>(
                                  `/api/agent-swarm?taskId=${encodeURIComponent(t.id)}`,
                                );
                                setSelectedSwarmTask(res.task);
                              }}
                            >
                              Inspect
                            </button>
                            {(t.status === "in_progress" || t.status === "pending") && (
                              <button
                                type="button"
                                className="hub-btn hub-btn-danger"
                                onClick={async () => {
                                  await apiFetch("/api/agent-swarm", {
                                    method: "POST",
                                    body: JSON.stringify({ op: "cancel_task", taskId: t.id }),
                                  });
                                  notify(`Cancelled Swarm task ${t.id}`);
                                  await refreshActiveData("agent_swarm");
                                }}
                              >
                                Cancel
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {activeTab === "mcp_bridge" && (
            <McpBridgePanel
              data={mcpBridge}
              busy={busy}
              onApi={apiFetch}
              onRefresh={() => refreshActiveData("mcp_bridge")}
              onNotify={notify}
            />
          )}

          {activeTab === "domain_intel" && (
            <DomainIntelPanel
              data={domainIntel}
              busy={busy}
              onApi={apiFetch}
              onRefresh={() => refreshActiveData("domain_intel")}
              onNotify={notify}
            />
          )}

          {activeTab === "c2_edge" && (
            <C2EdgePanel
              data={c2Edge}
              busy={busy}
              onApi={apiFetch}
              onRefresh={() => refreshActiveData("c2_edge")}
              onNotify={notify}
            />
          )}

          {activeTab === "projects" && (
            <ProjectsPipelinesPanel
              data={projects}
              busy={busy}
              onApi={apiFetch}
              onRefresh={() => refreshActiveData("projects")}
              onNotify={notify}
              onOpenTab={(t) => setActiveTab(t as HubTabId)}
            />
          )}

          {activeTab === "board" && (
            <div className="board-layout">
              <div className="card">
                <h2 className="card-title">Recent Board Messages</h2>
                {(snapshot?.recent_messages || []).map((m, idx) => (
                  <div key={`${m.seq}-${idx}`} className="msg-row">
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.75rem" }}>
                      <strong>{m.agent} #{m.channel || "main"}</strong>
                      <span className={badgeClass(m.kind || "update")}>{m.kind || "update"}</span>
                    </div>
                    <div style={{ marginTop: "0.3rem", fontSize: "0.82rem" }}>{m.text}</div>
                  </div>
                ))}
                {(!snapshot?.recent_messages || snapshot.recent_messages.length === 0) && (
                  <div className="empty-hero">No messages synced for swarm &ldquo;{swarmId}&rdquo;.</div>
                )}
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
                <form
                  className="card"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setBusy(true);
                    try {
                      await apiFetch("/api/actions", {
                        method: "POST",
                        body: JSON.stringify({
                          swarm_id: swarmId,
                          type: steerType,
                          target: steerTarget,
                          payload: { note: steerNote },
                        }),
                      });
                      setSteerNote("");
                      notify("Queued remote control action.");
                      await refreshActiveData("board");
                    } catch (err) {
                      notify(err instanceof Error ? err.message : String(err), true);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <h2 className="card-title">Dispatch Remote Action / Steer</h2>
                  <div style={{ display: "grid", gap: "0.6rem" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.6rem" }}>
                      <div>
                        <label className="field-label" htmlFor="steer-type">Type</label>
                        <select
                          id="steer-type"
                          className="hub-select"
                          value={steerType}
                          onChange={(e) => setSteerType(e.target.value)}
                        >
                          <option value="steer">steer</option>
                          <option value="pause">pause</option>
                          <option value="resume">resume</option>
                          <option value="board_post">board_post</option>
                        </select>
                      </div>
                      <div>
                        <label className="field-label" htmlFor="steer-target">Target</label>
                        <input
                          id="steer-target"
                          className="hub-input"
                          value={steerTarget}
                          onChange={(e) => setSteerTarget(e.target.value)}
                        />
                      </div>
                    </div>
                    <div>
                      <label className="field-label" htmlFor="steer-note">Message / Payload</label>
                      <textarea
                        id="steer-note"
                        className="hub-textarea"
                        rows={2}
                        value={steerNote}
                        onChange={(e) => setSteerNote(e.target.value)}
                        required
                      />
                    </div>
                    <button type="submit" className="hub-btn hub-btn-primary" disabled={busy}>
                      Send Action
                    </button>
                  </div>
                </form>

                <div className="card">
                  <h2 className="card-title">Action Queue ({actions.length})</h2>
                  {actions.slice(-15).reverse().map((act) => (
                    <div key={act.id} className="row-item">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span>
                          <strong>{act.type}</strong> → {act.target || "all"}
                        </span>
                        <div style={{ display: "flex", gap: "0.4rem", alignItems: "center" }}>
                          <span className={badgeClass(act.status)}>{act.status}</span>
                          {act.status === "pending" && (
                            <button
                              type="button"
                              className="hub-btn"
                              onClick={async () => {
                                await apiFetch("/api/actions", {
                                  method: "POST",
                                  body: JSON.stringify({
                                    op: "ack",
                                    swarm_id: act.swarm_id,
                                    action_ids: [act.id],
                                  }),
                                });
                                await refreshActiveData("board");
                              }}
                            >
                              Ack
                            </button>
                          )}
                        </div>
                      </div>
                      <pre className="code-block" style={{ marginTop: "0.35rem" }}>
                        {JSON.stringify(act.payload)}
                      </pre>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === "dags" && (
            <>
              <div className="board-layout">
                <form
                  className="card"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setBusy(true);
                    try {
                      const nodes = JSON.parse(dagNodesJson);
                      const res = await apiFetch<{ dag_id: string }>("/api/dags/dispatch", {
                        method: "POST",
                        body: JSON.stringify({
                          swarm_id: swarmId,
                          title: dagTitle,
                          nodes,
                        }),
                      });
                      setSelectedDagId(res.dag_id);
                      notify(`Dispatched DAG ${res.dag_id}`);
                      await refreshActiveData("dags");
                    } catch (err) {
                      notify(err instanceof Error ? err.message : String(err), true);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <h2 className="card-title">Dispatch Durable DAG Workflow</h2>
                  <div style={{ display: "grid", gap: "0.65rem" }}>
                    <div>
                      <label className="field-label" htmlFor="dag-title">DAG Title</label>
                      <input
                        id="dag-title"
                        className="hub-input"
                        value={dagTitle}
                        onChange={(e) => setDagTitle(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="field-label" htmlFor="dag-nodes">Nodes JSON</label>
                      <textarea
                        id="dag-nodes"
                        className="hub-textarea"
                        rows={6}
                        value={dagNodesJson}
                        onChange={(e) => setDagNodesJson(e.target.value)}
                      />
                    </div>
                    <button type="submit" className="hub-btn hub-btn-primary" disabled={busy}>
                      Dispatch DAG
                    </button>
                  </div>
                </form>

                <div className="card">
                  <h2 className="card-title">
                    <span>DAG Explorer ({dags.length})</span>
                    {dags.length > 0 && (
                      <select
                        aria-label="Select DAG"
                        className="hub-select"
                        style={{ width: "auto" }}
                        value={activeDag?.dag_id || ""}
                        onChange={(e) => setSelectedDagId(e.target.value)}
                      >
                        {dags.map((d) => (
                          <option key={d.dag_id} value={d.dag_id}>
                            {d.title} ({d.status})
                          </option>
                        ))}
                      </select>
                    )}
                  </h2>
                  {activeDag ? (
                    <div style={{ display: "grid", gap: "0.75rem" }}>
                      <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                        DAG: <code>{activeDag.dag_id}</code> · Workflow Run:{" "}
                        <code>{activeDag.workflow_run_id}</code> ·{" "}
                        <span className={badgeClass(activeDag.status)}>{activeDag.status}</span>
                      </div>
                      <div className="dag-nodes-grid">
                        {activeDag.topological_order.map((nodeId) => {
                          const node = activeDag.nodes[nodeId];
                          if (!node) return null;
                          return (
                            <div key={nodeId} className="dag-node">
                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                <strong>{node.id}</strong>
                                <span className={badgeClass(node.status)}>{node.status}</span>
                              </div>
                              <div style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                                backend: {node.backend} · deps: {node.depends_on.join(", ") || "root"}
                              </div>
                              <div style={{ fontSize: "0.8rem" }}>{node.task}</div>
                              {node.status === "running" && (
                                <div style={{ display: "flex", gap: "0.35rem", marginTop: "0.25rem" }}>
                                  <button
                                    type="button"
                                    className="hub-btn hub-btn-primary"
                                    onClick={async () => {
                                      await apiFetch(`/api/dags/${activeDag.dag_id}/settle`, {
                                        method: "POST",
                                        body: JSON.stringify({
                                          node_id: node.id,
                                          succeeded: true,
                                          summary: "Verified via Hub",
                                        }),
                                      });
                                      await refreshActiveData("dags");
                                    }}
                                  >
                                    Settle Done
                                  </button>
                                  <button
                                    type="button"
                                    className="hub-btn hub-btn-danger"
                                    onClick={async () => {
                                      await apiFetch(`/api/dags/${activeDag.dag_id}/settle`, {
                                        method: "POST",
                                        body: JSON.stringify({
                                          node_id: node.id,
                                          succeeded: false,
                                          error: "Marked failed in Hub",
                                        }),
                                      });
                                      await refreshActiveData("dags");
                                    }}
                                  >
                                    Fail
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <div className="empty-hero">Dispatch a DAG or launch a cross-project pipeline.</div>
                  )}
                </div>
              </div>
            </>
          )}

          {activeTab === "sandboxes" && (
            <div className="board-layout">
              <form
                className="card"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBusy(true);
                  try {
                    await apiFetch("/api/sandboxes", {
                      method: "POST",
                      body: JSON.stringify({
                        swarm_id: swarmId,
                        command: sbxCmd,
                        runtime: sbxRuntime,
                        vcpus: sbxVcpus,
                        region: sbxRegion,
                        mode: sbxMode,
                      }),
                    });
                    notify("Sandbox execution recorded.");
                    await refreshActiveData("sandboxes");
                  } catch (err) {
                    notify(err instanceof Error ? err.message : String(err), true);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <h2 className="card-title">
                  <span>Run Firecracker Sandbox</span>
                  <span className={badgeClass(sandboxApiConfigured ? "online" : "warn")}>
                    {sandboxApiConfigured ? "Sandbox API Active" : "Hub Recorded Mode"}
                  </span>
                </h2>
                <div style={{ display: "grid", gap: "0.65rem" }}>
                  <div>
                    <label className="field-label" htmlFor="sbx-cmd">Command</label>
                    <input
                      id="sbx-cmd"
                      className="hub-input"
                      value={sbxCmd}
                      onChange={(e) => setSbxCmd(e.target.value)}
                      required
                    />
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "0.5rem" }}>
                    <div>
                      <label className="field-label" htmlFor="sbx-runtime">Runtime</label>
                      <select
                        id="sbx-runtime"
                        className="hub-select"
                        value={sbxRuntime}
                        onChange={(e) => setSbxRuntime(e.target.value)}
                      >
                        <option value="node24">node24</option>
                        <option value="python3.13">python3.13</option>
                        <option value="universal">universal</option>
                      </select>
                    </div>
                    <div>
                      <label className="field-label" htmlFor="sbx-vcpus">vCPUs</label>
                      <select
                        id="sbx-vcpus"
                        className="hub-select"
                        value={sbxVcpus}
                        onChange={(e) => setSbxVcpus(Number(e.target.value))}
                      >
                        <option value={2}>2 vCPUs</option>
                        <option value={4}>4 vCPUs</option>
                        <option value={8}>8 vCPUs</option>
                      </select>
                    </div>
                    <div>
                      <label className="field-label" htmlFor="sbx-region">Region</label>
                      <select
                        id="sbx-region"
                        className="hub-select"
                        value={sbxRegion}
                        onChange={(e) => setSbxRegion(e.target.value)}
                      >
                        <option value="iad1">iad1</option>
                        <option value="cle1">cle1</option>
                        <option value="sfo1">sfo1</option>
                        <option value="fra1">fra1</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="field-label" htmlFor="sbx-mode">Mode</label>
                    <select
                      id="sbx-mode"
                      className="hub-select"
                      value={sbxMode}
                      onChange={(e) => setSbxMode(e.target.value)}
                    >
                      <option value="auto">Auto (Sandbox API if configured)</option>
                      <option value="record">Record Only</option>
                    </select>
                  </div>
                  <button type="submit" className="hub-btn hub-btn-primary" disabled={busy}>
                    Launch Sandbox
                  </button>
                </div>
              </form>

              <div className="card">
                <h2 className="card-title">Recent Sandbox Executions ({sandboxes.length})</h2>
                {sandboxes.slice(0, 10).map((s) => (
                  <div key={s.id} className="row-item">
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <strong>{s.sandbox_name}</strong>
                      <span className={badgeClass(s.status)}>
                        {s.status} · {s.execution_mode}
                      </span>
                    </div>
                    <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", margin: "0.25rem 0" }}>
                      {s.runtime} · {s.vcpus} vCPU / {s.memory_mb} MB · {s.duration_ms} ms
                    </div>
                    <pre className="code-block">{s.stdout || s.stderr || s.command}</pre>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === "gateway" && (
            <>
              <div className="kpi-grid">
                <div className="kpi-card">
                  <div className="kpi-label">Catalog Source</div>
                  <div className="kpi-value">{gatewayData?.models_total ?? 0} Models</div>
                  <div className="kpi-sub">Source: {gatewayData?.source || "checking"}</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Gateway Spend</div>
                  <div className="kpi-value">
                    ${gatewayData?.ledger.total_cost_usd.toFixed(4) || "0.0000"}
                  </div>
                  <div className="kpi-sub">{gatewayData?.ledger.total_requests || 0} tracked requests</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Failover Policy</div>
                  <div className="kpi-value">
                    {gatewayData?.policy.auto_failover ? "Auto-Failover ON" : "Manual"}
                  </div>
                  <div className="kpi-sub">Budget cap ${gatewayData?.policy.max_cost_usd || 50}</div>
                </div>
              </div>

              <div className="card">
                <h2 className="card-title">Model Router & Catalog</h2>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", marginBottom: "0.75rem" }}>
                  <input
                    aria-label="Search gateway models"
                    className="hub-input hub-input-sm"
                    placeholder="Search models…"
                    value={gwSearch}
                    onChange={(e) => setGwSearch(e.target.value)}
                  />
                  <select
                    aria-label="Filter provider"
                    className="hub-select"
                    style={{ width: "auto" }}
                    value={gwProvider}
                    onChange={(e) => setGwProvider(e.target.value)}
                  >
                    <option value="all">All providers</option>
                    <option value="google">google</option>
                    <option value="anthropic">anthropic</option>
                    <option value="openai">openai</option>
                    <option value="deepseek">deepseek</option>
                  </select>
                  <select
                    aria-label="Test role route"
                    className="hub-select"
                    style={{ width: "auto" }}
                    value={gwRole}
                    onChange={(e) => setGwRole(e.target.value)}
                  >
                    <option value="coordinator">role: coordinator</option>
                    <option value="coder">role: coder</option>
                    <option value="researcher">role: researcher</option>
                  </select>
                  <button
                    type="button"
                    className="hub-btn hub-btn-primary"
                    onClick={async () => {
                      const res = await apiFetch<{ route: Record<string, unknown> }>("/api/gateway", {
                        method: "POST",
                        body: JSON.stringify({ action: "resolve_route", role: gwRole }),
                      });
                      setGwRouteResult(res.route);
                    }}
                  >
                    Resolve Route
                  </button>
                </div>
                {gwRouteResult && (
                  <pre className="code-block" style={{ marginBottom: "0.75rem" }}>
                    {JSON.stringify(gwRouteResult, null, 2)}
                  </pre>
                )}
                <div className="table-wrap" role="region" aria-label="AI Gateway Catalog" tabIndex={0}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Model ID</th>
                        <th>Provider</th>
                        <th>Context</th>
                        <th>Input $/1M</th>
                        <th>Output $/1M</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(gatewayData?.models || []).slice(0, 30).map((m) => (
                        <tr key={m.id}>
                          <td><code>{m.id}</code></td>
                          <td>{m.provider}</td>
                          <td>{m.context_window.toLocaleString()}</td>
                          <td>${m.pricing.input_per_1m_usd}</td>
                          <td>${m.pricing.output_per_1m_usd}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {activeTab === "telemetry" && (
            <>
              <div className="kpi-grid">
                <div className="kpi-card">
                  <div className="kpi-label">Latest CPU Load</div>
                  <div className="kpi-value">
                    {telemetryData?.latest ? `${telemetryData.latest.cpu.load_pct}%` : "—"}
                  </div>
                  <div className="kpi-sub">
                    {telemetryData?.latest?.cpu.cores || 16} cores ·{" "}
                    {telemetryData?.latest?.host_label || "no sample"}
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Memory Free</div>
                  <div className="kpi-value">
                    {telemetryData?.latest ? `${telemetryData.latest.memory.free_pct}%` : "—"}
                  </div>
                  <div className="kpi-sub">
                    {telemetryData?.latest?.memory.free_mb || 0} MB free
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Offload Verdict</div>
                  <div className="kpi-value">
                    {telemetryData?.latest?.offload.offload ? "Offload to Cloud" : "Local OK"}
                  </div>
                  <div className="kpi-sub">{telemetryData?.latest?.offload.reason || "No samples"}</div>
                </div>
              </div>
              <div className="card">
                <h2 className="card-title">
                  <span>Host Telemetry History</span>
                  <button
                    type="button"
                    className="hub-btn hub-btn-primary"
                    onClick={async () => {
                      await apiFetch("/api/telemetry", {
                        method: "POST",
                        body: JSON.stringify({
                          swarm_id: swarmId,
                          host_label: "hub-ui-probe",
                          cpu: { cores: 16, load_1m: 4.1, load_pct: 25.6 },
                          memory: { total_mb: 15886, used_mb: 5800, free_mb: 10086, free_pct: 63.5 },
                          event_loop: { p50_ms: 1.8, p95_ms: 4.9, p99_ms: 9.2 },
                        }),
                      });
                      notify("Ingested telemetry sample.");
                      await refreshActiveData("telemetry");
                    }}
                  >
                    Record Sample
                  </button>
                </h2>
                <pre className="code-block">
                  {JSON.stringify(telemetryData?.runtime_info || {}, null, 2)}
                </pre>
              </div>
            </>
          )}

          {activeTab === "flagship" && (
            <div className="card">
              <h2 className="card-title">
                <span>Cloudflare Flagship Edge Flags</span>
                <button
                  type="button"
                  className="hub-btn hub-btn-primary"
                  onClick={() => void refreshActiveData("flagship")}
                >
                  Re-Evaluate Flags
                </button>
              </h2>
              <div style={{ marginBottom: "0.75rem", fontSize: "0.8rem", color: "var(--text-muted)" }}>
                Source: <strong>{flagship?.source || "—"}</strong> · Edge Colo:{" "}
                <strong>{flagship?.colo || "—"}</strong> · Latency: {flagship?.latency_ms ?? 0} ms
              </div>
              <div className="table-wrap" role="region" aria-label="Flagship Edge Flags" tabIndex={0}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Flag Key</th>
                      <th>Value</th>
                      <th>Variant</th>
                      <th>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.values(flagship?.flags || {}).map((f) => (
                      <tr key={f.key}>
                        <td><code>{f.key}</code></td>
                        <td><strong>{String(f.value)}</strong></td>
                        <td>{f.variant || "—"}</td>
                        <td>{f.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activeTab === "memory" && (
            <div className="board-layout">
              <form
                className="card"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBusy(true);
                  try {
                    await apiFetch("/api/memory", {
                      method: "POST",
                      body: JSON.stringify({ text: newMemoryText, user_id: memUser }),
                    });
                    setNewMemoryText("");
                    notify("Added Mem0 memory entry.");
                    await refreshActiveData("memory");
                  } catch (err) {
                    notify(err instanceof Error ? err.message : String(err), true);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <h2 className="card-title">
                  <span>Add Swarm Long-Term Memory (Mem0)</span>
                  <span className={badgeClass(memConfigured ? "online" : "warn")}>
                    {memConfigured ? "Connected" : "No MEM0_API_KEY"}
                  </span>
                </h2>
                <div style={{ display: "grid", gap: "0.65rem" }}>
                  <div>
                    <label className="field-label" htmlFor="mem-user">User / Scope ID</label>
                    <input
                      id="mem-user"
                      className="hub-input"
                      value={memUser}
                      onChange={(e) => setMemUser(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="mem-text">Memory Note</label>
                    <textarea
                      id="mem-text"
                      className="hub-textarea"
                      rows={3}
                      value={newMemoryText}
                      onChange={(e) => setNewMemoryText(e.target.value)}
                      required
                    />
                  </div>
                  <button type="submit" className="hub-btn hub-btn-primary" disabled={busy || !memConfigured}>
                    Save to Mem0
                  </button>
                </div>
              </form>

              <div className="card">
                <h2 className="card-title">Memories ({memories.length})</h2>
                <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.75rem" }}>
                  <input
                    aria-label="Search Mem0 memories"
                    className="hub-input"
                    placeholder="Semantic search query…"
                    value={memQuery}
                    onChange={(e) => setMemQuery(e.target.value)}
                  />
                  <button
                    type="button"
                    className="hub-btn"
                    onClick={() => void refreshActiveData("memory")}
                  >
                    Search
                  </button>
                </div>
                {memories.map((m) => (
                  <div key={m.id} className="row-item">
                    <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem" }}>
                      <span>{m.memory}</span>
                      <button
                        type="button"
                        className="hub-btn hub-btn-danger"
                        onClick={async () => {
                          await apiFetch(`/api/memory?id=${encodeURIComponent(m.id)}`, {
                            method: "DELETE",
                          });
                          await refreshActiveData("memory");
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === "artifacts" && (
            <div className="board-layout">
              <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
                <form
                  className="card"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await apiFetch("/api/artifacts", {
                      method: "POST",
                      body: JSON.stringify({
                        swarm_id: swarmId,
                        uri: artUri,
                        content: artContent,
                      }),
                    });
                    notify("Stored artifact (with secret scrubbing).");
                    await refreshActiveData("artifacts");
                  }}
                >
                  <h2 className="card-title">Store Artifact (Neon + Vercel Blob)</h2>
                  <div style={{ display: "grid", gap: "0.6rem" }}>
                    <div>
                      <label className="field-label" htmlFor="art-uri">Artifact URI</label>
                      <input
                        id="art-uri"
                        className="hub-input"
                        value={artUri}
                        onChange={(e) => setArtUri(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="field-label" htmlFor="art-content">Content</label>
                      <textarea
                        id="art-content"
                        className="hub-textarea"
                        rows={3}
                        value={artContent}
                        onChange={(e) => setArtContent(e.target.value)}
                      />
                    </div>
                    <button type="submit" className="hub-btn hub-btn-primary">
                      Store Artifact
                    </button>
                  </div>
                </form>

                <div className="card">
                  <h2 className="card-title">Stored Artifacts ({artifacts.length})</h2>
                  {artifacts.map((a) => (
                    <div key={a.id} className="row-item">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <code>{a.uri}</code>
                        <div style={{ display: "flex", gap: "0.4rem" }}>
                          <button
                            type="button"
                            className="hub-btn"
                            onClick={async () => {
                              const res = await apiFetch<{
                                artifact: StoredArtifactMeta;
                                content: string;
                              }>(`/api/artifacts/${encodeURIComponent(a.id)}`);
                              setSelectedArtifact({ meta: res.artifact, content: res.content });
                            }}
                          >
                            View
                          </button>
                          <button
                            type="button"
                            className="hub-btn hub-btn-danger"
                            onClick={async () => {
                              await apiFetch(`/api/artifacts/${encodeURIComponent(a.id)}`, {
                                method: "DELETE",
                              });
                              await refreshActiveData("artifacts");
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                  {selectedArtifact && (
                    <pre className="code-block" style={{ marginTop: "0.6rem" }}>
                      {selectedArtifact.content}
                    </pre>
                  )}
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
                <form
                  className="card"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await apiFetch("/api/queues/publish", {
                      method: "POST",
                      body: JSON.stringify({
                        topic: qTopic,
                        event_type: qEventType,
                        swarm_id: swarmId,
                        payload: JSON.parse(qPayloadJson || "{}"),
                      }),
                    });
                    notify(`Published message to ${qTopic}`);
                    await refreshActiveData("artifacts");
                  }}
                >
                  <h2 className="card-title">Publish to Vercel Queue</h2>
                  <div style={{ display: "grid", gap: "0.6rem" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.5rem" }}>
                      <div>
                        <label className="field-label" htmlFor="q-topic">Topic</label>
                        <select
                          id="q-topic"
                          className="hub-select"
                          value={qTopic}
                          onChange={(e) => setQTopic(e.target.value)}
                        >
                          <option value="swarm-events">swarm-events</option>
                          <option value="swarm-tasks">swarm-tasks</option>
                        </select>
                      </div>
                      <div>
                        <label className="field-label" htmlFor="q-event-type">Event Type</label>
                        <input
                          id="q-event-type"
                          className="hub-input"
                          value={qEventType}
                          onChange={(e) => setQEventType(e.target.value)}
                        />
                      </div>
                    </div>
                    <div>
                      <label className="field-label" htmlFor="q-payload">Payload JSON</label>
                      <input
                        id="q-payload"
                        className="hub-input"
                        value={qPayloadJson}
                        onChange={(e) => setQPayloadJson(e.target.value)}
                      />
                    </div>
                    <button type="submit" className="hub-btn hub-btn-primary">
                      Publish Queue Event
                    </button>
                  </div>
                </form>

                <div className="card">
                  <h2 className="card-title">Recent Queue Events ({queueEvents.length})</h2>
                  {queueEvents.slice(0, 10).map((ev) => (
                    <div key={ev.message_id} className="row-item">
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <strong>{ev.topic} · {ev.event_type}</strong>
                        <span className={badgeClass(ev.status)}>{ev.status}</span>
                      </div>
                      <div style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                        {ev.message_id} · {new Date(ev.created_at).toLocaleString()}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === "connect" && (
            <div className="card">
              <h2 className="card-title">Unified Hub API & Health Diagnostics</h2>
              <pre className="code-block" style={{ marginBottom: "1rem" }}>
                {`curl -sS https://swarm-v2-cloud-hub.vercel.app/api/health | jq .
curl -sS -H "Authorization: Bearer $SWARM_V2_HUB_SECRET" \\
  -X POST https://swarm-v2-cloud-hub.vercel.app/api/c2-edge \\
  -H "Content-Type: application/json" -d '{"op":"probe"}'`}
              </pre>
              <pre className="code-block">{JSON.stringify(health, null, 2)}</pre>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
