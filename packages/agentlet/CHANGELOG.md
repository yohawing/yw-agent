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
