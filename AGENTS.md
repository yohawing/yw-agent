# Development Rules

This is the **pi monorepo**, but active work here centers on **Ywa** (`packages/ywa`) — see `CONCEPT.md`. Ywa is a short-lived, structured, failure-resilient *subagent runtime* that a parent agent (Codex / Claude Code) calls from the CLI. The other packages (`coding-agent`/pi, `ai`, `tui`, `agent`) are the upstream pi stack; for Ywa they serve mainly as **backends** and libraries. Rules below are repo-wide unless a section says otherwise.

## Conversational Style

- Keep answers short and concise.
- No emojis in commits, issues, PR comments, or code.
- No fluff or cheerful filler ("Thanks @user" not "Thanks so much @user!"). Technical prose only, be direct.
- Answer the user's question before making edits or running implementation commands.
- When responding to feedback or an analysis, say whether you agree or disagree before saying what you changed.

## Code Quality

- Read files in full before wide-ranging changes, before editing files you have not fully inspected, and when asked to investigate or audit. Do not rely on search snippets for broad changes.
- No `any` unless absolutely necessary. Check `node_modules` for external API types; don't guess.
- Inline single-line helpers that have only one call site.
- **No inline imports** (`await import()`, `import("pkg").Type`, dynamic type imports). Top-level imports only.
- Use only erasable TypeScript syntax (Node strip-only mode) in `packages/*/src`, `packages/*/test`, `packages/coding-agent/examples`: no parameter properties, `enum`, `namespace`/`module`, `import =`, `export =`, or other constructs needing JS emit. Use explicit fields with constructor assignments.
- Never remove or downgrade code to satisfy type errors from outdated deps; upgrade the dep instead.
- Always ask before removing functionality or code that appears intentional.
- Do not preserve backward compatibility unless the user asks for it.

## Ywa (`packages/ywa`)

Invariants to preserve when changing Ywa (rationale in `CONCEPT.md`):

