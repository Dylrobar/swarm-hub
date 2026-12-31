import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { dispatchDag, settleDagNode, topologicalSortDagNodes } from "../lib/dag-workflow";
import { scrubSecrets, scrubString, verifyAuth } from "../lib/security";
import {
  ackRemoteActions,
  createRemoteAction,
  deleteArtifactById,
  getArtifactById,
  storeArtifact,
  syncSwarmSnapshot,
} from "../lib/storage";

let tmpDir = "";

before(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-hub-test-"));
  process.env.SWARM_V2_STATE_FILE = path.join(tmpDir, "state.json");
  process.env.SWARM_V2_DISABLE_POSTGRES = "1";
  process.env.SWARM_V2_DISABLE_WORKFLOW = "1";
  process.env.SWARM_V2_DISABLE_QUEUE = "1";
  delete process.env.BLOB_READ_WRITE_TOKEN;
});

after(async () => {
  if (tmpDir) {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

describe("Security & Secret Scrubbing", () => {
  it("redacts bearer, aswt, GitHub PATs, and secret object properties", () => {
    const raw = "Authorization: Bearer supersecretvalue12345 and aswt_abcdef123456 and ghp_1234567890abcdef1234";
    const res = scrubString(raw);
    assert.equal(res.redacted, true);
    assert.ok(!res.value.includes("supersecretvalue12345"));
    assert.ok(!res.value.includes("aswt_abcdef123456"));
    assert.ok(!res.value.includes("ghp_1234567890abcdef1234"));

    const objRes = scrubSecrets({
      api_key: "secret-key-val",
      nested: { token: "my-token", safe: "visible" },
    });
    assert.equal(objRes.redacted, true);
    assert.equal(objRes.value.api_key, "[REDACTED]");
    assert.equal(objRes.value.nested.token, "[REDACTED]");
    assert.equal(objRes.value.nested.safe, "visible");
  });

  it("enforces SWARM_V2_HUB_SECRET Bearer verification", () => {
    const prev = process.env.SWARM_V2_HUB_SECRET;
    process.env.SWARM_V2_HUB_SECRET = "hub-test-secret-xyz";

    const missing = verifyAuth(new Request("https://example.com/api/dags"));
    assert.equal(missing.ok, false);
    assert.equal(missing.status, 401);

    const wrong = verifyAuth(
      new Request("https://example.com/api/dags", {
        headers: { Authorization: "Bearer wrong-token" },
      }),
    );
    assert.equal(wrong.ok, false);

    const valid = verifyAuth(
      new Request("https://example.com/api/dags", {
        headers: { Authorization: "Bearer hub-test-secret-xyz" },
      }),
    );
    assert.equal(valid.ok, true);

    if (prev === undefined) delete process.env.SWARM_V2_HUB_SECRET;
    else process.env.SWARM_V2_HUB_SECRET = prev;
  });
});

describe("DAG Topological Sort, Dispatch & Settle", () => {
  it("computes Kahn topological order and rejects cycles or self-edges", () => {
    const sorted = topologicalSortDagNodes([
      { id: "verify", depends_on: ["build"] },
      { id: "build", depends_on: ["plan"] },
      { id: "plan", depends_on: [] },
    ]);
    assert.deepEqual(sorted.order, ["plan", "build", "verify"]);

    assert.throws(() =>
      topologicalSortDagNodes([
        { id: "a", depends_on: ["b"] },
        { id: "b", depends_on: ["a"] },
      ]),
    );

    assert.throws(() => topologicalSortDagNodes([{ id: "self", depends_on: ["self"] }]));
  });

  it("supports idempotent dispatch, downstream unlock, and upstream failure cascade", async () => {
    const first = await dispatchDag({
      swarm_id: "unit-swarm",
      idempotency_key: "idem-dag-1",
      title: "Unit Test DAG",
      nodes: [
        { id: "root", backend: "remote", depends_on: [], task: "Run root" },
        { id: "child", backend: "vercel", depends_on: ["root"], task: "Run child" },
        { id: "leaf", backend: "vercel", depends_on: ["child"], task: "Run leaf" },
      ],
    });
    assert.equal(first.deduplicated, false);
    assert.deepEqual(first.dispatched_nodes, ["root"]);
    assert.equal(first.dag.nodes.root.status, "running");
    assert.equal(first.dag.nodes.child.status, "pending");

    const dup = await dispatchDag({
      swarm_id: "unit-swarm",
      idempotency_key: "idem-dag-1",
      title: "Unit Test DAG",
      nodes: [{ id: "root", depends_on: [] }],
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.dag_id, first.dag_id);

    const s1 = await settleDagNode(first.dag_id, {
      node_id: "root",
      succeeded: true,
      summary: "Root ok",
    });
    assert.deepEqual(s1.dispatched_nodes, ["child"]);
    assert.equal(s1.dag.nodes.child.status, "running");

    const s2 = await settleDagNode(first.dag_id, {
      node_id: "child",
      succeeded: false,
      retryable: false,
      error: "Child crashed",
    });
    assert.equal(s2.node_status, "failed");
    assert.deepEqual(s2.blocked_nodes, ["leaf"]);
    assert.equal(s2.dag.nodes.leaf.status, "blocked_upstream");
    assert.equal(s2.dag_status, "failed");
  });
});

describe("Snapshot, Actions, and Artifact Persistence", () => {
  it("syncs snapshot, creates/acks actions, and stores/retrieves/deletes artifacts", async () => {
    const sync = await syncSwarmSnapshot({
      swarm_id: "unit-swarm",
      snapshot: { title: "Unit Test Swarm", members: [{ name: "Lead", state: "working" }] },
      recent_messages: [{ seq: 1, agent: "Lead", text: "Hello sk-1234567890abcdefghij1234" }],
    });
    assert.equal(sync.stored_messages, 1);

    const act = await createRemoteAction({
      swarm_id: "unit-swarm",
      type: "steer",
      target: "Lead",
      payload: { note: "Proceed" },
    });
    const acked = await ackRemoteActions("unit-swarm", [act.id]);
    assert.equal(acked.acked, 1);

    const art = await storeArtifact({
      swarm_id: "unit-swarm",
      uri: "artifact://unit-swarm/test.md",
      content: "Result with secret token: Bearer secret-abcdef123456",
    });
    assert.equal(art.artifact.redacted, true);

    const loaded = await getArtifactById(art.artifact.id);
    assert.ok(loaded);
    assert.ok(!loaded.content.includes("secret-abcdef123456"));

    const deleted = await deleteArtifactById(art.artifact.id);
    assert.equal(deleted, true);
  });
});
