// Deterministic approval limits, read from the default branch. No model sees or sets these: a PR
// touching a human-approval path, or larger than the line cap, needs a human approval whatever an
// AI review says.
import { execFileSync } from "node:child_process";

export const DEFAULT_RULES_FILE = ".github/agent-review-approval.json";

export interface ApprovalRules {
  human_approval_paths: string[];
  max_changed_lines: number;
  line_count_exclusions: string[];
  dependency_paths?: string[];
}

export interface ChangedFile {
  filename: string;
  previous_filename?: string;
  additions: number;
  deletions: number;
}

export interface ApprovalGate {
  passed: boolean;
  reasons: string[];
  human_approval_paths: string[];
  counted_lines: number | null;
  max_changed_lines: number | null;
}

export function parseRules(text: string): ApprovalRules {
  const rules = JSON.parse(text) as ApprovalRules;
  const globs = (value: unknown) => Array.isArray(value) && value.every((g) => typeof g === "string" && g.trim());
  if (!globs(rules.human_approval_paths) || !globs(rules.line_count_exclusions)) {
    throw new Error("human_approval_paths and line_count_exclusions must be lists of globs");
  }
  if (rules.dependency_paths !== undefined && !globs(rules.dependency_paths)) {
    throw new Error("dependency_paths must be a list of globs");
  }
  if (!Number.isInteger(rules.max_changed_lines) || rules.max_changed_lines < 1) {
    throw new Error("max_changed_lines must be a positive integer");
  }
  return rules;
}

// `**` crosses directories, `*` and `?` do not. Patterns match whole repository-relative paths.
export function globMatches(glob: string, path: string): boolean {
  let pattern = "";
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith("**/", i)) {
      pattern += "(?:.*/)?";
      i += 2;
    } else if (glob.startsWith("**", i)) {
      pattern += ".*";
      i += 1;
    } else if (glob[i] === "*") pattern += "[^/]*";
    else if (glob[i] === "?") pattern += "[^/]";
    else pattern += glob[i].replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${pattern}$`).test(path);
}

export function evaluateGate(rules: ApprovalRules, files: ChangedFile[]): ApprovalGate {
  const matches = (globs: string[], path: string) => globs.some((glob) => globMatches(glob, path));
  // A rename out of a protected path changes that path too.
  const human = [
    ...new Set(
      files
        .flatMap((f) => [f.filename, f.previous_filename ?? f.filename])
        .filter((path) => matches(rules.human_approval_paths, path)),
    ),
  ].sort();
  // A rename into an excluded path still counts, or moving a rewrite into generated/ would hide it.
  const counted = files
    .filter(
      (f) =>
        ![f.filename, f.previous_filename ?? f.filename].every((path) => matches(rules.line_count_exclusions, path)),
    )
    .reduce((total, f) => total + f.additions + f.deletions, 0);
  const reasons: string[] = [];
  if (human.length > 0) reasons.push(`it changes paths that need human approval: ${listPaths(human)}`);
  if (counted > rules.max_changed_lines) {
    reasons.push(`it changes ${counted} lines, above the ${rules.max_changed_lines}-line limit`);
  }
  return {
    passed: reasons.length === 0,
    reasons,
    human_approval_paths: human,
    counted_lines: counted,
    max_changed_lines: rules.max_changed_lines,
  };
}

// Changed dependency manifests and lockfiles, including either side of a rename.
export function dependencyPaths(rules: ApprovalRules, files: ChangedFile[]): string[] {
  const globs = rules.dependency_paths ?? [];
  return [
    ...new Set(
      files
        .flatMap((f) => [f.filename, f.previous_filename ?? f.filename])
        .filter((path) => globs.some((glob) => globMatches(glob, path))),
    ),
  ].sort();
}

// CODEOWNERS semantics: the last matching line decides, and a line without owners unowns the
// path. A pattern with a slash before its last character is anchored to the root, otherwise it
// matches at any depth. A directory matches its contents, but `dir/*` only its direct children.
// Returns the owners of each owned path, in the order of `paths`; unowned paths are left out.
export function codeOwnersOf(codeowners: string, paths: string[]): Map<string, string[]> {
  const rules = codeowners
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const [pattern, ...owners] = line.split(/\s+/);
      const relative = pattern.startsWith("/") ? pattern.slice(1) : pattern;
      const anchored = pattern.replace(/\/$/, "").includes("/") ? relative : `**/${relative}`;
      const globs = anchored.endsWith("/")
        ? [`${anchored}**`]
        : anchored.endsWith("/*")
          ? [anchored]
          : [anchored, `${anchored}/**`];
      return { globs, owners };
    })
    .reverse();
  const owned = new Map<string, string[]>();
  for (const path of paths) {
    const owners = rules.find((rule) => rule.globs.some((glob) => globMatches(glob, path)))?.owners ?? [];
    if (owners.length > 0) owned.set(path, owners);
  }
  return owned;
}

// GitHub lists at most 3000 files; a shorter list than the PR's own count is not evidence.
export function listChangedFiles(repo: string, pr: string): ChangedFile[] {
  const run = (args: string[]) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const expected = Number(run(["api", `repos/${repo}/pulls/${pr}`, "--jq", ".changed_files"]).trim());
  const files = run([
    "api",
    `repos/${repo}/pulls/${pr}/files`,
    "--paginate",
    "--jq",
    ".[] | {filename, previous_filename, additions, deletions} | @json",
  ])
    .split("\n")
    .filter(Boolean)
    .map((row) => JSON.parse(row) as ChangedFile);
  if (!Number.isInteger(expected) || files.length !== expected) {
    throw new Error(`GitHub listed ${files.length} of ${expected} changed files`);
  }
  return files;
}

function listPaths(paths: string[]): string {
  const shown = paths.slice(0, 5).join(", ");
  return paths.length > 5 ? `${shown} and ${paths.length - 5} more` : shown;
}