- **The runner owns the contract, not the LLM.** Every run returns a `WorkerResult` (`status`, `summary`, `changed_files`, `commands_run`, `tests`, `failure_reason`, `next_action`). Observable fields are synthesized from the backend event stream and the git diff; the model's final JSON is only a *hint*. Never let a result field trust the model's self-report.
- **Enforce, don't ask.** The runner imposes idle + hard **timeouts**, **schema validation**, **diff detection**, **failure classification**, role **permission policy**, and read **scope** (`denied_paths` / `diff_only` / `deny_gitignored`). The runner classifies failures; the LLM never self-reports them.
- `failure_reason` taxonomy: `missing_final_result`, `schema_validation_error`, `idle_timeout`, `tool_timeout`, `no_file_changed`, `test_failed`, `permission_blocked`, `scope_violation`, `provider_error`, `context_overflow`.
- **Roles are narrow by permission**: researcher / tester / reviewer / fixer — tool allowlist in `src/policies/<role>.json`, prompt in `src/roles/<role>.md`. Keep them tightly scoped.
- **Backends are swappable behind one contract** (`src/backends/*`: pi, codex). Keep the runner backend-independent; never leak backend-specific behavior into it.
- **Token discipline.** Workers are short-lived and scope-limited. Keep role prompts and tool surfaces thin; don't feed a worker context it doesn't need. Prefer decomposing a big job into several short worker runs over inflating one worker's timeout.
- Tests: from `packages/ywa`, `npx vitest --run` (its e2e uses a fake backend — no real provider or keys). Do not run vitest from the repo root for Ywa work (it pulls in other packages' real-API e2e).

## Commands

- After code changes (not docs): `npm run check` (full output, no tail). Fix all errors, warnings, and infos before committing. Does not run tests.
- Never run `npm run build` or `npm test` unless the user asks.
- Do not run the repo-wide vitest directly: it includes e2e tests that activate when endpoint/auth env vars are present. Run `./test.sh` from the repo root, or specific tests from a package root: `node ../../node_modules/vitest/dist/cli.js --run test/specific.test.ts`.
- If you create or modify a test file, run it and iterate on test or implementation until it passes.
- For ad-hoc scripts, write them to a temp file (e.g. `/tmp`), run, edit if needed, remove when done. Don't embed multi-line scripts in `bash` commands.
- Never commit unless the user asks.

## Dependency and Install Security

- Treat npm dep and lockfile changes as reviewed code. Direct external deps stay pinned to exact versions.
- Hydrate/update locally with `npm install --ignore-scripts`; clean/CI-style with `npm ci --ignore-scripts`. Don't run lifecycle scripts unless the user asks.
- If dep metadata changes, refresh `package-lock.json` with `npm install --package-lock-only --ignore-scripts`.
- If `packages/coding-agent/npm-shrinkwrap.json` needs regen, run `node scripts/generate-coding-agent-shrinkwrap.mjs` (verify with `--check` or `npm run check`). New deps with lifecycle scripts require review and an explicit allowlist entry in that script; never add one silently.
- Pre-commit blocks lockfile commits unless `PI_ALLOW_LOCKFILE_CHANGE=1`. Don't bypass unless the user wants the lockfile change committed.

## Git

Multiple pi sessions may run in this cwd at once, each modifying different files. Git operations that touch unstaged, staged, or untracked files outside your own changes will stomp on other sessions' work.

- Only commit files YOU changed in THIS session. Stage explicit paths (`git add <path1> <path2>`); never `git add -A` / `git add .`. Run `git status` first and verify you are only staging your files.
- `packages/ai/src/models.generated.ts` may always be included alongside your files.
- Commit message format: `{feat,fix,docs}[(ywa,ai,tui,agent,coding-agent)]: <message>`. Informative and concise.
- Never run (destroys other agents' work or bypasses checks): `git reset --hard`, `git checkout .`, `git clean -fd`, `git stash`, `git add -A`, `git add .`, `git commit --no-verify`.
- Rebase conflicts: resolve only in files you modified; if a conflict is in a file you did not modify, abort and ask the user. Never force push.

## Issues and PRs

- See `CONTRIBUTING.md` for the contributor gate (auto-close workflows, `lgtm`/`lgtmi`, quality bar).
- Reviewing PRs: do not `gh pr checkout`, `git switch`, or otherwise move the worktree to the PR branch unless the user explicitly asks. Inspect via `gh pr view`, `gh pr diff`, `gh api`, and `git show <ref>:<path>` / `git diff` against fetched refs without switching branches.
- Creating issues: add `pkg:*` labels for affected packages (`pkg:ywa`, `pkg:agent`, `pkg:ai`, `pkg:coding-agent`, `pkg:tui`); use all that apply.
- Comments: write the body to a temp file and post with `gh issue/pr comment --body-file` (never multi-line markdown via `--body`). Keep concise, technical, in the user's tone. End every AI-posted comment with the AI-generated disclaimer line specified by the originating prompt.
- Closing via commit: include `fixes #<n>` or `closes #<n>`; repeat the keyword per issue (`closes #1, closes #2`) — a shared keyword only closes the first.

## Changelog

- One per package: `packages/*/CHANGELOG.md`. New entries go under `## [Unreleased]` in `### Breaking Changes` / `### Added` / `### Changed` / `### Fixed` / `### Removed`. Read the section first and append to existing subsections; never duplicate them. Released version sections are immutable.
- Attribution: internal `([#123](https://github.com/earendil-works/pi-mono/issues/123))`; external `([#456](https://github.com/earendil-works/pi-mono/pull/456) by [@username](https://github.com/username))`.

## Releasing

Lockstep versioning: all packages share one version. `patch` = fixes + additions, `minor` = breaking changes; no majors. The full runbook (changelog audit, local smoke tests, release script, CI publish) is in `RELEASING.md` — follow it; don't improvise a release.

## pi stack specifics

Only when touching the upstream pi packages:

- `packages/ai/src/models.generated.ts`: never edit directly — update `packages/ai/scripts/generate-models.ts` and regenerate (including the resulting `models.generated.ts` diff is fine, even if it pulls unrelated upstream model metadata).
- TUI keybindings: never hardcode key checks (e.g. `matchesKey(keyData, "ctrl+x")`); add defaults to `DEFAULT_EDITOR_KEYBINDINGS` / `DEFAULT_APP_KEYBINDINGS` so they stay configurable.
- coding-agent tests: use `packages/coding-agent/test/suite/harness.ts` + the faux provider (no real provider APIs, keys, or paid tokens). Put issue regressions under `packages/coding-agent/test/suite/regressions/` named `<issue-number>-<short-slug>.test.ts`.
- Testing the TUI interactively, in tmux from the repo root:
  ```bash
  tmux new-session -d -s pi-test -x 80 -y 24
  tmux send-keys -t pi-test "./pi-test.sh" Enter
  sleep 3 && tmux capture-pane -t pi-test -p          # capture after startup
  tmux send-keys -t pi-test "your prompt here" Enter
  tmux send-keys -t pi-test Escape                    # special keys (C-o for ctrl+o, etc.)
  tmux kill-session -t pi-test
  ```

## User Override

If the user's instructions conflict with any rule in this document, ask for explicit confirmation before overriding. Only then execute their instructions.
