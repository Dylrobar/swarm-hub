import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  classifyC2ProbeResult,
  invokeMcpBridgeTool,
  isValidExternalHttpsUrl,
  validateDomainIntelInput,
} from "../lib/integrations";

const origSwarmOffline = process.env.SWARM_V2_AGENT_SWARM_OFFLINE;
const origMcpToken = process.env.MCP_BRIDGE_TOKEN;
const origPgDisable = process.env.SWARM_V2_DISABLE_POSTGRES;

before(() => {
  process.env.SWARM_V2_AGENT_SWARM_OFFLINE = "1";
  process.env.SWARM_V2_DISABLE_POSTGRES = "1";
  delete process.env.MCP_BRIDGE_TOKEN;
  delete process.env.SWARM_BRIDGE_MCP_AUTH;
});

after(() => {
  if (origSwarmOffline === undefined) delete process.env.SWARM_V2_AGENT_SWARM_OFFLINE;
  else process.env.SWARM_V2_AGENT_SWARM_OFFLINE = origSwarmOffline;
  if (origMcpToken === undefined) delete process.env.MCP_BRIDGE_TOKEN;
  else process.env.MCP_BRIDGE_TOKEN = origMcpToken;
  if (origPgDisable === undefined) delete process.env.SWARM_V2_DISABLE_POSTGRES;
  else process.env.SWARM_V2_DISABLE_POSTGRES = origPgDisable;
});

describe("NodeMesh C2 Edge Classification & URL Validation", () => {
  it("distinguishes online, edge_only, tunnel_offline (530/1033), and transport errors", () => {
    assert.equal(
      classifyC2ProbeResult({
        httpStatus: 200,
        edgeHeader: "w",
        cfRay: "abc-IAD",
        bodySnippet: "ok",
        errorMessage: null,
      }),
      "online",
    );

    assert.equal(
      classifyC2ProbeResult({
        httpStatus: 530,
        edgeHeader: "w",
        cfRay: "abc-IAD",
        bodySnippet: "error code: 1033",
        errorMessage: null,
      }),
      "tunnel_offline",
    );

    assert.equal(
      classifyC2ProbeResult({
        httpStatus: 404,
        edgeHeader: "w",
        cfRay: "abc-IAD",
        bodySnippet: "route missing",
        errorMessage: null,
      }),
      "edge_only",
    );

    assert.equal(
      classifyC2ProbeResult({
        httpStatus: null,
        edgeHeader: null,
        cfRay: null,
        bodySnippet: "",
        errorMessage: "ETIMEDOUT",
      }),
      "error",
    );
  });

  it("blocks SSRF private/loopback/HTTP URLs while allowing HTTPS public endpoints", () => {
    assert.equal(isValidExternalHttpsUrl("https://c2.nodemesh.uk/edge/health").ok, true);
    assert.equal(isValidExternalHttpsUrl("http://c2.nodemesh.uk").ok, false);
    assert.equal(isValidExternalHttpsUrl("https://127.0.0.1/admin").ok, false);
    assert.equal(isValidExternalHttpsUrl("https://169.254.169.254/latest").ok, false);
    assert.equal(isValidExternalHttpsUrl("https://localhost:3000").ok, false);
    assert.equal(isValidExternalHttpsUrl("https://10.0.0.5").ok, false);
    assert.equal(isValidExternalHttpsUrl("https://192.168.1.1").ok, false);
  });
});

describe("Domain Intel Input Validation & MCP Bridge Resilience", () => {
  it("validates whoxy/leakix/viewdns tools and balance action", () => {
    const bal = validateDomainIntelInput({ tool: "whoxy-lookup", action: "balance" });
    assert.equal(bal.action, "balance");
    assert.equal(bal.target, "account");

    const vdns = validateDomainIntelInput({
      tool: "viewdns-lookup",
      action: "dnsrecord",
      target: "nodemesh.uk",
    });
    assert.equal(vdns.tool, "viewdns-lookup");
    assert.equal(vdns.target, "nodemesh.uk");

    assert.throws(() => validateDomainIntelInput({ tool: "invalid-tool", target: "example.com" }));
    assert.throws(() => validateDomainIntelInput({ tool: "leakix-lookup", target: "" }));
    assert.throws(() =>
      validateDomainIntelInput({ tool: "viewdns-lookup", target: "bad;rm -rf /" }),
    );
  });

  it("fails gracefully when neither direct MCP token nor Agent Swarm is configured", async () => {
    const rec = await invokeMcpBridgeTool({
      tool: "deepseek_v4_reason",
      args: { problem: "Test problem" },
    });
    assert.equal(rec.status, "failed");
    assert.ok(rec.error && rec.error.includes("MCP_BRIDGE_TOKEN"));
  });
});
