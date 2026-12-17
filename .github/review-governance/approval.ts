import { execFileSync } from "node:child_process";

// Every approval the bot submits starts with the marker and the prefix, so these strings
// identify the approvals the engine may dismiss. Human approvals are never touched.
export const BOT = "github-actions[bot]";
const APPROVAL_MARKER = "<!-- agent-review:approval -->";
export const RISK_TIER_PREFIX = "Risk tier green:";

export interface Review {
  id?: number;
  user?: { login?: string } | null;
  state?: string;
  commit_id?: string;
  body?: string | null;
}

function gh(args: string[]): string {
  return execFileSync("gh", args, { encoding: "utf8" });
}

export function isRiskTierApproval(review: Review): boolean {
  return (
    review.user?.login === BOT &&
    review.state === "APPROVED" &&
    !!review.body?.startsWith(`${APPROVAL_MARKER}\n${RISK_TIER_PREFIX}`)
  );
}

export function listReviews(repo: string, pr: string): Review[] {
  return gh(["api", `repos/${repo}/pulls/${pr}/reviews`, "--paginate", "--jq", ".[] | @json"])
    .split("\n")
    .filter(Boolean)
    .map((row) => JSON.parse(row));
}

// Re-reads the PR just before approving, so a head that moved, or a PR that became a draft or
// whose head repository is not this one, is never approved on a stale decision.
export async function approve(
  repo: string,
  pr: string,
  head: string,
  reason: string,
): Promise<"approved" | "already-approved" | "ineligible"> {
  const current = JSON.parse(
    gh(["pr", "view", pr, "-R", repo, "--json", "state,isDraft,isCrossRepository,headRefOid,url"]),
  );
  if (current.state !== "OPEN" || current.isDraft || current.isCrossRepository || current.headRefOid !== head) {
    console.log("Approval skipped: the PR is closed, draft, forked, or has moved.");
    return "ineligible";
  }
  if (listReviews(repo, pr).some((r) => isRiskTierApproval(r) && r.commit_id === head)) {
    console.log("This commit already has a bot approval.");
    return "already-approved";
  }
  const run = `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`;
  execFileSync("gh", ["api", "-X", "POST", `repos/${repo}/pulls/${pr}/reviews`, "--input", "-"], {
    input: JSON.stringify({
      commit_id: head,
      event: "APPROVE",
      body: `${APPROVAL_MARKER}\n${reason}\n\nCommit: ${head}\n[Workflow run](${run})\n\nThe author decides whether to merge after required checks pass.`,
    }),
    encoding: "utf8",
  });
  return "approved";
}

// Dismisses the bot's risk tier approvals, except those `keep` accepts, and returns the ids it
// dismissed.
export function dismissRiskTierApprovals(
  repo: string,
  pr: string,
  message: string,
  keep: (review: Review) => boolean,
): number[] {
  const dismissed: number[] = [];
  for (const review of listReviews(repo, pr)) {
    if (!isRiskTierApproval(review) || keep(review)) continue;
    gh(["api", "-X", "PUT", `repos/${repo}/pulls/${pr}/reviews/${review.id}/dismissals`, "-f", `message=${message}`]);
    dismissed.push(review.id!);
  }
  return dismissed;
}

export function readCodeOwners(repo: string, ref: string): string {
  for (const path of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
    try {
      const url = `repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`;
      return gh(["api", url, "-H", "Accept: application/vnd.github.raw"]);
    } catch (error) {
      if (!String((error as { stderr?: unknown }).stderr).includes("HTTP 404")) throw error;
    }
  }
  return "";
}
