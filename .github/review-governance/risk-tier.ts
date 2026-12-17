// Sorts each PR head into a risk tier and approves tier green as github-actions[bot], so a change
// that needs no human judgement can merge on Pullfrog's clean review. Tier red is code-owned and
// tier amber needs a person for another reason; neither is approved. Everything the decision reads
// comes from the GitHub API, and the rules and CODEOWNERS come from the default branch, so a PR
// cannot loosen the limits it is judged by. README.md in this directory explains the tiers.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  approve,
  BOT,
  dismissRiskTierApprovals,
  listReviews,
  readCodeOwners,
  type Review,
  RISK_TIER_PREFIX,
} from "./approval.ts";
import {
  type ApprovalRules,
  type ChangedFile,
  codeOwnersOf,
  DEFAULT_RULES_FILE,
  dependencyPaths,
  evaluateGate,
  listChangedFiles,
  parseRules,
} from "./approval-gate.ts";
import {
  asksForDecision,
  changesInstructions,
  classify,
  decisionsIn,
  mostSevere,
  PULLFROG_APP,
  PULLFROG_CHECK,
  pullfrogReviews,
  type Verdict,
} from "./pullfrog.ts";

export type Tier = "green" | "amber" | "red";
export type PullfrogCheck = "success" | "running" | "failed" | "missing" | "unreadable";

export interface PullRequestState {
  open: boolean;
  draft: boolean;
  fork: boolean;
  base: string;
  defaultBranch: string;
  author: string;
  authorIsApp: boolean;
  // The PR's author_association: OWNER or MEMBER for members of the repository's organization.
  authorAssociation: string;
}

// The repository is public, so anyone can open a PR. Only an organization member's PR can be green.
// GitHub can report a member whose membership is private as CONTRIBUTOR; that PR is amber, which
// errs towards asking a person.
const MEMBER_ASSOCIATIONS = ["OWNER", "MEMBER"];

export interface CheckRun {
  name?: string;
  status?: string;
  conclusion?: string | null;
  completed_at?: string | null;
  app?: { slug?: string } | null;
}

// An input left undefined could not be read, and counts against the PR.
export interface TierInputs {
  head: string;
  pr: PullRequestState;
  files?: ChangedFile[];
  rules?: ApprovalRules;
  codeowners?: string;
  reviews?: Review[];
  checkRuns?: CheckRun[];
}

export interface TierDecision {
  tier: Tier;
  reasons: string[];
  // Who can give the code-owner review a red head needs.
  owners: string[];
  pullfrog: { verdict: Verdict | "none"; check: PullfrogCheck; decisions: string[] };
}

