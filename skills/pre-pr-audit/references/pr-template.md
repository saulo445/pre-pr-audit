# Pull Request Description Template

Use this structure when drafting a PR description. Omit empty sections instead
of filling them with "N/A" boilerplate. Base every statement on verified git
diffs and actually executed commands.

```markdown
## Summary
<!-- 1-3 bullets explaining WHAT changed and WHY. Focus on user/system impact, not file-by-file narration. -->
- ...

## Key Changes
<!-- Group related changes logically (e.g., API, UI, Config, Tests). Link key files only when helpful. -->
- ...

## Verification
<!-- List ONLY commands actually run and their outcomes. Mark unexecuted checks as unchecked. -->
- [x] `<command>` — passed
- [ ] Manual check: <describe scenario if applicable>

## Risk & Rollout Notes
<!-- Include ONLY if relevant: breaking changes, new env vars, migrations, feature flags, or follow-up TODOs. -->
- ...
```

## Writing Rules
- Lead with **why** the change exists before listing implementation details.
- Never claim tests passed unless you actually observed them pass.
- Flag breaking changes, schema migrations, and new environment variables
  prominently at the top of **Risk & Rollout Notes**.
- If UI changed, include a reminder placeholder (`<!-- Add before/after screenshot -->`)
  for the author to attach visuals.
