"use client";

import React, { useState } from "react";
import type {
  C2EdgeNodeRecord,
  C2ProbeRecord,
  DomainIntelRunRecord,
  McpBridgeRunRecord,
  ProjectConnectionRecord,
} from "@/lib/types";

export interface McpOverviewState {
  direct_url: string;
  configured_token: boolean;
  swarm_fallback_available: boolean;
  health: {
    reachable: boolean;
    status: string;
    server: string | null;
    version: string | null;
    tools: string[];
    latency_ms: number;
    error?: string;
  };
  catalog: Array<{
    name: string;
    provider: string;
    description: string;
    defaultModel: string;
  }>;
  runs: McpBridgeRunRecord[];
}

export interface DomainIntelOverviewState {
  swarm_configured: boolean;
  tools: Array<{
    id: DomainIntelRunRecord["tool"];
    label: string;
    actions: string[];
    description: string;
  }>;
  runs: DomainIntelRunRecord[];
}

export interface C2OverviewState {
  nodes: C2EdgeNodeRecord[];
  recent_probes: C2ProbeRecord[];
  summary: {
    total: number;
    online: number;
    edge_only: number;
    tunnel_offline: number;
  };
}

export interface ProjectsOverviewState {
  connections: ProjectConnectionRecord[];
  github_repos: Array<{
    repo: string;
    reachable: boolean;
    visibility?: string;
    default_branch?: string;
    pushed_at?: string;
    latest_runs: Array<{
      id: number;
      name: string;
      status: string;
      conclusion: string | null;
      url: string;
      created_at: string;
    }>;
    error?: string;
  }>;
  swarm_repos: Array<Record<string, unknown>>;
  swarm_workflows: Array<Record<string, unknown>>;
  github_token_configured: boolean;
}

type HubApiFetch = <T = Record<string, unknown>>(
  path: string,
  init?: RequestInit,
) => Promise<T>;

function pillClass(status: string): string {
  const s = status.toLowerCase();
  if (s === "online" || s === "completed" || s === "ok" || s === "success") {
    return "pill pill-ok";
  }
  if (
    s === "dispatched" ||
    s === "configured" ||
    s === "edge_only" ||
    s === "degraded" ||
    s === "optional" ||
    s === "queued"
  ) {
    return "pill pill-warn";
  }
  if (s === "failed" || s === "tunnel_offline" || s === "error" || s === "offline") {
    return "pill pill-danger";
  }
  return "pill";
}