export function decideTier(inputs: TierInputs): TierDecision {
  const { head, pr, files, rules, codeowners, reviews, checkRuns } = inputs;
  const reasons: string[] = [];
  const unread = (what: string) => reasons.push(`${what} could not be read`);
  if (!pr.open) reasons.push("the PR is closed");
  if (pr.draft) reasons.push("the PR is a draft");
  if (pr.fork) reasons.push("the PR comes from a fork");
  if (pr.authorIsApp) reasons.push(`an app (${pr.author}) opened it, and a person has to review an app's PR`);
  else if (!MEMBER_ASSOCIATIONS.includes(pr.authorAssociation)) {
    reasons.push(`its author ${pr.author} is not an organization member (${pr.authorAssociation || "unknown"})`);
  }
  if (pr.base !== pr.defaultBranch)
    reasons.push(`the PR targets ${pr.base}; only PRs into ${pr.defaultBranch} can be tier green`);

  let owned: string[] = [];
  let owners: string[] = [];
  if (!files) unread("the changed files");
  else {
    const paths = [...new Set(files.flatMap((f) => [f.filename, f.previous_filename ?? f.filename]))];
    if (codeowners === undefined) unread("CODEOWNERS");
    else {
      const byPath = codeOwnersOf(codeowners, paths);
      owned = [...byPath.keys()].sort();
      owners = [...new Set([...byPath.values()].flat())].sort();
    }
    if (!rules) unread(DEFAULT_RULES_FILE);
    else {
      reasons.push(...evaluateGate(rules, files).reasons);
      const dependencies = dependencyPaths(rules, files);
      if (dependencies.length > 0) {
        reasons.push(`it changes dependency manifests or lockfiles: ${dependencies.slice(0, 5).join(", ")}`);
      }
    }
    if (changesInstructions(files)) reasons.push("it changes files Pullfrog reads as review instructions");
  }
  if (owned.length > 0) reasons.unshift(`it changes code-owned paths: ${owned.slice(0, 5).join(", ")}`);

  const check = pullfrogCheck(checkRuns);
  const checkReasons: Record<Exclude<PullfrogCheck, "success">, string> = {
    running: "Pullfrog's check is still running on this commit",
    failed: "Pullfrog's check on this commit did not succeed",
    missing: "Pullfrog's check has not run on this commit",
    unreadable: "Pullfrog's check runs could not be read",
  };
  if (check !== "success") reasons.push(checkReasons[check]);

  let verdict: Verdict | undefined;
  let decisions: string[] = [];
  if (!reviews) unread("the PR's reviews");
  else {
    const byPullfrog = pullfrogReviews(reviews);
    verdict = mostSevere(byPullfrog.filter((r) => r.commit_id === head).map((r) => classify(r.body)));
    if (!verdict) reasons.push("Pullfrog has not reviewed this commit");
    else if (verdict !== "clean") reasons.push(`Pullfrog's verdict on this commit is ${verdict}`);
    // A later review does not settle a question a person was asked to decide.
    const asking = byPullfrog.filter((r) => asksForDecision(r.body));
    if (asking.length > 0) {
      const commits = [...new Set(asking.map((r) => (r.commit_id ?? "unknown").slice(0, 8)))];
      reasons.push(`Pullfrog asked for a human decision on ${commits.join(", ")}`);
    }
    decisions = [...new Set(asking.flatMap((r) => decisionsIn(r.body)))];
  }

  const tier: Tier = owned.length > 0 ? "red" : reasons.length > 0 ? "amber" : "green";
  return { tier, reasons, owners, pullfrog: { verdict: verdict ?? "none", check, decisions } };
}

// Only Pullfrog's own app can create its check run. A rerun replaces a failed run, so the newest
// finished run decides, and any run still going means the review is not final.
function pullfrogCheck(runs: CheckRun[] | undefined): PullfrogCheck {
  if (!runs) return "unreadable";
  const own = runs.filter((r) => r.name === PULLFROG_CHECK && r.app?.slug === PULLFROG_APP);
  if (own.length === 0) return "missing";
  if (own.some((r) => r.status !== "completed")) return "running";
  const newest = own.sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""))[0];
  return newest.conclusion === "success" ? "success" : "failed";
}

const RISK_TIER_CHECK = "Risk tier";
const MEANING: Record<Tier, string> = {
  red: "needs a code owner",
  amber: "needs a person",
  green: "needs no person",
};
const GREEN_EXPLANATION =
  "An organization member opened it from this repository, Pullfrog's review of this commit is clean, no " +
  "review asks for a human decision, and the change stays inside the approval limits without touching " +
  "code-owned paths or review instructions.";
const APPROVAL_REASON = `${RISK_TIER_PREFIX} ${GREEN_EXPLANATION}`;

type Action = Awaited<ReturnType<typeof approve>> | "none";

// What the head still needs before it can merge, besides required checks.
function requirement(decision: TierDecision, mode: "on" | "off", approved: boolean): string {
  switch (decision.tier) {
    case "red":
      return (
        `an approval from a code owner other than the author (${decision.owners.map((o) => `\`${o}\``).join(", ")}).`
      );
    case "amber":
      return "an approval from a person with write access.";
    case "green":
      return approved
        ? "nothing more; this workflow approved the head."
        : mode === "off"
          ? "an approval from a person with write access, while approvals are off."
          : "an approval from a person with write access, or the next evaluation of the PR.";
  }
}

// The explanation a reader sees on the PR, as the title and summary of the Risk tier check run.
function explain(
  decision: TierDecision,
  mode: "on" | "off",
  action: Action,
  head: string,
): { title: string; summary: string } {
  const commit = head.slice(0, 8);
  const approved = action === "approved" || action === "already-approved";
  const outcome = approved
    ? `approved ${commit}`
    : decision.tier !== "green"
      ? "not approved"
      : mode === "off"
        ? "not approved, approvals are off"
        : "not approved, the PR changed during the evaluation";
  const { verdict, check, decisions } = decision.pullfrog;
  const summary = [
    `**To merge:** ${requirement(decision, mode, approved)}`,
    decision.tier === "green"
      ? GREEN_EXPLANATION
      : `Why ${commit} is not green:\n\n` +
        // Reasons quote changed paths, which the PR author chooses.
        decision.reasons.map((reason) => `- ${reason.replace(/[\r\n]+/g, " ")}`).join("\n"),
    `Pullfrog: verdict ${verdict}, check ${check}` +
      (decisions.length > 0 ? `, human decision asked on ${decisions.join(", ")}.` : "."),
    `Approvals are \`${mode}\` (repository variable RISK_TIER_APPROVALS). ` +
      "The tiers are explained in .github/review-governance/README.md.",
  ].join("\n\n");
  return { title: `${decision.tier}: ${MEANING[decision.tier]}, ${outcome}`, summary };
}

