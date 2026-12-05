import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "@neondatabase/serverless";

export type Migration = { version: number; name: string };
export type MigrationPlan = { pending: Migration[]; skipped: Migration[] };

/** `0001_create_x.sql` -> version 1, name `0001_create_x`. Anything else is not a migration. */
export function parseMigrationFilename(file: string): Migration | null {
  const match = /^(\d{4,})_[a-z0-9_]+\.sql$/.exec(file);
  return match ? { version: Number(match[1]), name: file.slice(0, -4) } : null;
}

export function planMigrations(files: readonly string[], applied: ReadonlySet<string>): MigrationPlan {
  const all = files.map(parseMigrationFilename).filter((m): m is Migration => m !== null);
  const seen = new Set<number>();
  for (const m of all) {
    if (seen.has(m.version)) throw new Error(`duplicate migration version ${m.version}`);
    seen.add(m.version);
  }
  all.sort((a, b) => a.version - b.version);
  return { pending: all.filter((m) => !applied.has(m.name)), skipped: all.filter((m) => applied.has(m.name)) };
}

/** Applies pending migrations, each in its own transaction, recording it in `schema_migrations`. */
export async function runMigrations(client: Client, dir: string): Promise<MigrationPlan> {
  await client.query(
    "create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())",
  );
  const rows = (await client.query("select name from schema_migrations")).rows as { name: string }[];
  const plan = planMigrations(readdirSync(dir), new Set(rows.map((r) => r.name)));
  for (const m of plan.pending) {
    const sql = readFileSync(join(dir, `${m.name}.sql`), "utf8");
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query("insert into schema_migrations (name) values ($1)", [m.name]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  }
  return plan;
}
