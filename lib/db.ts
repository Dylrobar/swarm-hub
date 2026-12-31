import { neon, Pool, type NeonQueryFunction } from "@neondatabase/serverless";
import { attachDatabasePool, metric } from "@vercel/functions";
import schemaSql from "./schema.json";
import type {
  C2EdgeNodeRecord,
  C2ProbeRecord,
  DomainIntelRunRecord,
  DurableDagRecord,
  HubStateDocument,
  McpBridgeRunRecord,
  ProjectConnectionRecord,
  QueueEventRecord,
  RemoteAction,
  StoredArtifactMeta,
  StoredSwarmRecord,
} from "./types";

export const SWARM_POSTGRES_SCHEMA_SQL: string[] = schemaSql;

export interface PostgresQueryClient {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  release: () => void;
}

export interface PostgresPoolLike {
  connect: () => Promise<PostgresQueryClient>;
}

declare global {
  // eslint-disable-next-line no-var
  var __swarmV2NeonPool: Pool | undefined;
  // eslint-disable-next-line no-var
  var __swarmV2NeonPoolUrl: string | undefined;
  // eslint-disable-next-line no-var
  var __swarmV2NeonSql: NeonQueryFunction<false, false> | undefined;
  // eslint-disable-next-line no-var
  var __swarmV2NeonSqlUrl: string | undefined;
  // eslint-disable-next-line no-var
  var __swarmV2SchemaReady: Promise<void> | undefined;
  // eslint-disable-next-line no-var
  var __swarmV2TableColumns: Record<string, Set<string>> | undefined;
  // eslint-disable-next-line no-var
  var __swarmV2TestPgAdapter:
    | {
        pool: PostgresPoolLike;
        loadState: () => Promise<Partial<HubStateDocument> | null>;
      }
    | undefined;
}

export function setPostgresTestAdapterForTests(
  adapter:
    | {
        pool: PostgresPoolLike;
        loadState: () => Promise<Partial<HubStateDocument> | null>;
      }
    | undefined,
): void {
  globalThis.__swarmV2TestPgAdapter = adapter;
  globalThis.__swarmV2SchemaReady = undefined;
  globalThis.__swarmV2TableColumns = undefined;
}

export function getPostgresConnectionString(): string {
  return (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.DATABASE_URL_UNPOOLED ||
    process.env.POSTGRES_URL_NON_POOLING ||
    ""
  ).trim();
}

export function isPostgresConfigured(): boolean {
  if (process.env.SWARM_V2_DISABLE_POSTGRES === "1") return false;
  if (globalThis.__swarmV2TestPgAdapter) return true;
  return Boolean(getPostgresConnectionString());
}

export function getNeonPool(): PostgresPoolLike {
  if (globalThis.__swarmV2TestPgAdapter) {
    return globalThis.__swarmV2TestPgAdapter.pool;
  }
  const url = getPostgresConnectionString();
  if (!url) {
    throw new Error("DATABASE_URL / POSTGRES_URL is not configured.");
  }
  if (!globalThis.__swarmV2NeonPool || globalThis.__swarmV2NeonPoolUrl !== url) {
    const pool = new Pool({ connectionString: url, max: 5 });
    attachDatabasePool(pool);
    globalThis.__swarmV2NeonPool = pool;
    globalThis.__swarmV2NeonPoolUrl = url;
  }
  return globalThis.__swarmV2NeonPool as unknown as PostgresPoolLike;
}

export function getNeonSql(): NeonQueryFunction<false, false> {
  const url = getPostgresConnectionString();
  if (!url) {
    throw new Error("DATABASE_URL / POSTGRES_URL is not configured.");
  }
  if (!globalThis.__swarmV2NeonSql || globalThis.__swarmV2NeonSqlUrl !== url) {
    globalThis.__swarmV2NeonSql = neon(url);
    globalThis.__swarmV2NeonSqlUrl = url;
  }
  return globalThis.__swarmV2NeonSql;
}

