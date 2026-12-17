import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import { parseRules } from "./approval-gate.ts";
import { decideTier, type Tier, type TierInputs } from "./risk-tier.ts";

const root = resolve(import.meta.dirname, "../..");
const head = "a".repeat(40);
const earlier = "b".repeat(40);
const rulesText = readFileSync(join(root, ".github/agent-review-approval.json"), "utf8");
const codeownersText = readFileSync(join(root, ".github/CODEOWNERS"), "utf8");

function pullfrog(body: string, commit = head, at = "2026-11-19T10:00:00Z") {
  return { user: { login: "pullfrog[bot]" }, state: "COMMENTED", commit_id: commit, submitted_at: at, body };
}
const clean = "> ✅ No issues found.";
const important = "> [!IMPORTANT]\n> Two findings must be addressed.";
const check = (overrides: object = {}) => ({
  name: "pullfrog",
  status: "completed",
  conclusion: "success",
  completed_at: "2026-11-19T10:01:00Z",
  app: { slug: "pullfrog" },
  ...overrides,
});
const file = (filename: string, overrides: object = {}) => ({ filename, additions: 10, deletions: 2, ...overrides });

const base: TierInputs = {
  head,
  pr: {
    open: true,
    draft: false,
    fork: false,
    base: "main",
    defaultBranch: "main",
    author: "engineer",
    authorIsApp: false,
    authorAssociation: "MEMBER",
  },
  files: [file("monitoring.tf")],
  rules: parseRules(rulesText),
  codeowners: codeownersText,
  reviews: [pullfrog(clean)],
  checkRuns: [check()],
};

