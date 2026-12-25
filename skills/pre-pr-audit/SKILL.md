---
name: pre-pr-audit
description: >-
  Audit local git changes before opening a pull request. Use this skill when the
  user asks to review a branch for PR readiness, check a git diff for secrets,
  debug leftovers, focused tests (.only), scope creep, missing tests, or
  lockfile drift, or draft an evidence-based pull request description from real
  changes.
---

# Pre-PR Audit

Run a fast, repeatable pre-flight audit on the current branch (or working tree)
before opening a pull request. Combine deterministic diff scanning with targeted
engineering judgment so the output is grounded in real code, not generic advice.

## Workflow

### 1. Run the Diff Scanner

Execute the bundled zero-dependency scanner from the repository root (pass
`--base <branch>` if the user specifies a non-default target branch, or
`--staged` if they only want staged changes):

```bash
node ./scripts/scan-diff.mjs --format json
```

> Resolve `./scripts/scan-diff.mjs` relative to this skill directory when
> invoking it from a target repository.

Inspect the JSON output for:
- **Scope & target**: `scope` (`branch-diff`, `working-tree`, or `staged`),
  `baseRef`, `branch`, and `uncommittedFiles`.
- **Stats**: changed files, non-lockfile insertions/deletions, and file breakdown
  by category (`source`, `tests`, `config`, `docs`, `lockfiles`, `other`).
- **Findings**: grouped by severity (`high`, `medium`, `low`) with exact
  `file:line` references.

If the scanner reports zero changed files, tell the user there are no changes to
audit and ask whether they meant to compare against a different base branch.

### 2. Verify Findings Against Real Context

Never blindly parrot scanner output. For each `high` and `medium` finding, read
the relevant diff hunk (`git diff <baseRef>...HEAD -- <file>` or `git diff -- <file>`)
to confirm whether it is a real issue or an intentional exception (for example,
`console.log` inside a CLI entrypoint or a test fixture string).

- **Always flag as blockers (`BLOCKED`)**:
  - Confirmed secrets, tokens, private keys, or sensitive files (`.env`, `*.pem`).
  - Unresolved merge conflict markers.
  - Focused tests (`it.only`, `test.only`, `describe.only`) that would silently
    skip CI coverage.
- **Flag as warnings (`NEEDS ATTENTION`)**:
  - Debug statements (`debugger`, stray `console.log`/`breakpoint()`).
  - Unjustified `@ts-ignore`, `@ts-nocheck`, `eslint-disable`, or `as any`.
  - `package.json` and lockfile out of sync.
  - Source changes with zero corresponding test updates when tests exist in the
    repo.
  - Oversized or mixed-scope diffs that should be split.

### 3. Run Targeted Risk Checks

Read [review-checklist.md](./references/review-checklist.md) and apply **only**
the sections relevant to the files actually touched in this diff (for example,
skip database checks if no migrations/queries changed).

### 4. Verify Local Checks (When Fast & Available)

Inspect `package.json` (or the repo's build config) to see what verification
commands exist (`typecheck`, `lint`, `test`, `build`).
- If the user asked for a full pre-PR check, run the relevant fast checks and
  record the exact commands and pass/fail results.
- If you did not run tests or linters, state clearly that they were not run
  rather than implying they passed.

### 5. Present the Audit & Ready-to-Paste PR Draft

Structure your final response in three concise parts:

1. **Verdict**: `READY`, `NEEDS ATTENTION`, or `BLOCKED`, with diff stats
   (`X files`, `+Y / -Z` non-lockfile lines, target branch).
2. **Actionable Findings**: Grouped by severity with `file:line`, why it matters,
   and a concrete fix. Offer to auto-fix mechanical issues (removing debug logs,
   `.only`, unused imports) if any exist.
3. **Draft PR Description**: Follow [pr-template.md](./references/pr-template.md)
   using only facts verified from the diff and executed commands. Keep it crisp
   and honest—no filler prose or invented test results.