export async function ensurePostgresSchema(): Promise<void> {
  if (!isPostgresConfigured()) return;
  if (!globalThis.__swarmV2SchemaReady) {
    globalThis.__swarmV2SchemaReady = (async () => {
      const pool = getNeonPool();
      const client = await pool.connect();
      try {
        for (const stmt of SWARM_POSTGRES_SCHEMA_SQL) {
          await client.query(stmt);
        }
      } finally {
        client.release();
      }
    })().catch((err) => {
      globalThis.__swarmV2SchemaReady = undefined;
      throw err;
    });
  }
  await globalThis.__swarmV2SchemaReady;
}

async function getTableColumns(tableName: string): Promise<Set<string>> {
  if (!globalThis.__swarmV2TableColumns) {
    globalThis.__swarmV2TableColumns = {};
  }
  if (globalThis.__swarmV2TableColumns[tableName]) {
    return globalThis.__swarmV2TableColumns[tableName];
  }
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    const res = await client.query(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
      [tableName],
    );
    const cols = new Set(res.rows.map((r) => String(r.column_name)));
    globalThis.__swarmV2TableColumns[tableName] = cols;
    return cols;
  } finally {
    client.release();
  }
}

export async function getPostgresHealthSummary(): Promise<{
  configured: boolean;
  connected: boolean;
  tables: string[];
  revision: number | null;
  error?: string;
}> {
  if (!isPostgresConfigured()) {
    return { configured: false, connected: false, tables: [], revision: null };
  }
  try {
    await ensurePostgresSchema();
    const pool = getNeonPool();
    const client = await pool.connect();
    try {
      const tablesRes = await client.query(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'swarm%' ORDER BY tablename ASC",
      );
      const revRes = await client.query(
        "SELECT revision FROM swarm_hub_state WHERE id = 'primary' LIMIT 1",
      );
      const revision =
        revRes.rows.length > 0 && revRes.rows[0].revision !== undefined
          ? Number(revRes.rows[0].revision)
          : null;
      return {
        configured: true,
        connected: true,
        tables: tablesRes.rows.map((r) => String(r.tablename)),
        revision,
      };
    } finally {
      client.release();
    }
  } catch (err) {
    return {
      configured: true,
      connected: false,
      tables: [],
      revision: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function parseJsonColumn<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val === "string") {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  return val as T;
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "string" && val) return val;
  return new Date().toISOString();
}

export async function loadHubStateFromPostgres(): Promise<Partial<HubStateDocument> | null> {
  if (!isPostgresConfigured()) return null;
  if (globalThis.__swarmV2TestPgAdapter) {
    return globalThis.__swarmV2TestPgAdapter.loadState();
  }
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    const [hubRes, swarmsRes, actionsRes, dagsRes, artifactsRes, queueRes] = await Promise.all([
      client.query("SELECT state_json, updated_at FROM swarm_hub_state WHERE id = 'primary' LIMIT 1"),
      client.query("SELECT * FROM swarms ORDER BY synced_at DESC"),
      client.query("SELECT * FROM swarm_actions ORDER BY created_at ASC LIMIT 500"),
      client.query("SELECT * FROM swarm_dags ORDER BY created_at DESC LIMIT 200"),
      client.query("SELECT * FROM swarm_artifacts ORDER BY created_at DESC LIMIT 250"),
      client.query("SELECT * FROM swarm_queue_events ORDER BY created_at DESC LIMIT 200"),
    ]);

    const baseState =
      hubRes.rows.length > 0
        ? parseJsonColumn<Partial<HubStateDocument>>(hubRes.rows[0].state_json, {})
        : {};

    const swarms: Record<string, StoredSwarmRecord> = { ...(baseState.swarms || {}) };
    for (const row of swarmsRes.rows) {
      const id = String(row.swarm_id);
      swarms[id] = {
        swarm_id: id,
        version: String(row.version || "0.9.0"),
        snapshot: parseJsonColumn(row.snapshot_json, {}),
        synced_at: toIso(row.synced_at),
        last_idempotency_key: row.last_idempotency_key ? String(row.last_idempotency_key) : null,
        seen_idempotency_keys: parseJsonColumn(row.seen_idempotency_keys, []),
        stored_messages: Number(row.stored_messages || 0),
        stored_dags: Number(row.stored_dags || 0),
      };
    }

    const actions: RemoteAction[] = actionsRes.rows.map((row) => ({
      id: String(row.id),
      swarm_id: String(row.swarm_id),
      type: String(row.type),
      target: row.target ? String(row.target) : null,
      channel: String(row.channel || "main"),
      payload: parseJsonColumn(row.payload_json, {}),
      status: row.status === "acked" ? "acked" : "pending",
      created_by: String(row.created_by || "vercel-hub-ui"),
      created_at: toIso(row.created_at),
      acked_at: row.acked_at ? toIso(row.acked_at) : null,
    }));

    const dags: Record<string, DurableDagRecord> = { ...(baseState.dags || {}) };
    const dagIdempotencyIndex: Record<string, string> = {
      ...(baseState.dag_idempotency_index || {}),
    };
    for (const row of dagsRes.rows) {
      const rec = parseJsonColumn<DurableDagRecord | null>(row.record_json, null);
      if (rec && rec.dag_id) {
        dags[rec.dag_id] = rec;
        if (rec.idempotency_key) dagIdempotencyIndex[rec.idempotency_key] = rec.dag_id;
      }
    }

    const artifacts: Record<string, StoredArtifactMeta & { content?: string }> = {
      ...(baseState.artifacts || {}),
    };
    for (const row of artifactsRes.rows) {
      const recFromJson = row.record_json
        ? parseJsonColumn<(StoredArtifactMeta & { content?: string }) | null>(row.record_json, null)
        : null;
      const id = String(row.id || recFromJson?.id || "");
      if (!id) continue;
      artifacts[id] = {
        id,
        swarm_id: String(row.swarm_id ?? recFromJson?.swarm_id ?? "default"),
        uri: String(row.uri ?? recFromJson?.uri ?? `artifact://default/${id}`),
        mime_type: String(row.mime_type ?? recFromJson?.mime_type ?? "text/plain"),
        sha256: String(row.sha256 ?? recFromJson?.sha256 ?? ""),
        byte_length: Number(row.byte_length ?? recFromJson?.byte_length ?? 0),
        redacted: Boolean(row.redacted ?? recFromJson?.redacted ?? false),
        blob_url: row.blob_url ? String(row.blob_url) : recFromJson?.blob_url ?? null,
        blob_pathname: row.blob_pathname
          ? String(row.blob_pathname)
          : recFromJson?.blob_pathname ?? null,
        content:
          typeof row.content === "string"
            ? row.content
            : typeof recFromJson?.content === "string"
              ? recFromJson.content
              : undefined,
        metadata: parseJsonColumn(
          row.metadata_json ?? recFromJson?.metadata,
          {},
        ),
        created_at: toIso(row.created_at ?? recFromJson?.created_at),
      };
    }

    const queueEvents: QueueEventRecord[] = queueRes.rows.map((row) => {
      const recJson = row.record_json
        ? parseJsonColumn<QueueEventRecord | null>(row.record_json, null)
        : null;
      return {
        message_id: String(row.message_id ?? row.id ?? recJson?.message_id ?? ""),
        topic: String(row.topic ?? recJson?.topic ?? "swarm-events"),
        event_type: String(row.event_type ?? recJson?.event_type ?? "unknown"),
        swarm_id: String(row.swarm_id ?? recJson?.swarm_id ?? "default"),
        idempotency_key: row.idempotency_key
          ? String(row.idempotency_key)
          : recJson?.idempotency_key ?? null,
        status: (String(row.status ?? recJson?.status ?? "processed") as QueueEventRecord["status"]),
        delivery_count: Number(row.delivery_count ?? recJson?.delivery_count ?? 1),
        payload: parseJsonColumn(row.payload_json ?? row.payload ?? recJson?.payload, {}),
        created_at: toIso(row.created_at ?? recJson?.created_at),
        processed_at: row.processed_at ? toIso(row.processed_at) : recJson?.processed_at ?? null,
      };
    });

    return {
      ...baseState,
      swarms,
      actions: actions.length > 0 ? actions : baseState.actions || [],
      dags,
      dag_idempotency_index: dagIdempotencyIndex,
      artifacts,
      queue_events: queueEvents.length > 0 ? queueEvents : baseState.queue_events || [],
    };
  } finally {
    client.release();
  }
}