function expectTier(overrides: Partial<TierInputs>, tier: Tier, reason: string) {
  const decision = decideTier({ ...base, ...overrides });
  assert.equal(decision.tier, tier, decision.reasons.join("\n"));
  assert.match(decision.reasons.join("\n"), new RegExp(reason.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
}

describe("risk tier decision", () => {
  test("a clean, small, unprotected change by a member is tier green", () => {
    assert.deepEqual(decideTier(base), {
      tier: "green",
      reasons: [],
      owners: [],
      pullfrog: { verdict: "clean", check: "success", decisions: [] },
    });
  });

  test("an owner of the organization can be tier green", () => {
    assert.equal(decideTier({ ...base, pr: { ...base.pr, authorAssociation: "OWNER" } }).tier, "green");
  });

  const cases: [string, Partial<TierInputs>, Tier, string][] = [
    ["code-owned workflow", { files: [file(".github/workflows/validate.yaml")] }, "red", "code-owned paths: .github/workflows/validate.yaml"],
    ["the engine itself", { files: [file(".github/review-governance/risk-tier.ts")] }, "red", "code-owned"],
    ["CODEOWNERS itself", { files: [file(".github/CODEOWNERS")] }, "red", "code-owned"],
    ["IAM definitions", { files: [file("workload_identity.tf")] }, "red", "code-owned paths: workload_identity.tf"],
    ["rename out of a code-owned path", { files: [file("iam.tf", { previous_filename: "gar.tf" })] }, "red", "code-owned"],
    ["human-approval path", { files: [file("linkerd.tf")] }, "amber", "paths that need human approval: linkerd.tf"],
    ["over the line limit", { files: [file("monitoring.tf", { additions: 390, deletions: 20 })] }, "amber", "above the 400-line limit"],
    ["provider pins", { files: [file("versions.tf")] }, "amber", "dependency manifests or lockfiles: versions.tf"],
    ["review instructions", { files: [file(".claude/settings.json")] }, "amber", "files Pullfrog reads as review instructions"],
    ["minor findings", { reviews: [pullfrog("> ℹ️ Minor suggestions only.")] }, "amber", "verdict on this commit is minor"],
    [
      "most severe review of the head",
      { reviews: [pullfrog(clean, head, "2026-11-19T11:00:00Z"), pullfrog(important)] },
      "amber",
      "verdict on this commit is important",
    ],
    ["unrecognised opener", { reviews: [pullfrog("Thanks!")] }, "amber", "verdict on this commit is unrecognised"],
    [
      "decision on an older commit",
      { reviews: [pullfrog(clean), pullfrog(`${clean}\n\nHuman decision: blast radius: shared rollout.`, earlier)] },
      "amber",
      "human decision on bbbbbbbb",
    ],
    ["only an older commit reviewed", { reviews: [pullfrog(clean, earlier)] }, "amber", "has not reviewed this commit"],
    [
      "a clean review by anyone but Pullfrog",
      { reviews: [{ ...pullfrog(clean), user: { login: "engineer" } }] },
      "amber",
      "has not reviewed this commit",
    ],
    ["check still running", { checkRuns: [check({ status: "in_progress", conclusion: null })] }, "amber", "still running"],
    ["check failed", { checkRuns: [check({ conclusion: "failure" })] }, "amber", "did not succeed"],
    ["no check", { checkRuns: [] }, "amber", "has not run on this commit"],
    ["a check of the same name from another app", { checkRuns: [check({ app: { slug: "github-actions" } })] }, "amber", "has not run"],
    ["draft", { pr: { ...base.pr, draft: true } }, "amber", "the PR is a draft"],
    ["closed", { pr: { ...base.pr, open: false } }, "amber", "the PR is closed"],
    ["stacked PR", { pr: { ...base.pr, base: "feature/x" } }, "amber", "targets feature/x; only PRs into main"],
    ["an app opens the PR", { pr: { ...base.pr, author: "renovate[bot]", authorIsApp: true, authorAssociation: "NONE" } }, "amber", "an app (renovate[bot]) opened it"],
    ["unreadable files", { files: undefined }, "amber", "the changed files could not be read"],
    ["unreadable rules", { rules: undefined }, "amber", ".github/agent-review-approval.json could not be read"],
    ["unreadable CODEOWNERS", { codeowners: undefined }, "amber", "CODEOWNERS could not be read"],
    ["unreadable reviews", { reviews: undefined }, "amber", "the PR's reviews could not be read"],
    ["unreadable check runs", { checkRuns: undefined }, "amber", "check runs could not be read"],
  ];
  for (const [name, overrides, tier, reason] of cases) test(name, () => expectTier(overrides, tier, reason));
});

// The repository is public: everything else being clean must not make an outsider's PR green.
describe("forks and non-members", () => {
  test("a PR from a fork is amber even when everything else is clean", () => {
    expectTier({ pr: { ...base.pr, fork: true } }, "amber", "comes from a fork");
  });

  for (const association of ["CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", "FIRST_TIMER", "COLLABORATOR", "NONE", "MANNEQUIN", ""]) {
    test(`a ${association || "missing"} author association is amber even when everything else is clean`, () => {
      expectTier(
        { pr: { ...base.pr, author: "outsider", authorAssociation: association } },
        "amber",
        "its author outsider is not an organization member",
      );
    });
  }

  test("a non-member's PR from a fork that touches a code-owned path is red, not green", () => {
    const decision = decideTier({
      ...base,
      pr: { ...base.pr, fork: true, author: "outsider", authorAssociation: "NONE" },
      files: [file(".github/workflows/risk-tier.yml")],
    });
    assert.equal(decision.tier, "red");
    assert.ok(decision.reasons.some((r) => r.includes("fork")));
    assert.ok(decision.reasons.some((r) => r.includes("not an organization member")));
  });
});

const engine = join(import.meta.dirname, "risk-tier.ts");
const marker = "<!-- agent-review:approval -->";
const botApproval = (id: number, commit: string) => ({
  id,
  state: "APPROVED",
  commit_id: commit,
  user: { login: "github-actions[bot]" },
  body: `${marker}\nRisk tier green: reason`,
});

describe("risk tier approver", () => {
  let dir: string;
  let env: NodeJS.ProcessEnv;
  let state: { reviews: object[]; checkRuns: object[]; files: object[]; prsForCommit: number[]; pull?: object; prView?: object };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "risk-tier-test-"));
    state = { reviews: [pullfrog(clean)], checkRuns: [check()], files: [file("monitoring.tf")], prsForCommit: [7] };
    env = {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      GITHUB_REPOSITORY: "example/sandbox",
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_RUN_ID: "123",
      GITHUB_OUTPUT: join(dir, "output"),
      GITHUB_STEP_SUMMARY: join(dir, "summary.md"),
      RISK_TIER_OUT: join(dir, "out"),
      STATE: join(dir, "state.json"),
      LOG: join(dir, "gh.jsonl"),
      RULES: rulesText,
      CODEOWNERS_TEXT: codeownersText,
    };
    delete env.RISK_TIER_APPROVALS;
    writeFileSync(join(dir, "gh"), `#!${process.execPath}\n${FAKE_GH}`, { mode: 0o755 });
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function run(...args: string[]) {
    writeFileSync(env.STATE!, JSON.stringify(state));
    execFileSync(process.execPath, [engine, ...args], { env });
  }
  function calls(): { args: string[]; input: string }[] {
    if (!existsSync(env.LOG!)) return [];
    return readFileSync(env.LOG!, "utf8")
      .trim()
      .split("\n")
      .map((row) => JSON.parse(row));
  }
  const approvals = () => calls().filter((c) => c.input && JSON.parse(c.input).event === "APPROVE");
  const dismissed = () =>
    calls()
      .filter((c) => c.args.includes("PUT"))
      .map((c) => Number(/reviews\/(\d+)\/dismissals/.exec(c.args.join(" "))![1]));
  const record = () => JSON.parse(readFileSync(join(dir, "out/risk-tier.json"), "utf8"));
  const riskTierChecks = () =>
    calls()
      .filter((c) => c.args.includes("repos/example/sandbox/check-runs"))
      .map((c) => JSON.parse(c.input));

  test("record-only mode (the default) records tier green and approves nothing", () => {
    run("--evaluate", "7");
    assert.equal(approvals().length, 0);
    assert.partialDeepStrictEqual(record(), { pr: 7, head, tier: "green", mode: "off", action: "none", reasons: [] });
    const [explanation] = riskTierChecks();
    assert.equal(explanation.conclusion, "neutral");
    assert.equal(explanation.output.title, "green: needs no person, not approved, approvals are off");
  });

  test("record-only mode withdraws every risk tier approval and keeps human approvals", () => {
    state.reviews.push(botApproval(1, head), { id: 3, state: "APPROVED", commit_id: head, user: { login: "engineer" }, body: "" });
    run("--evaluate", "7");
    assert.deepEqual(dismissed(), [1]);
    assert.equal(approvals().length, 0);
  });

  test("on mode approves a member's tier green head and withdraws approvals of older commits", () => {
    env.RISK_TIER_APPROVALS = "on";
    state.reviews.push(botApproval(1, earlier));
    run("--evaluate", "7");
    assert.deepEqual(dismissed(), [1]);
    const [approval] = approvals();
    const request = JSON.parse(approval.input);
    assert.equal(request.commit_id, head);
    assert.ok(request.body.startsWith(`${marker}\nRisk tier green: `));
  });

  test("on mode never approves a non-member's PR, and withdraws an approval it finds", () => {
    env.RISK_TIER_APPROVALS = "on";
    state.pull = { user: { login: "outsider", type: "User" }, author_association: "CONTRIBUTOR" };
    state.reviews.push(botApproval(1, head));
    run("--evaluate", "7");
    assert.equal(approvals().length, 0);
    assert.deepEqual(dismissed(), [1]);
    assert.partialDeepStrictEqual(record(), { tier: "amber", action: "none", author: { login: "outsider", association: "CONTRIBUTOR" } });
  });

  test("on mode never approves a PR from a fork", () => {
    env.RISK_TIER_APPROVALS = "on";
    state.pull = { head: { sha: head, repo: { full_name: "outsider/sandbox" } } };
    state.prView = { isCrossRepository: true };
    run("--evaluate", "7");
    assert.equal(approvals().length, 0);
    assert.match(record().reasons.join("\n"), /comes from a fork/);
  });

  test("on mode does not approve a draft or a PR whose head repository is gone", () => {
    env.RISK_TIER_APPROVALS = "on";
    for (const pull of [{ draft: true }, { head: { sha: head, repo: null } }]) {
      state.pull = pull;
      run("--evaluate", "7");
      assert.partialDeepStrictEqual(record(), { tier: "amber", action: "none" });
    }
    assert.equal(approvals().length, 0);
  });

  test("a code-owned change is red and names its owners", () => {
    state.files = [file("workload_identity.tf")];
    run("--evaluate", "7");
    const [explanation] = riskTierChecks();
    assert.equal(explanation.output.title, "red: needs a code owner, not approved");
    assert.match(explanation.output.summary, /code owner other than the author \(`@restatedev\/cloud-operations`\)/);
  });

  test("a check run maps to the open PRs it heads, and only Pullfrog's check counts", () => {
    const event = (slug: string) => {
      const path = join(dir, `event-${slug}.json`);
      writeFileSync(path, JSON.stringify({ check_run: { name: "pullfrog", head_sha: head, app: { slug } } }));
      return path;
    };
    env.GITHUB_EVENT_NAME = "check_run";
    state.prsForCommit = [7, 9];
    env.GITHUB_EVENT_PATH = event("pullfrog");
    run("--targets");
    env.GITHUB_EVENT_PATH = event("github-actions");
    run("--targets");
    assert.deepEqual(readFileSync(env.GITHUB_OUTPUT!, "utf8").trim().split("\n"), ["prs=[7,9]", "prs=[]"]);
  });

  test("a dispatch refuses an input that is not a PR number", () => {
    env.GITHUB_EVENT_NAME = "workflow_dispatch";
    env.GITHUB_EVENT_PATH = join(dir, "event.json");
    writeFileSync(env.GITHUB_EVENT_PATH, "{}");
    env.INPUT_PR = "7; echo";
    assert.throws(() => run("--targets"), /Not a pull request number/);
  });
});

