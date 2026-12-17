// How the governance engine reads Pullfrog's output. Pullfrog posts GitHub reviews as
// `pullfrog[bot]`, which no one but the Pullfrog app can edit, and opens each review body with a
// callout that states its verdict. README.md in this directory lists the formats this relies on.
import { type ChangedFile, globMatches } from "./approval-gate.ts";

export const PULLFROG_REVIEWER = "pullfrog[bot]";
export const PULLFROG_THREAD_AUTHOR = "pullfrog";
export const PULLFROG_CHECK = "pullfrog";
export const PULLFROG_APP = "pullfrog";

export type Verdict = "clean" | "minor" | "important" | "caution" | "unrecognised";
// Least to most severe. An opener that cannot be read counts as the worst, so it never passes for clean.
const SEVERITY: Verdict[] = ["clean", "minor", "important", "caution", "unrecognised"];

// Pullfrog runs coding agents on the PR checkout, so any agent configuration there can steer its review.
export const PULLFROG_INSTRUCTIONS = [
  "**/AGENTS.md",
  "**/AGENTS.override.md",
  "**/CLAUDE.md",
  "**/CLAUDE.local.md",
  "docs/review/**",
  ".github/pullfrog/**",
  ".claude/**",
  ".agents/**",
  ".codex/**",
  ".mcp.json",
];

export interface PullfrogReview {
  user?: { login?: string } | null;
  commit_id?: string;
  submitted_at?: string;
  body?: string | null;
}

export function classify(body: string): Verdict {
  const opener = body.trimStart().split("\n", 1)[0];
  if (/^>\s*✅/.test(opener)) return "clean";
  if (/^>\s*ℹ/.test(opener)) return "minor";
  if (/^>\s*\[!IMPORTANT\]/.test(opener)) return "important";
  if (/^>\s*\[!CAUTION\]/.test(opener)) return "caution";
  return "unrecognised";
}

// The verdict on a commit is the most severe of its reviews, so a later run that anyone can
// start, for example with a prompt asking for a clean verdict, cannot hide an earlier finding.
export function mostSevere(verdicts: Verdict[]): Verdict | undefined {
  return verdicts.reduce<Verdict | undefined>(
    (worst, v) => (!worst || SEVERITY.indexOf(v) > SEVERITY.indexOf(worst) ? v : worst),
    undefined,
  );
}

// The gates a review can ask a person to decide, by name.
export function decisionsIn(body: string): string[] {
  return ["blast radius", "team consensus"].filter((kind) =>
    new RegExp(`^\\s*Human decision: ${kind}:`, "m").test(body),
  );
}

// Any request for a human decision, including a gate this engine does not know by name yet.
export function asksForDecision(body: string): boolean {
  return /^\s*Human decision:/m.test(body);
}

// Pullfrog's reviews with a body, newest first. Thread replies leave reviews with an empty
// body, which carry no verdict.
export function pullfrogReviews<R extends PullfrogReview>(reviews: R[]): (R & { body: string })[] {
  return reviews
    .filter((r): r is R & { body: string } => r.user?.login === PULLFROG_REVIEWER && !!r.body?.trim())
    .sort((a, b) => (b.submitted_at ?? "").localeCompare(a.submitted_at ?? ""));
}

// A rename touches both names.
export function changesInstructions(files: ChangedFile[]): boolean {
  return files.some((f) =>
    [f.filename, f.previous_filename].some((path) => path && PULLFROG_INSTRUCTIONS.some((g) => globMatches(g, path))),
  );
}
