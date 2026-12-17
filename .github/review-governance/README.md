# Risk tiers

`.github/workflows/risk-tier.yml` sorts each PR head into a risk tier: red, amber or green. When
approvals are on, `github-actions[bot]` approves tier green heads, and that approval meets a ruleset's
one-approval rule. The workflow adds no required check. The engine in this directory is a copy of the
one in restatedev/restate-cloud: a public repository cannot call a reusable workflow in a private one.

| Tier    | When                                                                                                                                                                                                                                                                                                                                                                       | Approval                     |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `red`   | Any changed path is in `.github/CODEOWNERS`                                                                                                                                                                                                                                                                                                                                | A code owner                 |
| `amber` | A PR from a fork; an author who is not an organization member (`author_association` other than `OWNER` or `MEMBER`); a PR opened by an app; a path in `human_approval_paths` or `dependency_paths`; more lines than `max_changed_lines`; a change to files Pullfrog reads as instructions; a `Human decision:` line in any Pullfrog review; any Pullfrog review of the head that is not `> ✅`; no finished, successful `pullfrog` check run from the `pullfrog` app on the head; a draft, closed or non-`main` PR; anything that could not be read | A person with write access   |
| `green` | None of the above                                                                                                                                                                                                                                                                                                                                                          | The bot, when the mode is on |

- The approval limits (`.github/agent-review-approval.json`) and `CODEOWNERS` are read from the
  default branch, so a PR cannot loosen the rules it is judged by.
- Every trigger runs the workflow and the engine from the default branch. Nothing from the PR is
  checked out or run; the engine reads the PR through the API as data.
- Each run posts a neutral `Risk tier` check run and one PR comment (edited in place) that give the
  tier and every reason the head is not green, and uploads a JSON record as the artifact
  `risk-tier-pr<N>-<sha>-<attempt>`.
- To evaluate one PR again: `gh workflow run risk-tier.yml -f pr=<number>`.

## Pullfrog output the engine relies on

`pullfrog.ts` reads Pullfrog's reviews by `pullfrog[bot]` and its `pullfrog` check run:

| Output                                                                    | Meaning                                                  |
| ------------------------------------------------------------------------- | -------------------------------------------------------- |
| First line `> ✅`, `> ℹ️`, `> [!IMPORTANT]` or `> [!CAUTION]`             | The verdict: clean, minor only, must address, will break |
| A line `Human decision: <kind>: <reason>`                                 | A person has to decide                                   |

## Mode

The repository variable `RISK_TIER_APPROVALS` sets the mode:

| Value           | Effect                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------- |
| `off` (default) | Record only. Records the tier, approves nothing, and dismisses any tier approval it finds  |
| `on`            | Approves tier `green` heads                                                                 |

Turn approvals on only once a ruleset on `main` requires one approval, and the records show that
tier green matches what reviewers would have approved:

```bash
gh variable set RISK_TIER_APPROVALS --body on -R restatedev/gcp-gke-sandbox
```

To roll back, set it to `off`; each PR's next run dismisses the approvals already given.

## Tests

```bash
node --test .github/review-governance/risk-tier.test.ts
```