describe("risk tier workflow", () => {
  const text = readFileSync(join(root, ".github/workflows/risk-tier.yml"), "utf8");

  test("runs only from the default branch and never on PR code", () => {
    assert.match(text, /pull_request_target:\n\s+types: \[[^\]]+\]\n\s+branches: \[main\]/);
    assert.match(text, /github\.event\.check_run\.app\.slug == 'pullfrog'/);
    assert.match(text, /github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\)/);
    assert.equal((text.match(/actions\/checkout@/g) ?? []).length, 2);
    assert.equal((text.match(/ref: \$\{\{ github\.sha \}\}/g) ?? []).length, 2);
    assert.equal((text.match(/sparse-checkout: \.github/g) ?? []).length, 2);
    assert.equal((text.match(/persist-credentials: false/g) ?? []).length, 2);
    assert.doesNotMatch(text, /pull_request\.head|head_ref|merge_commit_sha/);
    // No expression is interpolated into a shell script; values reach scripts through env.
    for (const script of text.matchAll(/run: \|?\n?([\s\S]*?)(?=\n\s+- |\n\s+[a-z-]+:\s|\n\n|$)/g)) {
      assert.doesNotMatch(script[1], /\$\{\{/);
    }
  });

  test("holds the minimum permissions", () => {
    assert.match(text, /^permissions: \{\}$/m);
    assert.match(text, /permissions:\n\s+contents: read\n\s+pull-requests: read\n/);
    assert.match(text, /permissions:\n\s+contents: read\n\s+pull-requests: write\n\s+checks: write\n/);
  });
});