export async function saveHubStateToPostgres(state: HubStateDocument): Promise<void> {
  if (!isPostgresConfigured()) return;
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  const startedAt = performance.now();

  try {
    await client.query("BEGIN");

    const compactState: HubStateDocument = {
      ...state,
      // Keep large maps normalized in dedicated tables while retaining slim snapshot in state_json
      artifacts: Object.fromEntries(
        Object.entries(state.artifacts).map(([k, v]) => [k, { ...v, content: undefined }]),
      ),
    };

    await client.query(
      `INSERT INTO swarm_hub_state (id, state_json, revision, updated_at)
       VALUES ('primary', $1::jsonb, 1, NOW())
       ON CONFLICT (id) DO UPDATE
       SET state_json = EXCLUDED.state_json,
           revision = swarm_hub_state.revision + 1,
           updated_at = NOW()`,
      [JSON.stringify(compactState)],
    );

    for (const s of Object.values(state.swarms)) {
      await client.query(
        `INSERT INTO swarms (swarm_id, version, snapshot_json, synced_at, last_idempotency_key, seen_idempotency_keys, stored_messages, stored_dags, updated_at)
         VALUES ($1, $2, $3::jsonb, $4::timestamptz, $5, $6::jsonb, $7, $8, NOW())
         ON CONFLICT (swarm_id) DO UPDATE
         SET version = EXCLUDED.version,
             snapshot_json = EXCLUDED.snapshot_json,
             synced_at = EXCLUDED.synced_at,
             last_idempotency_key = EXCLUDED.last_idempotency_key,
             seen_idempotency_keys = EXCLUDED.seen_idempotency_keys,
             stored_messages = EXCLUDED.stored_messages,
             stored_dags = EXCLUDED.stored_dags,
             updated_at = NOW()`,
        [
          s.swarm_id,
          s.version,
          JSON.stringify(s.snapshot || {}),
          s.synced_at,
          s.last_idempotency_key,
          JSON.stringify(s.seen_idempotency_keys || []),
          s.stored_messages || 0,
          s.stored_dags || 0,
        ],
      );
    }

    for (const act of state.actions.slice(-200)) {
      await client.query(
        `INSERT INTO swarm_actions (id, swarm_id, type, target, channel, payload_json, status, created_by, created_at, acked_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9::timestamptz, $10::timestamptz)
         ON CONFLICT (id) DO UPDATE
         SET status = EXCLUDED.status, acked_at = EXCLUDED.acked_at`,
        [
          act.id,
          act.swarm_id,
          act.type,
          act.target,
          act.channel || "main",
          JSON.stringify(act.payload || {}),
          act.status,
          act.created_by,
          act.created_at,
          act.acked_at,
        ],
      );
    }

    const dagCols = await getTableColumns("swarm_dags");
    for (const dag of Object.values(state.dags)) {
      if (dagCols.has("updated_at")) {
        await client.query(
          `INSERT INTO swarm_dags (dag_id, workflow_run_id, swarm_id, title, idempotency_key, status, workflow_mode, record_json, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::timestamptz, $10::timestamptz)
           ON CONFLICT (dag_id) DO UPDATE
           SET status = EXCLUDED.status, record_json = EXCLUDED.record_json, updated_at = EXCLUDED.updated_at`,
          [
            dag.dag_id,
            dag.workflow_run_id,
            dag.swarm_id,
            dag.title,
            dag.idempotency_key,
            dag.status,
            dag.workflow_mode,
            JSON.stringify(dag),
            dag.created_at,
            dag.updated_at,
          ],
        );
      } else {
        await client.query(
          `INSERT INTO swarm_dags (dag_id, workflow_run_id, swarm_id, title, idempotency_key, status, workflow_mode, record_json, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::timestamptz)
           ON CONFLICT (dag_id) DO UPDATE
           SET status = EXCLUDED.status, record_json = EXCLUDED.record_json`,
          [
            dag.dag_id,
            dag.workflow_run_id,
            dag.swarm_id,
            dag.title,
            dag.idempotency_key,
            dag.status,
            dag.workflow_mode,
            JSON.stringify(dag),
            dag.created_at,
          ],
        );
      }
    }

    await client.query("COMMIT");
    metric("swarm.postgres.save_ms", performance.now() - startedAt, { outcome: "success" });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    metric("swarm.postgres.save_ms", performance.now() - startedAt, { outcome: "error" });
    throw err;
  } finally {
    client.release();
  }
}

