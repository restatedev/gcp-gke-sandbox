// Locates the review governance engine in a checkout and outputs its path and a digest of
// its scripts, so a run shows which engine it used.
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const engine = dirname(fileURLToPath(import.meta.url));
const files = ["approval.ts", "approval-gate.ts", "pullfrog.ts", "risk-tier.ts", "runtime.ts"].map((name) =>
  resolve(engine, name),
);

const hash = createHash("sha256");
for (const file of files) {
  const contents = readFileSync(file);
  hash.update(`${contents.length}:`).update(contents);
}
const digest = hash.digest("hex");
if (!process.env.GITHUB_OUTPUT) throw new Error("GITHUB_OUTPUT is required");
appendFileSync(process.env.GITHUB_OUTPUT, `path=${engine}\ndigest=${digest}\n`);
