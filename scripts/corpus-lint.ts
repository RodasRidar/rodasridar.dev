import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lintCorpus } from "../lib/corpus/lint.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "content", "corpus");

const report = lintCorpus(root, {
  committedDenylistPath: join(root, "denylist.json"),
  localDenylistPath: join(root, "denylist.local.json"),
});

for (const failure of report.failures) {
  console.error(`FAIL ${failure.file} [${failure.field}]: ${failure.message}`);
}

console.log(
  `corpus:lint ${report.failures.length === 0 ? "OK" : "FAILED"} — ${report.filesChecked} files checked, ` +
    `${report.failures.length} failures, ${report.denylistSummary}`,
);

process.exit(report.failures.length === 0 ? 0 : 1);