export async function upsertArtifactInPostgres(
  meta: StoredArtifactMeta,
  content?: string,
): Promise<void> {
  if (!isPostgresConfigured()) return;
  const cols = await getTableColumns("swarm_artifacts");
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    const colMap: Array<[string, string, unknown]> = [];
    const add = (col: string, cast: string, val: unknown) => {
      if (cols.has(col)) colMap.push([col, cast, val]);
    };
    add("id", "", meta.id);
    add("swarm_id", "", meta.swarm_id);
    add("uri", "", meta.uri);
    add("mime_type", "", meta.mime_type);
    add("sha256", "", meta.sha256);
    add("byte_length", "", meta.byte_length);
    add("redacted", "", meta.redacted);
    add("blob_url", "", meta.blob_url);
    add("blob_pathname", "", meta.blob_pathname ?? null);
    add("content", "", content ?? null);
    add("metadata_json", "::jsonb", JSON.stringify(meta.metadata || {}));
    add("record_json", "::jsonb", JSON.stringify({ ...meta, content }));
    add("created_at", "::timestamptz", meta.created_at);

    if (colMap.length === 0) return;
    const colNames = colMap.map(([c]) => c).join(", ");
    const placeholders = colMap.map(([, cast], idx) => `$${idx + 1}${cast}`).join(", ");
    const updates = colMap
      .filter(([c]) => c !== "id" && c !== "created_at")
      .map(([c]) => `${c} = EXCLUDED.${c}`)
      .join(", ");

    await client.query(
      `INSERT INTO swarm_artifacts (${colNames}) VALUES (${placeholders})
       ON CONFLICT (id) DO UPDATE SET ${updates || "uri = EXCLUDED.uri"}`,
      colMap.map(([, , v]) => v),
    );
  } finally {
    client.release();
  }
}