function gh(args: string[]): string {
  return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

function output(name: string, value: string): void {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

function pullRequestNumber(value: string | undefined): string {
  if (!value || !/^[1-9]\d*$/.test(value)) throw new Error(`Not a pull request number: ${JSON.stringify(value)}`);
  return value;
}

// A check_run event names only a commit, and the same commit can head several PRs.
function targets(): string[] {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH!, "utf8"));
  const repo = process.env.GITHUB_REPOSITORY!;
  switch (process.env.GITHUB_EVENT_NAME) {
    case "pull_request_target":
      return [pullRequestNumber(String(event.pull_request?.number))];
    case "workflow_dispatch":
      return [pullRequestNumber(process.env.INPUT_PR)];
    case "check_run": {
      const run = event.check_run;
      if (run?.name !== PULLFROG_CHECK || run.app?.slug !== PULLFROG_APP) return [];
      if (!/^[0-9a-f]{40}$/.test(run.head_sha)) throw new Error("The check run has no commit");
      return gh([
        "api",
        `repos/${repo}/commits/${run.head_sha}/pulls`,
        "--paginate",
        "--jq",
        `.[] | select(.state == "open" and .head.sha == "${run.head_sha}") | .number`,
      ])
        .split("\n")
        .filter(Boolean)
        .map(pullRequestNumber);
    }
    default:
      throw new Error(`Unexpected event ${process.env.GITHUB_EVENT_NAME}`);
  }
}

