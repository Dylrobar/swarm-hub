import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "@neondatabase/serverless";

async function main() {
  const conn =
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.DATABASE_URL_UNPOOLED ||
    process.env.POSTGRES_URL_NON_POOLING;

  if (!conn) {
    console.error("Missing DATABASE_URL / POSTGRES_URL environment variable.");
    process.exit(1);
  }

  const schemaPath = path.resolve(process.cwd(), "lib/schema.json");
  const statements = JSON.parse(readFileSync(schemaPath, "utf8"));
  const pool = new Pool({ connectionString: conn });
  const client = await pool.connect();

  try {
    for (const stmt of statements) {
      await client.query(stmt);
    }
    console.log(`Applied ${statements.length} Neon Postgres schema statements.`);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