export async function deleteArtifactFromPostgres(id: string): Promise<void> {
  if (!isPostgresConfigured()) return;
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    await client.query("DELETE FROM swarm_artifacts WHERE id = $1", [id]);
  } finally {
    client.release();
  }
}

export async function hasProcessedQueueMessage(messageId: string): Promise<boolean> {
  if (!isPostgresConfigured()) return false;
  await ensurePostgresSchema();
  const cols = await getTableColumns("swarm_queue_events");
  const idCol = cols.has("message_id") ? "message_id" : "id";
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    const res = await client.query(
      `SELECT status FROM swarm_queue_events WHERE ${idCol} = $1 LIMIT 1`,
      [messageId],
    );
    return res.rows.length > 0 && res.rows[0].status === "processed";
  } finally {
    client.release();
  }
}

export async function recordQueueEventInPostgres(event: QueueEventRecord): Promise<void> {
  if (!isPostgresConfigured()) return;
  const cols = await getTableColumns("swarm_queue_events");
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    const colMap: Array<[string, string, unknown]> = [];
    const add = (col: string, cast: string, val: unknown) => {
      if (cols.has(col)) colMap.push([col, cast, val]);
    };
    const pk = cols.has("message_id") ? "message_id" : "id";
    add(pk, "", event.message_id);
    add("topic", "", event.topic);
    add("event_type", "", event.event_type);
    add("swarm_id", "", event.swarm_id);
    add("idempotency_key", "", event.idempotency_key ?? null);
    add("status", "", event.status);
    add("delivery_count", "", event.delivery_count);
    add("payload_json", "::jsonb", JSON.stringify(event.payload || {}));
    add("payload", "::jsonb", JSON.stringify(event.payload || {}));
    add("record_json", "::jsonb", JSON.stringify(event));
    add("created_at", "::timestamptz", event.created_at);
    add("processed_at", "::timestamptz", event.processed_at ?? null);

    if (colMap.length === 0) return;
    const colNames = colMap.map(([c]) => c).join(", ");
    const placeholders = colMap.map(([, cast], idx) => `$${idx + 1}${cast}`).join(", ");
    const updates = colMap
      .filter(([c]) => c !== pk && c !== "created_at")
      .map(([c]) => `${c} = EXCLUDED.${c}`)
      .join(", ");

    await client.query(
      `INSERT INTO swarm_queue_events (${colNames}) VALUES (${placeholders})
       ON CONFLICT (${pk}) DO UPDATE SET ${updates || "status = EXCLUDED.status"}`,
      colMap.map(([, , v]) => v),
    );
  } finally {
    client.release();
  }
}