// Informational: the check is neutral, never required, and a failure to post it leaves the
// approval decision untouched. GitHub sends no check_run event for a check created with the
// workflow's token, so it cannot start this workflow again.
function publishCheck(repo: string, head: string, { title, summary }: { title: string; summary: string }): void {
  try {
    execFileSync("gh", ["api", "-X", "POST", `repos/${repo}/check-runs`, "--input", "-"], {
      input: JSON.stringify({
        name: RISK_TIER_CHECK,
        head_sha: head,
        status: "completed",
        conclusion: "neutral",
        details_url: `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`,
        output: { title, summary },
      }),
      encoding: "utf8",
    });
  } catch (error) {
    console.warn(
      `Could not post the ${RISK_TIER_CHECK} check: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const REQUIREMENTS_MARKER = "<!-- risk-tier:requirements -->";

// Every PR gets one comment with the same explanation as the Risk tier check run, because the
// check run is easy to miss and an author should see why a head was or was not approved. Every
// evaluation edits the comment in place, so it never goes stale or multiplies.
function updateRequirementsComment(
  repo: string,
  pr: string,
  head: string,
  { title, summary }: { title: string; summary: string },
): void {
  try {
    const existing = gh([
      "api",
      `repos/${repo}/issues/${pr}/comments`,
      "--paginate",
      "--jq",
      `.[] | select(.user.login == "${BOT}" and (.body | startswith("${REQUIREMENTS_MARKER}"))) | {id, body} | @json`,
    ])
      .split("\n")
      .filter(Boolean)
      .map((row) => JSON.parse(row) as { id: number; body: string })[0];
    const body = [
      REQUIREMENTS_MARKER,
      `**Risk tier for \`${head.slice(0, 8)}\`: ${title}**`,
      "",
      summary,
      "",
      "_This comment is updated on every evaluation of the PR._",
    ].join("\n");
    if (existing?.body === body) return;
    const [method, endpoint] = existing
      ? ["PATCH", `repos/${repo}/issues/comments/${existing.id}`]
      : ["POST", `repos/${repo}/issues/${pr}/comments`];
    execFileSync("gh", ["api", "-X", method, endpoint, "--input", "-"], {
      input: JSON.stringify({ body }),
      encoding: "utf8",
    });
  } catch (error) {
    console.warn(
      `Could not update the merge requirements comment: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function readOrUndefined<T>(what: string, read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    console.warn(`Could not read ${what}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

async function evaluate(pr: string): Promise<void> {
  const repo = process.env.GITHUB_REPOSITORY!;
  const mode = process.env.RISK_TIER_APPROVALS === "on" ? "on" : "off";
  const pull = JSON.parse(gh(["api", `repos/${repo}/pulls/${pr}`]));
  const head: string = pull.head.sha;
  const defaultBranch: string = pull.base.repo.default_branch;
  output("head", head);

  // Every check run on the head goes into the record, so the shadow period shows the name and
  // app Pullfrog's check really has.
  const checkRuns = readOrUndefined("the head's check runs", () =>
    gh([
      "api",
      `repos/${repo}/commits/${head}/check-runs?per_page=100`,
      "--paginate",
      "--jq",
      ".check_runs[] | {name, status, conclusion, completed_at, app: {slug: .app.slug}} | @json",
    ])
      .split("\n")
      .filter(Boolean)
      .map((row) => JSON.parse(row) as CheckRun),
  );
  const decision = decideTier({
    head,
    pr: {
      open: pull.state === "open",
      draft: !!pull.draft,
      fork: pull.head.repo?.full_name !== pull.base.repo.full_name,
      base: pull.base.ref,
      defaultBranch,
      author: pull.user.login,
      authorIsApp: pull.user.type === "Bot",
      authorAssociation: String(pull.author_association ?? ""),
    },
    files: readOrUndefined("the changed files", () => listChangedFiles(repo, pr)),
    rules: readOrUndefined(DEFAULT_RULES_FILE, () =>
      parseRules(
        gh([
          "api",
          "-H",
          "Accept: application/vnd.github.raw",
          `repos/${repo}/contents/${DEFAULT_RULES_FILE}?ref=${encodeURIComponent(defaultBranch)}`,
        ]),
      ),
    ),
    codeowners: readOrUndefined("CODEOWNERS", () => readCodeOwners(repo, defaultBranch)),
    reviews: readOrUndefined("the PR's reviews", () => listReviews(repo, pr)),
    checkRuns,
  });

  // Withdraw first, so a failure to approve never leaves an approval that no longer applies.
  const approvable = mode === "on" && decision.tier === "green";
  const dismissed = dismissRiskTierApprovals(
    repo,
    pr,
    mode === "on"
      ? `Risk tier: this approval does not cover the PR's head ${head.slice(0, 8)} as tier green.`
      : "Risk tier approvals are off (repository variable RISK_TIER_APPROVALS).",
    (review) => approvable && review.commit_id === head,
  );
  const action: Action = approvable ? await approve(repo, pr, head, APPROVAL_REASON) : "none";
  const explanation = explain(decision, mode, action, head);
  publishCheck(repo, head, explanation);
  updateRequirementsComment(repo, pr, head, explanation);

  const record = {
    pr: Number(pr),
    head,
    tier: decision.tier,
    reasons: decision.reasons,
    mode,
    author: { login: pull.user.login, association: pull.author_association ?? null },
    pullfrog: decision.pullfrog,
    check_runs: checkRuns ?? null,
    action,
    dismissed,
    event: process.env.GITHUB_EVENT_NAME,
    evaluated_at: new Date().toISOString(),
  };
  if (process.env.RISK_TIER_OUT) {
    mkdirSync(process.env.RISK_TIER_OUT, { recursive: true });
    writeFileSync(join(process.env.RISK_TIER_OUT, "risk-tier.json"), `${JSON.stringify(record, null, 2)}\n`);
  }
  const summary = [
    `### PR #${pr}: ${explanation.title}`,
    "",
    explanation.summary,
    dismissed.length > 0 ? `\nDismissed ${dismissed.length} risk tier approval(s).` : "",
  ].join("\n");
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  // One JSON line, so text from the PR cannot start a line that the runner reads as a command.
  console.log(JSON.stringify(record));
}

if (process.argv.includes("--targets")) output("prs", JSON.stringify(targets().map(Number)));
const evaluateFlag = process.argv.indexOf("--evaluate");
if (evaluateFlag >= 0) await evaluate(pullRequestNumber(process.argv[evaluateFlag + 1]));
