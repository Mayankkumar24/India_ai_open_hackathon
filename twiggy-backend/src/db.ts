import { readFileSync, existsSync } from "node:fs";
import { Pool } from "pg";
import { PGlite } from "@electric-sql/pglite";

if (existsSync(".env")) process.loadEnvFile();
const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL })
  : null;
const local = pool ? null : new PGlite(process.env.LOCAL_DB || "./.local");
export type Query = (
  sql: string,
  args?: unknown[],
) => Promise<Record<string, any>[]>;
export async function tx<T>(work: (q: Query) => Promise<T>): Promise<T> {
  if (local)
    return local.transaction((t) =>
      work(async (s, a) => (await t.query<Record<string, any>>(s, a)).rows),
    );
  const c = await pool!.connect();
  try {
    await c.query("BEGIN");
    const result = await work(async (s, a) => (await c.query(s, a)).rows);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
export async function seed() {
  await tx(async (q) => {
    for (const sql of readFileSync("schema.sql", "utf8").split(";"))
      if (sql.trim()) await q(sql);
    for (const [table, key] of [
      ["restaurants", "city"],
      ["dishes", "restaurant_id"],
    ]) {
      const data = readFileSync("data/" + table + ".json", "utf8");
      await q(
        `INSERT INTO ${table} SELECT j->>'id',j->>'${key}',j FROM jsonb_array_elements($1::jsonb) j ON CONFLICT DO NOTHING`,
        [data],
      );
    }
  });
}
export async function close() {
  if (local) await local.close();
  else await pool!.end();
}