export async function listQueueEventsFromPostgres(
  topic?: string,
  limit = 50,
): Promise<QueueEventRecord[]> {
  if (!isPostgresConfigured()) return [];
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    const res = topic
      ? await client.query(
          "SELECT * FROM swarm_queue_events WHERE topic = $1 ORDER BY created_at DESC LIMIT $2",
          [topic, limit],
        )
      : await client.query(
          "SELECT * FROM swarm_queue_events ORDER BY created_at DESC LIMIT $1",
          [limit],
        );
    return res.rows.map((row) => ({
      message_id: String(row.message_id ?? row.id ?? ""),
      topic: String(row.topic ?? "swarm-events"),
      event_type: String(row.event_type ?? "unknown"),
      swarm_id: String(row.swarm_id ?? "default"),
      idempotency_key: row.idempotency_key ? String(row.idempotency_key) : null,
      status: String(row.status ?? "processed") as QueueEventRecord["status"],
      delivery_count: Number(row.delivery_count ?? 1),
      payload: parseJsonColumn(row.payload_json ?? row.payload, {}),
      created_at: toIso(row.created_at),
      processed_at: row.processed_at ? toIso(row.processed_at) : null,
    }));
  } finally {
    client.release();
  }
}

// --- Unified Integration Tables ---

export async function recordDomainIntelRun(run: DomainIntelRunRecord): Promise<void> {
  if (!isPostgresConfigured()) return;
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    await client.query(
      `INSERT INTO swarm_domain_intel_runs (id, tool, action, target, mode, status, duration_ms, result_json, error, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::timestamptz)
       ON CONFLICT (id) DO NOTHING`,
      [
        run.id,
        run.tool,
        run.action,
        run.target,
        run.mode,
        run.status,
        run.duration_ms,
        JSON.stringify(run.result ?? {}),
        run.error ?? null,
        run.created_at,
      ],
    );
  } finally {
    client.release();
  }
}

