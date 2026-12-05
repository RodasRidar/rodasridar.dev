/**
 * `.env.local` loading for bare Node processes (scripts and tests).
 *
 * Deliberately NOT in `lib/db/client.ts`. Turbopack's static analysis reported that a filesystem call on a
 * non-literal path "causes the whole project to be traced and included in the output", so once a route
 * handler imported the client, every source file and the public folder would be bundled into the server.
 * Keeping it here means the runtime client's module graph touches no filesystem at all. A test pins that.
 *
 * Next.js loads `.env.local` itself, so nothing under `app/` ever needs this.
 */
import { existsSync } from "node:fs";

/** Reads `.env.local` if it exists. Never writes it. */
export function loadLocalEnv(path = ".env.local"): void {
  if (existsSync(path)) process.loadEnvFile(path);
}
