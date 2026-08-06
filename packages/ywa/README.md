# @yohawing/ywa

Reliable subagents for coding agents: a short-lived, structured, observable worker runtime.

Ywa is not a coding agent. It is a thin runner that a parent agent (Codex, Claude Code, …) calls from the CLI to run small jobs — research, tests, review, local fixes — as disposable workers. It wraps a backend (pi today) and enforces the execution contract the parent needs: timeouts, role-scoped tools, git diff detection, failure classification, and a structured JSON result.

## Why

Calling a coding agent as a subagent is unreliable: it can go silent, never return a final result, edit too much, or fail without a clear reason. Ywa makes the worker predictable to the parent: it always returns a machine-readable result the parent can branch on.

## Usage

```bash
ywa run <role> --task <file>
ywa run <role> "<task text>"
```

Roles: `researcher`, `tester`, `reviewer`, `fixer`.

Examples:

```bash
ywa run researcher "Find where sessions are persisted" --cwd ../my-repo
ywa run tester --task .ywa/tasks/test-auth.json
ywa run fixer --task .ywa/tasks/fix-session-types.json --model gpt-5.3-codex-spark
```

The result is always printed to stdout as one JSON line; exit code is `0` for `ok`/`no_change`, else `1`.

### Options

| Flag | Description |
|------|-------------|
| `--task <file>` | Task JSON file. When omitted, the trailing positional text is used as the task. |
| `--backend <name>` | Backend to use. Only `pi` is available in the MVP (default). |
| `--model <id>` | Model id passed to the backend. |
| `--provider <name>` | Provider passed to the backend. |
| `--cwd <dir>` | Working directory for the worker (default: the task's `cwd`, or the current directory). |
| `--log-dir <dir>` | Directory for run logs (default: `.ywa/logs/<timestamp>-<role>`). |
| `--no-log` | Disable run logging. |
| `--pretty` | Pretty-print the result JSON. |
| `-h`, `--help` | Show help. |

A role passed as the first positional (`ywa run fixer …`) overrides the role in the task file.

Each run also writes `events.jsonl`, `stderr.log`, and `result.json` to the log directory unless `--no-log` is set.

Timeouts are runner-side enforcement. `idle_ms` is a watchdog for detecting a silent or stuck backend stream; it is not guidance for the worker to stop early, give up, or return a partial result. The worker should continue until the task is complete or a real blocker is observed.

```json
{
  "status": "failed",
  "role": "tester",
  "summary": "auth.test.ts failed because the mock session lacks expiresAt.",
  "changed_files": [],
  "commands_run": ["pnpm test auth.test.ts"],
  "tests": { "ran": true, "passed": false, "details": "1 failing case" },
  "failure_reason": "test_failed",
  "next_action": "Patch the auth test fixture."
}
```

## Task file

`.ywa/tasks/*.json`:

```json
{
  "role": "fixer",
  "task": "Fix only the type error in src/auth/session.ts",
  "cwd": ".",
  "test_command": "pnpm test auth",
  "allowed_paths": ["src/auth/**"],
  "timeouts": { "idle_ms": 60000, "hard_ms": 600000 }
}
```

## Backends

Choose with `--backend pi` (default) or `--backend codex`. Both are spawned as subprocesses and adapted to the same `WorkerResult`; the runner (timeouts, git-diff detection, failure classification) is backend-independent.

### pi (default)

Runs `pi --mode json`. Control which `pi` is launched:

- `YWA_PI_BIN` — executable to run (default `pi`).
- `YWA_PI_PREFIX_ARGS` — JSON array of args inserted before pi flags.

Run pi from this monorepo's sources (works cross-platform; `node` is a real executable so no shell quoting):

```bash
YWA_PI_BIN=node
YWA_PI_PREFIX_ARGS=["--import","<repo>/node_modules/tsx/dist/loader.mjs","<repo>/packages/coding-agent/src/cli.ts"]
```

### codex

Runs `codex exec --json`, so workers can use a Codex/ChatGPT subscription (e.g. `gpt-5.3-codex-spark`) instead of metered API billing. Requires `codex login`.

- `YWA_CODEX_BIN` — executable (default `codex`).
- `YWA_CODEX_MODEL` — default model when none is given or an OpenRouter-style id (with `/`) is passed; defaults to `gpt-5.3-codex-spark`. Because role-policy models are OpenRouter ids, codex ignores them and uses this unless you pass a slash-free `--model`.
- `YWA_CODEX_SANDBOX` — `bypass` | `read-only` | `workspace-write` | `danger-full-access`. Otherwise the sandbox is derived from the role (read-only for researcher/reviewer, workspace-write for fixer).

> **Windows:** codex's sandbox fails on Windows (`CreateProcessWithLogonW failed: 1326`), so the codex backend defaults to `--dangerously-bypass-approvals-and-sandbox` there (commands run unsandboxed). Ywa's role prompts and git-diff verification still apply, but the OS-level sandbox guarantee does not. Set `YWA_CODEX_SANDBOX=read-only` to opt out (commands will then fail on Windows). On Linux/macOS the role-derived sandbox is used.

## Roles and permissions

Each role has a policy (`src/policies/<role>.json`) that scopes the backend's tool allowlist and sets a default provider/model. Workers want reliable instruction-following and cheap/fast inference, not deep reasoning — so a light model is the default:

| Role       | Tools                              | Can edit | Default model (provider) |
|------------|-----------------------------------|----------|--------------------------|
| researcher | read, grep, find, ls              | no       | deepseek/deepseek-v4-flash-0731 (openrouter) |
| reviewer   | read, grep, find, ls              | no       | deepseek/deepseek-v4-flash-0731 (openrouter) |
| tester     | read, grep, find, ls, bash        | no       | deepseek/deepseek-v4-flash-0731 (openrouter) |
| fixer      | read, grep, find, ls, edit, write, bash | yes | deepseek/deepseek-v4-flash-0731 (openrouter) |

Model/provider precedence: CLI `--model`/`--provider` > task file > role policy default. So `ywa run researcher "…"` uses the role's default with no extra flags; override per task or per invocation as needed.

Read-only restriction is enforced by pi via `--tools`. Fine-grained bash command allowlisting (e.g. restricting tester's bash to test commands) is planned for a follow-up.

## What the runner guarantees

Regardless of how the backend model behaves, the runner synthesizes:

- `status` / `failure_reason` — classified from observed events, timeouts, and git state.
- `changed_files` — from `git status` before/after (read-only; falls back to observed edit/write paths outside git).
- `commands_run` — from observed bash tool calls.
- `tests` — inferred from observed test commands and the model's hint.

`summary` and `next_action` (and role-specific extras like `evidence`/`issues`) are taken from the model's final JSON block when present.

## Profiling (SQLite)

Every run is appended to a SQLite database (built on Node's built-in `node:sqlite`, no extra dependency) so a session of worker calls becomes a queryable profile. Each row records the backend, the *effective* model used (codex rows show the real codex model, not the requested OpenRouter id), role, status, wall-clock duration, token usage, cost, change/command counts, and the full result JSON.

- Default location: `.ywa/ywa.db` (gitignored). Override with `--db <file>` or `YWA_DB`; disable a single run with `--no-db`.
- `ywa stats` aggregates by `(backend, model, role)` — run count, success rate, and average latency/tokens/cost:

```
$ ywa stats
backend  model                       role        runs   ok  avg_ms  avg_tok  avg_cost  sum_cost
-------  --------------------------  ----------  ----  ---  ------  -------  --------  --------
codex    gpt-5.3-codex-spark         researcher     1  1/1   20.0s   42,731         -         -
pi       deepseek/deepseek-v4-flash-0731  researcher     1  1/1    6.6s    7,323   $0.0005   $0.0005
```

`avg_cost`/`sum_cost` are `-` for subscription backends (codex) that don't report metered cost. Use `ywa stats --json` to get the rows as JSON for further analysis. The raw `runs` table (including `result_json`) can be queried directly with any SQLite client for per-run drill-down.
