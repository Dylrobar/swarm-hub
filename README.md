# Swarm Cloud Hub (`swarm-v2-cloud-hub`)

Unified Next.js 15 + Vercel Fluid Compute orchestration hub connecting:

- **Agent Swarm Control Plane** (`https://swarm.nodemesh.uk`) — remote agents, task queues, skills, scripts, workflows, schedules, and repo registration
- **OpenRouter + DeepSeek MCP Bridge** (`https://mcp.nodemesh.uk/mcp`) — Streamable HTTP code review, reasoning, and web-grounded synthesis (with Swarm Reviewer fallback)
- **Domain Intel Suite** — `whoxy-lookup`, `leakix-lookup`, and `viewdns-lookup` via Swarm MCP script runner + Neon audit ledger
- **NodeMesh C2 Edge** (`https://c2.nodemesh.uk/edge/*`) — Cloudflare Edge & Argo Tunnel health telemetry (`nm-edge`), custom node registry, and probe alerting
- **Cloudflare Flagship Edge** — distributed runtime policy & kill-switch evaluation
- **Vercel Platform Primitives** — Neon Postgres persistence, Vercel Blob artifacts, `@vercel/queue` (`swarm-events`, `swarm-tasks`), Vercel Workflow (`swarmDagWorkflow`), Firecracker Sandboxes, Vercel AI Gateway, Mem0 Memory, and Optional SignalWatch / GitHub Actions pipelines.

## Local Development

```bash
npm install
npm run check
npm test
npm run dev
```

Apply Neon Postgres tables via `node scripts/migrate.mjs` or automatically on first API request.