// Answers the GitHub API calls risk-tier.ts makes, from the state in $STATE.
const FAKE_GH = `
const fs = require("node:fs");
const args = process.argv.slice(2);
const input = args.includes("--input") ? fs.readFileSync(0, "utf8") : "";
fs.appendFileSync(process.env.LOG, JSON.stringify({ args, input }) + "\\n");
const s = JSON.parse(fs.readFileSync(process.env.STATE, "utf8"));
const head = ${JSON.stringify(head)};
const endpoint = args.find((a) => a.startsWith("repos/")) ?? "";
const lines = (items) => process.stdout.write(items.map((i) => JSON.stringify(i)).join("\\n"));
const pull = {
  number: 7, state: "open", draft: false, changed_files: s.files.length,
  head: { sha: head, repo: { full_name: "example/sandbox" } },
  base: { ref: "main", repo: { full_name: "example/sandbox", default_branch: "main" } },
  user: { login: "engineer", type: "User" },
  author_association: "MEMBER",
  ...s.pull,
};
if (args[0] === "pr" && args[1] === "view") {
  console.log(JSON.stringify({ state: "OPEN", isDraft: false, isCrossRepository: false, headRefOid: head, ...s.prView }));
} else if (args.includes("PUT") || args.includes("POST") || args.includes("PATCH")) {
  process.exit(0);
} else if (endpoint === "repos/example/sandbox/pulls/7") {
  console.log(args.includes("--jq") ? s.files.length : JSON.stringify(pull));
} else if (endpoint === "repos/example/sandbox/pulls/7/files") lines(s.files);
else if (endpoint === "repos/example/sandbox/issues/7/comments") process.stdout.write("");
else if (endpoint === "repos/example/sandbox/pulls/7/reviews") lines(s.reviews);
else if (endpoint === "repos/example/sandbox/contents/.github/agent-review-approval.json?ref=main") {
  process.stdout.write(process.env.RULES);
} else if (endpoint === "repos/example/sandbox/contents/.github/CODEOWNERS?ref=main") {
  process.stdout.write(process.env.CODEOWNERS_TEXT);
} else if (endpoint === "repos/example/sandbox/commits/" + head + "/check-runs?per_page=100") {
  lines(s.checkRuns);
} else if (endpoint === "repos/example/sandbox/commits/" + head + "/pulls") {
  process.stdout.write(s.prsForCommit.join("\\n"));
} else {
  console.error("Unexpected gh call", args);
  process.exit(1);
}
`;