export async function listDomainIntelRuns(limit = 30): Promise<DomainIntelRunRecord[]> {
  if (!isPostgresConfigured()) return [];
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    const res = await client.query(
      "SELECT * FROM swarm_domain_intel_runs ORDER BY created_at DESC LIMIT $1",
      [limit],
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      tool: String(r.tool) as DomainIntelRunRecord["tool"],
      action: String(r.action),
      target: String(r.target),
      mode: String(r.mode) as DomainIntelRunRecord["mode"],
      status: String(r.status) as DomainIntelRunRecord["status"],
      duration_ms: Number(r.duration_ms || 0),
      result: parseJsonColumn(r.result_json, {}),
      error: r.error ? String(r.error) : null,
      created_at: toIso(r.created_at),
    }));
  } finally {
    client.release();
  }
}

export async function recordMcpBridgeRun(run: McpBridgeRunRecord): Promise<void> {
  if (!isPostgresConfigured()) return;
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    await client.query(
      `INSERT INTO swarm_mcp_bridge_runs (id, tool, model, mode, status, latency_ms, input_json, output_text, swarm_task_id, error, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11::timestamptz)
       ON CONFLICT (id) DO UPDATE
       SET status = EXCLUDED.status, output_text = EXCLUDED.output_text, error = EXCLUDED.error, latency_ms = EXCLUDED.latency_ms`,
      [
        run.id,
        run.tool,
        run.model,
        run.mode,
        run.status,
        run.latency_ms,
        JSON.stringify(run.input ?? {}),
        run.output_text,
        run.swarm_task_id ?? null,
        run.error ?? null,
        run.created_at,
      ],
    );
  } finally {
    client.release();
  }
}

export async function listMcpBridgeRuns(limit = 25): Promise<McpBridgeRunRecord[]> {
  if (!isPostgresConfigured()) return [];
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    const res = await client.query(
      "SELECT * FROM swarm_mcp_bridge_runs ORDER BY created_at DESC LIMIT $1",
      [limit],
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      tool: String(r.tool),
      model: r.model ? String(r.model) : null,
      mode: String(r.mode) as McpBridgeRunRecord["mode"],
      status: String(r.status) as McpBridgeRunRecord["status"],
      latency_ms: Number(r.latency_ms || 0),
      input: parseJsonColumn(r.input_json, {}),
      output_text: String(r.output_text || ""),
      swarm_task_id: r.swarm_task_id ? String(r.swarm_task_id) : null,
      error: r.error ? String(r.error) : null,
      created_at: toIso(r.created_at),
    }));
  } finally {
    client.release();
  }
}

export async function upsertC2Node(node: C2EdgeNodeRecord): Promise<void> {
  if (!isPostgresConfigured()) return;
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    await client.query(
      `INSERT INTO swarm_c2_nodes (id, label, edge_url, origin_url, tunnel_id, status, http_status, edge_header, latency_ms, last_error, last_checked_at, metadata_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, $12::jsonb)
       ON CONFLICT (id) DO UPDATE
       SET label = EXCLUDED.label,
           edge_url = EXCLUDED.edge_url,
           origin_url = EXCLUDED.origin_url,
           tunnel_id = EXCLUDED.tunnel_id,
           status = EXCLUDED.status,
           http_status = EXCLUDED.http_status,
           edge_header = EXCLUDED.edge_header,
           latency_ms = EXCLUDED.latency_ms,
           last_error = EXCLUDED.last_error,
           last_checked_at = EXCLUDED.last_checked_at,
           metadata_json = EXCLUDED.metadata_json`,
      [
        node.id,
        node.label,
        node.edge_url,
        node.origin_url,
        node.tunnel_id,
        node.status,
        node.http_status,
        node.edge_header,
        node.latency_ms,
        node.last_error,
        node.last_checked_at,
        JSON.stringify(node.metadata || {}),
      ],
    );
  } finally {
    client.release();
  }
}

