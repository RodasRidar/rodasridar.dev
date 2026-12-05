/**
 * Lazy Neon clients. Nothing here runs at import time, so `next build` works without credentials.
 * No Proxy: libraries that introspect the client hang on one.
 *
 * - `getDb()` is the pooled HTTP client (DATABASE_URL) for runtime retrieval queries.
 * - `connectDirect()` is a session on DATABASE_URL_UNPOOLED, for migrations, index builds and anything
 *   that needs session state. The pooled connection is PgBouncer in transaction mode and cannot run `SET`.
 */
import { Client, neon } from "@neondatabase/serverless";
import { existsSync } from "node:fs";

type Sql = ReturnType<typeof neon>;
let pooled: Sql | undefined;

/** Bare Node scripts do not get Next.js env loading; read `.env.local` if it exists. Never writes it. */
export function loadLocalEnv(path = ".env.local"): void {
  if (existsSync(path)) process.loadEnvFile(path);
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export function getDb(): Sql {
  pooled ??= neon(requireEnv("DATABASE_URL"));
  return pooled;
}

export async function connectDirect(): Promise<Client> {
  const client = new Client({ connectionString: requireEnv("DATABASE_URL_UNPOOLED") });
  await client.connect();
  return client;
}
