# Changelog

All notable changes to `@earendil-works/agentlet` are documented here.

## [Unreleased]

### Added

- Initial Agentlet MVP: `agentlet run <role>` CLI that wraps `pi --mode json` as a short-lived worker runtime.
- Roles researcher / tester / reviewer / fixer with scoped tool policies.
- Structured `WorkerResult` contract synthesized by the runner (status, changed_files, commands_run, tests, failure_reason, next_action) with the model's final JSON used only as a hint.
- Idle + hard timeouts with backend termination, git-diff based change detection, and failure classification.
- Per-run logging (events.jsonl, stderr.log, result.json).
- Per-role default provider/model in role policies (precedence: CLI > task file > policy). Default for all roles targets OpenRouter `deepseek/deepseek-v4-flash` (cheap, 1M context); override per role/task/invocation as needed.
- codex backend (`--backend codex`): runs `codex exec --json` so workers can use a Codex/ChatGPT subscription (e.g. gpt-5.3-codex-spark) instead of metered billing. Adapts codex's thread/turn/item event schema to the shared runner. Role tools map to codex sandbox modes; on Windows the sandbox is bypassed by default (its sandbox is broken there), overridable via `AGENTLET_CODEX_SANDBOX`.
- Token usage accounting on every `WorkerResult` (`usage`: input/output/cached/reasoning/total tokens, plus `cost_usd` for metered backends; null cost for subscription backends like codex).
- Automatic run profiling to SQLite (built on Node's built-in `node:sqlite`, no new dependency). Every run is appended to a `runs` table (backend, effective model, role, status, duration, tokens, cost, change/command counts, full result JSON). Configurable via `--db` / `--no-db` / `AGENTLET_DB`; default `.agentlet/agentlet.db`. New `agentlet stats` command aggregates by (backend, model, role) — runs, success rate, avg latency/tokens/cost — as a table or `--json`. Backends report their `effectiveModel`, so codex rows show the real model used rather than the requested OpenRouter id.
- `commands_run` now also records read/search operations (read/grep/find/ls), not just bash, so the result carries an audit trail of what read-only workers inspected.
- Scratch output (`.agentlet/`) is auto-added to the target repo's local `.git/info/exclude` (never the tracked `.gitignore`) so dogfooding in other repos does not leave untracked noise. `AGENTLET_LOG_DIR` relocates the log base out of the target repo; the log directory is printed to stderr after each run.

### Fixed

- CLI: `-h`/`--help` is now honored in any position (e.g. `agentlet run --help`, `agentlet stats --help`), not only as the first argument. Unrecognized options (e.g. a typo like `--bakcend`) fail fast with exit code 2 instead of being silently folded into the task text. Positionals remain order-independent, so `run reviewer --backend codex` and `run --backend codex reviewer` parse identically. Argument parsing was extracted to `cli-args.ts` and unit-tested.
- A run now always emits a `WorkerResult` on timeout, even if the killed backend's streams never close (e.g. an orphaned grandchild keeps stdout open behind a Windows `.cmd` shim). The runner aborts the wait after the kill-grace window instead of hanging with no output.
- Tightened researcher / reviewer role prompts toward token economy: narrow with grep before reading, read only the relevant region (no whole-file/whole-repo reads), and keep within a per-role input budget (~20k for read-only roles). Reviewer prioritizes the diff the parent supplies.