export async function listC2Nodes(): Promise<C2EdgeNodeRecord[]> {
  if (!isPostgresConfigured()) return [];
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    const res = await client.query("SELECT * FROM swarm_c2_nodes ORDER BY label ASC");
    return res.rows.map((r) => ({
      id: String(r.id),
      label: String(r.label),
      edge_url: String(r.edge_url),
      origin_url: String(r.origin_url),
      tunnel_id: r.tunnel_id ? String(r.tunnel_id) : null,
      status: String(r.status || "unknown") as C2EdgeNodeRecord["status"],
      http_status: r.http_status !== null && r.http_status !== undefined ? Number(r.http_status) : null,
      edge_header: r.edge_header ? String(r.edge_header) : null,
      latency_ms: r.latency_ms !== null && r.latency_ms !== undefined ? Number(r.latency_ms) : null,
      last_error: r.last_error ? String(r.last_error) : null,
      last_checked_at: r.last_checked_at ? toIso(r.last_checked_at) : null,
      metadata: parseJsonColumn(r.metadata_json, {}),
    }));
  } finally {
    client.release();
  }
}

export async function recordC2Probe(probe: C2ProbeRecord): Promise<void> {
  if (!isPostgresConfigured()) return;
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    await client.query(
      `INSERT INTO swarm_c2_probes (id, node_id, url, status, http_status, latency_ms, cf_ray, edge_header, error, checked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz)`,
      [
        probe.id,
        probe.node_id,
        probe.url,
        probe.status,
        probe.http_status,
        probe.latency_ms,
        probe.cf_ray,
        probe.edge_header,
        probe.error,
        probe.checked_at,
      ],
    );
  } finally {
    client.release();
  }
}

export async function listC2Probes(limit = 30): Promise<C2ProbeRecord[]> {
  if (!isPostgresConfigured()) return [];
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    const res = await client.query(
      "SELECT * FROM swarm_c2_probes ORDER BY checked_at DESC LIMIT $1",
      [limit],
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      node_id: String(r.node_id),
      url: String(r.url),
      status: String(r.status) as C2ProbeRecord["status"],
      http_status: r.http_status !== null && r.http_status !== undefined ? Number(r.http_status) : null,
      latency_ms: Number(r.latency_ms || 0),
      cf_ray: r.cf_ray ? String(r.cf_ray) : null,
      edge_header: r.edge_header ? String(r.edge_header) : null,
      error: r.error ? String(r.error) : null,
      checked_at: toIso(r.checked_at),
    }));
  } finally {
    client.release();
  }
}

export async function upsertProjectConnection(conn: ProjectConnectionRecord): Promise<void> {
  if (!isPostgresConfigured()) return;
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    await client.query(
      `INSERT INTO swarm_project_connections (id, kind, name, repo, url, status, config_json, last_sync_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz, $9::timestamptz)
       ON CONFLICT (id) DO UPDATE
       SET kind = EXCLUDED.kind,
           name = EXCLUDED.name,
           repo = EXCLUDED.repo,
           url = EXCLUDED.url,
           status = EXCLUDED.status,
           config_json = EXCLUDED.config_json,
           last_sync_at = EXCLUDED.last_sync_at,
           updated_at = EXCLUDED.updated_at`,
      [
        conn.id,
        conn.kind,
        conn.name,
        conn.repo,
        conn.url,
        conn.status,
        JSON.stringify(conn.config || {}),
        conn.last_sync_at,
        conn.updated_at,
      ],
    );
  } finally {
    client.release();
  }
}

export async function listProjectConnections(): Promise<ProjectConnectionRecord[]> {
  if (!isPostgresConfigured()) return [];
  await ensurePostgresSchema();
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    const res = await client.query(
      "SELECT * FROM swarm_project_connections ORDER BY kind ASC, name ASC",
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind) as ProjectConnectionRecord["kind"],
      name: String(r.name),
      repo: r.repo ? String(r.repo) : null,
      url: String(r.url),
      status: String(r.status || "configured"),
      config: parseJsonColumn(r.config_json, {}),
      last_sync_at: r.last_sync_at ? toIso(r.last_sync_at) : null,
      updated_at: toIso(r.updated_at),
    }));
  } finally {
    client.release();
  }
}