export function McpBridgePanel({
  data,
  busy,
  onApi,
  onRefresh,
  onNotify,
}: {
  data: McpOverviewState | null;
  busy: boolean;
  onApi: HubApiFetch;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const [tool, setTool] = useState("openrouter_code_review");
  const [mode, setMode] = useState<"auto" | "direct" | "swarm_delegated">("auto");
  const [prompt, setPrompt] = useState(
    "Audit our Swarm v2 unified cloud architecture for resilience, authentication boundaries, and Neon Postgres indexing.",
  );
  const [extraJson, setExtraJson] = useState("{}");
  const [selectedRun, setSelectedRun] = useState<McpBridgeRunRecord | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleInvoke(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      let parsedExtra: Record<string, unknown> = {};
      if (extraJson.trim() && extraJson.trim() !== "{}") {
        parsedExtra = JSON.parse(extraJson) as Record<string, unknown>;
      }
      const args: Record<string, unknown> = {
        ...parsedExtra,
      };
      if (tool === "openrouter_code_review") {
        args.task = args.task || "Review Swarm Cloud Hub code / architecture";
        args.code_or_diff = args.code_or_diff || prompt;
      } else if (tool === "deepseek_v4_reason") {
        args.prompt = args.prompt || prompt;
      } else if (tool === "openrouter_grounded_research") {
        args.question = args.question || prompt;
      } else {
        args.query = args.query || prompt;
      }

      const res = await onApi<{ ok: boolean; run: McpBridgeRunRecord; error?: string }>(
        "/api/mcp-bridge",
        {
          method: "POST",
          body: JSON.stringify({ tool, mode, args }),
        },
      );
      setSelectedRun(res.run);
      onNotify(`MCP Bridge '${tool}' -> ${res.run.status} (${res.run.mode})`);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">MCP Bridge Endpoint</div>
          <div className="kpi-value" style={{ fontSize: "1rem" }}>
            {data?.health.reachable ? "Online" : "Checking / Offline"}
          </div>
          <div className="kpi-sub">{data?.direct_url || "https://mcp.nodemesh.uk"}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Server & Latency</div>
          <div className="kpi-value">{data?.health.latency_ms ?? "—"} ms</div>
          <div className="kpi-sub">
            {data?.health.server || "openrouter-deepseek-bridge"} v{data?.health.version || "1.0.0"}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Transport Path</div>
          <div className="kpi-value" style={{ fontSize: "1rem" }}>
            {data?.configured_token
              ? "Direct HTTP + Swarm Fallback"
              : data?.swarm_fallback_available
                ? "Swarm Reviewer Delegated"
                : "Needs Token"}
          </div>
          <div className="kpi-sub">Streamable HTTP 2025-03-26</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Recorded Calls</div>
          <div className="kpi-value">{data?.runs.length ?? 0}</div>
          <div className="kpi-sub">Persisted in Neon Postgres</div>
        </div>
      </div>

      <div className="board-layout">
        <form className="card" onSubmit={handleInvoke}>
          <h2 className="card-title">
            <span>Execute OpenRouter + DeepSeek MCP Tool</span>
            <button
              type="button"
              className="hub-btn"
              onClick={() => void onRefresh()}
              disabled={busy}
            >
              Refresh Health
            </button>
          </h2>
          <div style={{ display: "grid", gap: "0.75rem" }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.65rem" }}>
              <div>
                <label className="field-label" htmlFor="mcp-tool-select">
                  MCP Tool
                </label>
                <select
                  id="mcp-tool-select"
                  className="hub-select"
                  value={tool}
                  onChange={(e) => setTool(e.target.value)}
                >
                  {(data?.catalog || []).map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.name} ({t.provider})
                    </option>
                  ))}
                  {(!data?.catalog || data.catalog.length === 0) && (
                    <option value="openrouter_code_review">openrouter_code_review</option>
                  )}
                </select>
              </div>
              <div>
                <label className="field-label" htmlFor="mcp-mode-select">
                  Execution Mode
                </label>
                <select
                  id="mcp-mode-select"
                  className="hub-select"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as "auto" | "direct" | "swarm_delegated")}
                >
                  <option value="auto">Auto (Direct if token else Swarm Reviewer)</option>
                  <option value="direct">Direct Streamable HTTP (/mcp)</option>
                  <option value="swarm_delegated">Delegate via Agent Swarm Reviewer</option>
                </select>
              </div>
            </div>

            <div>
              <label className="field-label" htmlFor="mcp-prompt-input">
                Prompt / Code / Research Query
              </label>
              <textarea
                id="mcp-prompt-input"
                className="hub-textarea"
                rows={4}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />
            </div>

            <div>
              <label className="field-label" htmlFor="mcp-extra-json">
                Additional Arguments (JSON)
              </label>
              <input
                id="mcp-extra-json"
                className="hub-input"
                value={extraJson}
                onChange={(e) => setExtraJson(e.target.value)}
                placeholder='{"model": "deepseek-reasoner"}'
              />
            </div>

            <button type="submit" className="hub-btn hub-btn-primary" disabled={submitting}>
              {submitting ? "Running MCP Tool…" : "Run MCP Bridge Tool"}
            </button>
          </div>
        </form>

        <div className="card">
          <h2 className="card-title">
            <span>Selected Run Output</span>
            {selectedRun && <span className={pillClass(selectedRun.status)}>{selectedRun.status}</span>}
          </h2>
          {selectedRun ? (
            <div style={{ display: "grid", gap: "0.5rem" }}>
              <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                <strong>{selectedRun.tool}</strong> · {selectedRun.mode} · {selectedRun.latency_ms} ms
                {selectedRun.swarm_task_id ? ` · Swarm Task ${selectedRun.swarm_task_id}` : ""}
              </div>
              {selectedRun.error && (
                <div className="banner banner-danger">{selectedRun.error}</div>
              )}
              <pre className="code-block" style={{ maxHeight: "290px", overflowY: "auto" }}>
                {selectedRun.output_text || "(No output text returned yet)"}
              </pre>
            </div>
          ) : (
            <div className="empty-hero">
              Invoke a tool or click any row in the ledger below to inspect the MCP Bridge response.
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <h2 className="card-title">MCP Bridge Execution History</h2>
        <div className="table-wrap" role="region" aria-label="MCP Bridge Runs" tabIndex={0}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Tool</th>
                <th>Mode</th>
                <th>Model</th>
                <th>Status</th>
                <th>Latency</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {(data?.runs || []).map((run) => (
                <tr key={run.id}>
                  <td>{new Date(run.created_at).toLocaleString()}</td>
                  <td><code>{run.tool}</code></td>
                  <td>{run.mode}</td>
                  <td>{run.model || "auto"}</td>
                  <td><span className={pillClass(run.status)}>{run.status}</span></td>
                  <td>{run.latency_ms} ms</td>
                  <td>
                    <button
                      type="button"
                      className="hub-btn"
                      onClick={() => setSelectedRun(run)}
                    >
                      Inspect
                    </button>
                  </td>
                </tr>
              ))}
              {(!data?.runs || data.runs.length === 0) && (
                <tr>
                  <td colSpan={7} style={{ color: "var(--text-muted)" }}>
                    No MCP Bridge invocations recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function DomainIntelPanel({
  data,
  busy,
  onApi,
  onRefresh,
  onNotify,
}: {
  data: DomainIntelOverviewState | null;
  busy: boolean;
  onApi: HubApiFetch;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const [tool, setTool] = useState<DomainIntelRunRecord["tool"]>("whoxy-lookup");
  const [action, setAction] = useState("balance");
  const [target, setTarget] = useState("nodemesh.uk");
  const [selected, setSelected] = useState<DomainIntelRunRecord | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function executeLookup(
    t: DomainIntelRunRecord["tool"],
    act: string,
    tgt: string,
  ) {
    setSubmitting(true);
    try {
      const res = await onApi<{ ok: boolean; run: DomainIntelRunRecord }>(
        "/api/domain-intel",
        {
          method: "POST",
          body: JSON.stringify({ tool: t, action: act, target: tgt }),
        },
      );
      setSelected(res.run);
      onNotify(`Intel '${t}' (${act}) -> ${res.run.status} in ${res.run.duration_ms}ms`);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSubmitting(false);
    }
  }

  const currentToolMeta = data?.tools.find((x) => x.id === tool);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Swarm Script Runner</div>
          <div className="kpi-value">{data?.swarm_configured ? "Ready" : "Unconfigured"}</div>
          <div className="kpi-sub">Calls Swarm /mcp-user script-run</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Intel Providers</div>
          <div className="kpi-value">3</div>
          <div className="kpi-sub">Whoxy · LeakIX · ViewDNS</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Saved Lookups</div>
          <div className="kpi-value">{data?.runs.length ?? 0}</div>
          <div className="kpi-sub">Audit logged in Neon Postgres</div>
        </div>
      </div>

      <div className="board-layout">
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            void executeLookup(tool, action, target);
          }}
        >
          <h2 className="card-title">
            <span>Run Domain & Infrastructure Recon</span>
            <button
              type="button"
              className="hub-btn"
              onClick={() => void onRefresh()}
              disabled={busy}
            >
              Refresh
            </button>
          </h2>
          <div style={{ display: "grid", gap: "0.75rem" }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.65rem" }}>
              <div>
                <label className="field-label" htmlFor="intel-tool">
                  Intel Provider Script
                </label>
                <select
                  id="intel-tool"
                  className="hub-select"
                  value={tool}
                  onChange={(e) => {
                    const nextTool = e.target.value as DomainIntelRunRecord["tool"];
                    setTool(nextTool);
                    const meta = data?.tools.find((x) => x.id === nextTool);
                    if (meta?.actions[0]) setAction(meta.actions[0]);
                  }}
                >
                  <option value="whoxy-lookup">whoxy-lookup (WHOIS & Balance)</option>
                  <option value="leakix-lookup">leakix-lookup (Exposure & Services)</option>
                  <option value="viewdns-lookup">viewdns-lookup (DNS & Reverse IP)</option>
                </select>
              </div>
              <div>
                <label className="field-label" htmlFor="intel-action">
                  Action
                </label>
                <select
                  id="intel-action"
                  className="hub-select"
                  value={action}
                  onChange={(e) => setAction(e.target.value)}
                >
                  {(currentToolMeta?.actions || ["whois", "history", "reverse", "balance", "domain", "dnsrecord"]).map(
                    (a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ),
                  )}
                </select>
              </div>
            </div>

            <div>
              <label className="field-label" htmlFor="intel-target">
                Target Domain / IP / Keyword
              </label>
              <input
                id="intel-target"
                className="hub-input"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder="nodemesh.uk"
              />
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
              <button type="submit" className="hub-btn hub-btn-primary" disabled={submitting}>
                {submitting ? "Running Script…" : "Execute Intel Script"}
              </button>
              <button
                type="button"
                className="hub-btn"
                disabled={submitting}
                onClick={() => {
                  setTool("whoxy-lookup");
                  setAction("balance");
                  void executeLookup("whoxy-lookup", "balance", "account");
                }}
              >
                Check Whoxy Balance
              </button>
              <button
                type="button"
                className="hub-btn"
                disabled={submitting}
                onClick={() => {
                  setTool("viewdns-lookup");
                  setAction("dnsrecord");
                  void executeLookup("viewdns-lookup", "dnsrecord", target || "nodemesh.uk");
                }}
              >
                Quick ViewDNS
              </button>
            </div>
          </div>
        </form>

        <div className="card">
          <h2 className="card-title">
            <span>Intel Output Inspector</span>
            {selected && <span className={pillClass(selected.status)}>{selected.status}</span>}
          </h2>
          {selected ? (
            <div style={{ display: "grid", gap: "0.5rem" }}>
              <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                <code>{selected.tool}</code> · action <strong>{selected.action}</strong> · target{" "}
                <strong>{selected.target}</strong> · {selected.duration_ms} ms
              </div>
              {selected.error && <div className="banner banner-danger">{selected.error}</div>}
              <pre className="code-block" style={{ maxHeight: "280px", overflowY: "auto" }}>
                {JSON.stringify(selected.result, null, 2)}
              </pre>
            </div>
          ) : (
            <div className="empty-hero">
              Run a lookup or click a history row to view structured Whoxy/LeakIX/ViewDNS results.
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <h2 className="card-title">Recent Domain Intel Runs</h2>
        <div className="table-wrap" role="region" aria-label="Domain Intel History" tabIndex={0}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Script</th>
                <th>Action</th>
                <th>Target</th>
                <th>Status</th>
                <th>Duration</th>
                <th>Inspect</th>
              </tr>
            </thead>
            <tbody>
              {(data?.runs || []).map((run) => (
                <tr key={run.id}>
                  <td>{new Date(run.created_at).toLocaleString()}</td>
                  <td><code>{run.tool}</code></td>
                  <td>{run.action}</td>
                  <td>{run.target}</td>
                  <td><span className={pillClass(run.status)}>{run.status}</span></td>
                  <td>{run.duration_ms} ms</td>
                  <td>
                    <button type="button" className="hub-btn" onClick={() => setSelected(run)}>
                      View JSON
                    </button>
                  </td>
                </tr>
              ))}
              {(!data?.runs || data.runs.length === 0) && (
                <tr>
                  <td colSpan={7} style={{ color: "var(--text-muted)" }}>
                    No Domain Intel lookups run yet. Try &ldquo;Check Whoxy Balance&rdquo; above.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function C2EdgePanel({
  data,
  busy,
  onApi,
  onRefresh,
  onNotify,
}: {
  data: C2OverviewState | null;
  busy: boolean;
  onApi: HubApiFetch;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const [label, setLabel] = useState("");
  const [edgeUrl, setEdgeUrl] = useState("https://");
  const [originUrl, setOriginUrl] = useState("");
  const [tunnelId, setTunnelId] = useState("");
  const [probing, setProbing] = useState(false);

  async function handleProbe(nodeId?: string) {
    setProbing(true);
    try {
      const res = await onApi<{ ok: boolean; probes: C2ProbeRecord[] }>("/api/c2-edge", {
        method: "POST",
        body: JSON.stringify({ op: "probe", node_id: nodeId }),
      });
      onNotify(
        nodeId
          ? `Probed ${nodeId}: ${res.probes[0]?.status || "done"}`
          : `Probed ${res.probes.length} NodeMesh Edge endpoints`,
      );
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setProbing(false);
    }
  }

  async function handleRegisterNode(e: React.FormEvent) {
    e.preventDefault();
    setProbing(true);
    try {
      await onApi("/api/c2-edge", {
        method: "POST",
        body: JSON.stringify({
          op: "register",
          label,
          edge_url: edgeUrl,
          origin_url: originUrl || undefined,
          tunnel_id: tunnelId || undefined,
        }),
      });
      onNotify(`Registered and probed C2 node '${label}'`);
      setLabel("");
      setEdgeUrl("https://");
      setOriginUrl("");
      setTunnelId("");
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setProbing(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Registered Edge Nodes</div>
          <div className="kpi-value">{data?.summary.total ?? 0}</div>
          <div className="kpi-sub">c2.nodemesh.uk + Swarm mesh</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Online (2xx/3xx)</div>
          <div className="kpi-value" style={{ color: "var(--ok)" }}>
            {data?.summary.online ?? 0}
          </div>
          <div className="kpi-sub">Origin + Edge responsive</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Edge Only</div>
          <div className="kpi-value" style={{ color: "var(--warn)" }}>
            {data?.summary.edge_only ?? 0}
          </div>
          <div className="kpi-sub">x-edge header active</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Tunnel Offline / Error</div>
          <div className="kpi-value" style={{ color: "var(--danger)" }}>
            {data?.summary.tunnel_offline ?? 0}
          </div>
          <div className="kpi-sub">530 / Error 1033 alerts queued</div>
        </div>
      </div>

      <div className="card">
        <h2 className="card-title">
          <span>NodeMesh C2 Edge & Cloudflare Tunnel Status</span>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <button
              type="button"
              className="hub-btn hub-btn-primary"
              onClick={() => void handleProbe()}
              disabled={probing || busy}
            >
              {probing ? "Probing Mesh…" : "Probe All Edge Nodes"}
            </button>
          </div>
        </h2>
        <div className="table-wrap" role="region" aria-label="C2 Edge Nodes" tabIndex={0}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Node</th>
                <th>Edge URL</th>
                <th>Status</th>
                <th>HTTP</th>
                <th>Edge Header</th>
                <th>Latency</th>
                <th>Detail</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {(data?.nodes || []).map((n) => (
                <tr key={n.id}>
                  <td>
                    <strong>{n.label}</strong>
                    {n.tunnel_id && (
                      <div style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>
                        tunnel {n.tunnel_id.slice(0, 8)}…
                      </div>
                    )}
                  </td>
                  <td><code>{n.edge_url}</code></td>
                  <td><span className={pillClass(n.status)}>{n.status}</span></td>
                  <td>{n.http_status ?? "—"}</td>
                  <td>{n.edge_header || "—"}</td>
                  <td>{n.latency_ms !== null ? `${n.latency_ms} ms` : "—"}</td>
                  <td style={{ maxWidth: "240px", color: "var(--text-muted)" }}>
                    {n.last_error || (n.last_checked_at ? `Checked ${new Date(n.last_checked_at).toLocaleTimeString()}` : "Pending probe")}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="hub-btn"
                      onClick={() => void handleProbe(n.id)}
                      disabled={probing}
                    >
                      Probe
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="board-layout">
        <form className="card" onSubmit={handleRegisterNode}>
          <h2 className="card-title">Register Custom HTTPS C2 Node</h2>
          <div style={{ display: "grid", gap: "0.65rem" }}>
            <div>
              <label className="field-label" htmlFor="c2-label">Label</label>
              <input
                id="c2-label"
                className="hub-input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Relay US-East"
                required
              />
            </div>
            <div>
              <label className="field-label" htmlFor="c2-edge-url">Edge Probe URL (HTTPS)</label>
              <input
                id="c2-edge-url"
                className="hub-input"
                value={edgeUrl}
                onChange={(e) => setEdgeUrl(e.target.value)}
                required
              />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.6rem" }}>
              <div>
                <label className="field-label" htmlFor="c2-origin-url">Origin URL (optional)</label>
                <input
                  id="c2-origin-url"
                  className="hub-input"
                  value={originUrl}
                  onChange={(e) => setOriginUrl(e.target.value)}
                  placeholder="https://origin.nodemesh.uk"
                />
              </div>
              <div>
                <label className="field-label" htmlFor="c2-tunnel-id">CF Tunnel ID (optional)</label>
                <input
                  id="c2-tunnel-id"
                  className="hub-input"
                  value={tunnelId}
                  onChange={(e) => setTunnelId(e.target.value)}
                  placeholder="e4e121e8-..."
                />
              </div>
            </div>
            <button type="submit" className="hub-btn hub-btn-primary" disabled={probing}>
              Add & Probe Node
            </button>
          </div>
        </form>

        <div className="card">
          <h2 className="card-title">Recent Probe Telemetry</h2>
          <div className="table-wrap" role="region" aria-label="C2 Probe History" tabIndex={0}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Node</th>
                  <th>Status</th>
                  <th>HTTP / Ray</th>
                  <th>Latency</th>
                </tr>
              </thead>
              <tbody>
                {(data?.recent_probes || []).slice(0, 12).map((p) => (
                  <tr key={p.id}>
                    <td>{new Date(p.checked_at).toLocaleTimeString()}</td>
                    <td><code>{p.node_id}</code></td>
                    <td><span className={pillClass(p.status)}>{p.status}</span></td>
                    <td>{p.http_status ?? "—"} {p.cf_ray ? `· ${p.cf_ray}` : ""}</td>
                    <td>{p.latency_ms} ms</td>
                  </tr>
                ))}
                {(!data?.recent_probes || data.recent_probes.length === 0) && (
                  <tr>
                    <td colSpan={5} style={{ color: "var(--text-muted)" }}>
                      Click &ldquo;Probe All Edge Nodes&rdquo; to inspect live HTTP & Tunnel status.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ProjectsPipelinesPanel({
  data,
  busy,
  onApi,
  onRefresh,
  onNotify,
  onOpenTab,
}: {
  data: ProjectsOverviewState | null;
  busy: boolean;
  onApi: HubApiFetch;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
  onOpenTab: (tab: string) => void;
}) {
  const [targetDomain, setTargetDomain] = useState("nodemesh.uk");
  const [repoName, setRepoName] = useState("swarm-hub");
  const [repoSlug, setRepoSlug] = useState("Dylrobar/swarm-hub");
  const [swUrl, setSwUrl] = useState(
    data?.connections.find((c) => c.kind === "signalwatch")?.url || "https://",
  );
  const [swHealthPath, setSwHealthPath] = useState("/api/health");
  const [running, setRunning] = useState(false);

  async function handleChainPipeline(e: React.FormEvent) {
    e.preventDefault();
    setRunning(true);
    try {
      const res = await onApi<{ ok: boolean; dag_id: string }>("/api/projects", {
        method: "POST",
        body: JSON.stringify({
          op: "chain_pipeline",
          swarm_id: "default",
          target_domain: targetDomain,
        }),
      });
      onNotify(`Dispatched 4-stage unified pipeline DAG ${res.dag_id}`);
      await onRefresh();
      onOpenTab("dags");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setRunning(false);
    }
  }

  async function handleRegisterRepo(e: React.FormEvent) {
    e.preventDefault();
    setRunning(true);
    try {
      await onApi("/api/projects", {
        method: "POST",
        body: JSON.stringify({
          op: "register_repo",
          name: repoName,
          repo: repoSlug,
        }),
      });
      onNotify(`Synced ${repoSlug} into Hub + Agent Swarm /api/repos`);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setRunning(false);
    }
  }

  async function handleSignalWatchProbe(triggerAlert = false) {
    setRunning(true);
    try {
      const res = await onApi<{
        ok: boolean;
        probe: { reachable: boolean; http_status: number | null; latency_ms: number };
      }>("/api/signalwatch", {
        method: "POST",
        body: JSON.stringify({
          url: swUrl,
          health_path: swHealthPath,
          trigger_alert: triggerAlert,
        }),
      });
      onNotify(
        `SignalWatch probe: ${res.probe.reachable ? "reachable" : "degraded"} (HTTP ${res.probe.http_status ?? "err"}, ${res.probe.latency_ms}ms)`,
        !res.probe.reachable,
      );
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setRunning(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
      <div className="board-layout">
        <form className="card" onSubmit={handleChainPipeline}>
          <h2 className="card-title">
            <span>Launch Cross-Project Unified Pipeline</span>
            <button
              type="button"
              className="hub-btn"
              onClick={() => void onRefresh()}
              disabled={busy}
            >
              Sync Projects
            </button>
          </h2>
          <p style={{ marginTop: 0, fontSize: "0.82rem", color: "var(--text-muted)" }}>
            Orchestrates C2 Edge probe → Domain Intel (Whoxy/LeakIX/ViewDNS) → MCP Bridge synthesis
            → Firecracker Sandbox verification as a durable Vercel Workflow DAG.
          </p>
          <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap", alignItems: "flex-end" }}>
            <div style={{ flex: "1 1 220px" }}>
              <label className="field-label" htmlFor="pipeline-domain">Target Domain</label>
              <input
                id="pipeline-domain"
                className="hub-input"
                value={targetDomain}
                onChange={(e) => setTargetDomain(e.target.value)}
                required
              />
            </div>
            <button type="submit" className="hub-btn hub-btn-primary" disabled={running}>
              {running ? "Dispatching…" : "Run 4-Stage Pipeline"}
            </button>
          </div>
        </form>

        <div className="card">
          <h2 className="card-title">Optional External SignalWatch Bridge</h2>
          <div style={{ display: "grid", gap: "0.6rem" }}>
            <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: "0.5rem" }}>
              <div>
                <label className="field-label" htmlFor="sw-url">SignalWatch HTTPS URL</label>
                <input
                  id="sw-url"
                  className="hub-input"
                  value={swUrl}
                  onChange={(e) => setSwUrl(e.target.value)}
                  placeholder="https://signalwatch.nodemesh.uk"
                />
              </div>
              <div>
                <label className="field-label" htmlFor="sw-path">Health Path</label>
                <input
                  id="sw-path"
                  className="hub-input"
                  value={swHealthPath}
                  onChange={(e) => setSwHealthPath(e.target.value)}
                />
              </div>
            </div>
            <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
              <button
                type="button"
                className="hub-btn hub-btn-primary"
                onClick={() => void handleSignalWatchProbe(false)}
                disabled={running}
              >
                Save & Probe SignalWatch
              </button>
              <button
                type="button"
                className="hub-btn"
                onClick={() => void handleSignalWatchProbe(true)}
                disabled={running}
              >
                Emit Test Event to Queue
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <h2 className="card-title">Unified Service & Project Matrix</h2>
        <div className="table-wrap" role="region" aria-label="Unified Project Connections" tabIndex={0}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Project / Service</th>
                <th>Kind</th>
                <th>Repo</th>
                <th>Endpoint</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {(data?.connections || []).map((c) => (
                <tr key={c.id}>
                  <td><strong>{c.name}</strong></td>
                  <td><code>{c.kind}</code></td>
                  <td>{c.repo || "—"}</td>
                  <td><a href={c.url} target="_blank" rel="noreferrer">{c.url}</a></td>
                  <td><span className={pillClass(c.status)}>{c.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="board-layout">
        <form className="card" onSubmit={handleRegisterRepo}>
          <h2 className="card-title">Register GitHub Repo in Swarm</h2>
          <div style={{ display: "grid", gap: "0.65rem" }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.6rem" }}>
              <div>
                <label className="field-label" htmlFor="reg-repo-name">Swarm Repo Name</label>
                <input
                  id="reg-repo-name"
                  className="hub-input"
                  value={repoName}
                  onChange={(e) => setRepoName(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className="field-label" htmlFor="reg-repo-slug">GitHub owner/repo</label>
                <input
                  id="reg-repo-slug"
                  className="hub-input"
                  value={repoSlug}
                  onChange={(e) => setRepoSlug(e.target.value)}
                  required
                />
              </div>
            </div>
            <button type="submit" className="hub-btn hub-btn-primary" disabled={running}>
              Register in Agent Swarm (/api/repos)
            </button>
          </div>
        </form>

        <div className="card">
          <h2 className="card-title">GitHub Repos & Actions Status</h2>
          {(data?.github_repos || []).map((g) => (
            <div key={g.repo} className="row-item">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong>{g.repo}</strong>
                <span className={pillClass(g.reachable ? "online" : "degraded")}>
                  {g.reachable ? `${g.visibility} · ${g.default_branch}` : g.error || "unreachable"}
                </span>
              </div>
              {g.latest_runs.length > 0 && (
                <div style={{ marginTop: "0.4rem", fontSize: "0.75rem", color: "var(--text-muted)" }}>
                  {g.latest_runs.slice(0, 3).map((r) => (
                    <div key={r.id}>
                      • {r.name}: <strong>{r.conclusion || r.status}</strong>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
