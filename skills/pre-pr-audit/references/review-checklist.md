# Targeted Pre-PR Review Checklist

Apply only the sections that match files touched in the current diff. Skip
everything else to keep the audit focused and high-signal.

## Scope & Change Hygiene
- Does every modified file belong to the PR's main goal, or did unrelated
  refactors/formatting slip in?
- If the non-lockfile diff exceeds ~400 lines, can it be cleanly split into
  stacked or independent PRs?
- Are temporary files, generated artifacts, or local config tweaks excluded?

## Frontend / Web (JS, TS, React, CSS)
- **State & Effects**: Are new `useEffect` hooks truly synchronizing with an
  external system, or could they be derived state / event handlers?
- **Accessibility**: Do new interactive elements use semantic `<button>` / `<a>`
  tags, visible focus states, and accessible labels?
- **Error & Loading States**: Do async UI flows handle loading, empty, and error
  states gracefully?
- **Bundle & Env Safety**: Are server-only secrets kept out of client bundles
  (e.g., no sensitive values under `NEXT_PUBLIC_*` / `VITE_*`)?

## APIs, Backend & Data
- **Validation**: Are external inputs (request body, query params, env vars)
  validated before use?
- **Breaking Changes**: Do renamed fields, changed response shapes, or altered
  status codes break existing callers?
- **Migrations & Rollback**: Are schema migrations backward-compatible with the
  currently deployed code during rollout?
- **Error Handling**: Are errors caught and logged with context without leaking
  stack traces or secrets to clients?

## Dependencies & Config
- If `package.json` changed, was the corresponding lockfile updated in the same
  PR?
- If new environment variables were added, are they documented in `.env.example`
  or the README?
- Are newly added packages genuinely necessary and pinned consistently with the
  repo's conventions?

## Tests & Verification
- Do bug fixes include a regression test that would fail without the fix?
- Do new branches/edge cases have unit or integration coverage matching the
  repository's existing test setup?
- Are snapshots or mocks updated accurately without weakening assertions?
