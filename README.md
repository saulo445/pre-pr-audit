![pre-pr-audit](./docs/banner.jpg)

# pre-pr-audit

[![CI](https://github.com/saulo445/pre-pr-audit/actions/workflows/ci.yml/badge.svg)](https://github.com/saulo445/pre-pr-audit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js 18+](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](./package.json)

An open-source **Agent Skill** (`SKILL.md`) that runs a fast, deterministic pre-flight audit on your local Git diff before you open a pull request — catching accidental leaks, debug leftovers, focused tests (`.only`), lockfile drift, and oversized diffs, then drafting a clean, evidence-based PR description.

Works with **Antigravity**, **Claude Code**, **Cursor**, **Codex**, **Gemini CLI**, and any agent supporting the [Agent Skills](https://agentskills.io) standard.

---

## Why This Skill?

Asking an AI agent *"review my branch before I open a PR"* often leads to generic praise, missed `console.log`s, or invented test claims.

`pre-pr-audit` pairs a **zero-dependency Node.js diff scanner** (`scripts/scan-diff.mjs`) with **progressive-disclosure checklists** so the agent:

1. Scans the real `git diff` deterministically with exact `file:line` references.
2. Verifies each finding against surrounding code context to avoid false positives.
3. Applies only the review checks relevant to the touched files.
4. Produces an honest, ready-to-paste Pull Request description grounded in actual changes.

## What It Catches

| Severity | Check | Examples |
| :--- | :--- | :--- |
| **High (Blocker)** | Potential secrets & keys | AWS keys, GitHub PATs, Stripe live keys, private key headers, hardcoded passwords (always masked in output) |
| **High (Blocker)** | Sensitive files | `.env`, `.env.production`, `*.pem`, `*.key`, `credentials.json`, `.npmrc` (ignores `.env.example`) |
| **High (Blocker)** | Focused tests | `it.only`, `test.only`, `describe.only`, `fit`, `fdescribe` |
| **High (Blocker)** | Merge conflict markers | Unresolved `<<<<<<<`, `=======`, `>>>>>>>` |
| **Medium (Warning)** | Debug leftovers | `debugger`, stray `console.log`/`debug`/`trace` in app source, Python `breakpoint()` |
| **Medium (Warning)** | Type & lint bypasses | `@ts-ignore`, `@ts-nocheck`, `as any`, unexplained `eslint-disable` |
| **Medium (Warning)** | Skipped tests | `it.skip`, `test.skip`, `describe.skip` |
| **Medium (Warning)** | Lockfile drift | `package.json` modified while lockfile is untouched |
| **Medium (Warning)** | PR size & missing tests | Large diffs (`>400` non-lockfile lines), `>20` files, source changes with `0` test updates |
| **Low (Info)** | Hygiene reminders | New `TODO`/`FIXME`/`HACK` comments, binary files, uncommitted working tree files |

---

## Installation

### Option 1: Using the Skills CLI

```bash
npx skills add saulo445/pre-pr-audit
```

### Option 2: Manual Install (Project or Global)

Copy `skills/pre-pr-audit/` into your agent's skills directory:

- **Antigravity (project):** `.agents/skills/pre-pr-audit/`
- **Claude Code (project):** `.claude/skills/pre-pr-audit/`
- **Cursor / Codex / universal:** `.agents/skills/pre-pr-audit/`

> **Requirements:** Node.js 18+ and Git (zero npm dependencies).

---

## Usage

### With Your AI Agent

Simply ask naturally before opening a PR:

- *"Run a pre-PR audit on my current branch."*
- *"Check my staged changes for leaks or debug code and draft a PR description."*
- *"Audit my diff against `develop` before I push."*

### Standalone CLI

You can also run the bundled scanner directly in any Git repository (or hook it into CI / pre-push):

```bash
# Auto-detect base branch (falls back to working tree if no commits ahead)
node skills/pre-pr-audit/scripts/scan-diff.mjs

# Compare against a specific branch and output JSON
node skills/pre-pr-audit/scripts/scan-diff.mjs --base develop --format json

# Scan only staged changes and exit with code 2 on high-severity findings
node skills/pre-pr-audit/scripts/scan-diff.mjs --staged --fail-on high
```

### Example Output

```markdown
# Pre-PR Audit Report — **NEEDS ATTENTION**

- **Branch:** `feat/checkout-totals` (branch-diff vs `main`)
- **Diff Size (non-lockfile):** 2 file(s), +48 / -12 lines
- **Findings:** 0 high, 2 medium, 1 low

## MEDIUM (2)
- `src/utils/totals.ts:34` — **[debug-leftover]** Debug console statement added in application source.
- **[missing-tests]** 2 source file(s) changed with 0 test files updated.

## LOW (1)
- `src/utils/totals.ts:41` — **[todo-added]** New TODO comment: "handle zero-decimal currencies"
```

---

## Repository Structure

```text
pre-pr-audit/
├── skills/
│   └── pre-pr-audit/
│       ├── SKILL.md                       # Main agent instructions & workflow
│       ├── scripts/
│       │   └── scan-diff.mjs              # Zero-dependency Git diff scanner
│       └── references/
│           ├── review-checklist.md        # Risk-focused code review checklist
│           └── pr-template.md             # Evidence-based PR description template
├── tests/
│   └── scan-diff.test.mjs                 # Node built-in test suite
├── .github/workflows/ci.yml               # GitHub Actions CI (Node 18/20/22)
├── package.json
└── LICENSE
```

## Running Tests

```bash
npm test
```

## Contributing

Ideas for v0.2+:
- Support `.pre-pr-audit.json` per-repo ignore rules and custom thresholds.
- Optional `--diff-filter` or monorepo package-level lockfile matching.
- Additional language debug patterns (Go `fmt.Println`, Rust `dbg!`, Ruby `binding.pry`).

Pull requests and issues are welcome!

## Related Skills

- [**token-diet**](https://github.com/saulo445/token-diet) — Two zero-dependency Agent Skills (`context-diet` + `repo-skeleton`) that cut AI coding agent token waste.

## License

[MIT](./LICENSE)
