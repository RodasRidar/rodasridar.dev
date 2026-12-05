import { connectDirect } from "../lib/db/client.ts";
import { loadLocalEnv } from "../lib/db/local-env.ts";
import { runMigrations } from "../lib/db/migrate.ts";

loadLocalEnv();
const client = await connectDirect();
try {
  const plan = await runMigrations(client, "db/migrations");
  for (const m of plan.skipped) console.log(`skipped  ${m.name} (already applied)`);
  for (const m of plan.pending) console.log(`applied  ${m.name}`);
  console.log(`migrations: ${plan.pending.length} applied, ${plan.skipped.length} skipped`);
} finally {
  await client.end();
}
