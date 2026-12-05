/**
 * Lazy Neon clients. Nothing here runs at import time, so `next build` works without credentials.
 * No Proxy: libraries that introspect the client hang on one.
 *
 * - `getDb()` is the pooled HTTP client (DATABASE_URL) for runtime retrieval queries.
 * - `connectDirect()` is a session on DATABASE_URL_UNPOOLED, for migrations, index builds and anything
 *   that needs session state. The pooled connection is PgBouncer in transaction mode and cannot run `SET`.
 *
 * This module touches NO filesystem, on purpose: a route handler imports it, and Turbopack traces the whole
 * project into the server bundle when it finds a filesystem call on a non-literal path. `.env.local` loading
 * lives in `local-env.ts` for that reason, and `tests/db-pure.test.ts` pins it.
 */
import { Client, neon } from "@neondatabase/serverless";

type Sql = ReturnType<typeof neon>;
let pooled: Sql | undefined;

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
