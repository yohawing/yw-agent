#!/usr/bin/env node
/**
 * Ywa CLI: run a short-lived, structured worker and print its WorkerResult as JSON.
 *
 *   ywa run <role> --task <file> [options]
 *   ywa run <role> "<task text>" [options]
 */

import { join } from "node:path";
import { BACKEND_NAMES, getBackend } from "./backends/registry.ts";
import { bootstrap } from "./bootstrap.ts";
import { parseArgs } from "./cli-args.ts";
import { openRunDb, resolveDbPath } from "./profile/db.ts";
import { formatStatsTable } from "./profile/format.ts";
import type { RunRecord } from "./profile/types.ts";
import { ensureYwaExcluded } from "./runner/git-exclude.ts";
import { createLogger, nullLogger } from "./runner/logger.ts";
import { runWorker } from "./runner/run.ts";
import { loadTaskFile, resolveTask, type TaskOverrides } from "./runner/task.ts";
import { ROLE_NAMES, type RoleName, type TaskFile, type WorkerResult } from "./types.ts";

const HELP = `ywa - reliable subagents for coding agents

Usage:
  ywa run <role> --task <file> [options]
  ywa run <role> "<task text>" [options]
  ywa stats [options]

Roles:
  ${ROLE_NAMES.join(", ")}

Run options:
  --task <file>       Task JSON file (.ai/ywa/tasks/*.json)
  --backend <name>    Backend to use: pi (default) or codex
  --model <id>        Model id passed to the backend
  --provider <name>   Provider passed to the backend
  --cwd <dir>         Working directory for the worker (default: task.cwd or .)
  --log-dir <dir>     Directory for run logs (default: .ai/ywa/logs/<ts>-<role>)
  --no-log            Disable run logging
  --db <file>         Run database (default: YWA_DB or .ai/ywa/ywa.db)
  --no-db             Do not record this run to the database
  --quiet             Suppress live progress lines on stderr
  --pretty            Pretty-print the result JSON
  -h, --help          Show this help

stats options:
  --db <file>         Run database to read (default: YWA_DB or .ai/ywa/ywa.db)
  --cwd <dir>         Base directory for the default db path
  --json              Print aggregated rows as JSON instead of a table

Every run is recorded to a SQLite db (one row per run: backend, model, role, status,
duration, tokens, cost) so backends/models can be profiled with \`ywa stats\`.

Scratch output lives under <cwd>/.ai/ywa (logs + db) and .ai/ is auto-added to the repo's
local .git/info/exclude so it never dirties the target repo. Set YWA_LOG_DIR and/or
YWA_DB to relocate logs/db out of the target repo entirely.

The result is always printed to stdout as JSON. Exit code is 0 for status ok/no_change,
otherwise 1.
`;

function defaultLogDir(cwd: string, role: RoleName): string {
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	// YWA_LOG_DIR relocates the log base out of the target repo when dogfooding elsewhere.
	const base = process.env.YWA_LOG_DIR ?? join(cwd, ".ai", "ywa", "logs");
	return join(base, `${stamp}-${role}`);
}

async function runCommand(argv: string[]): Promise<number> {
	const args = parseArgs(argv);
	if (args.unknownOption) {
		process.stderr.write(`Unknown option "${args.unknownOption}". Run \`ywa --help\`.\n`);
		return 2;
	}

	const backend = getBackend(args.backend);
	if (!backend) {
		process.stderr.write(`Unsupported backend "${args.backend}". Available: ${BACKEND_NAMES.join(", ")}.\n`);
		return 2;
	}

	let taskFile: TaskFile;
	if (args.taskFile) {
		taskFile = loadTaskFile(args.taskFile);
	} else if (args.taskText) {
		taskFile = { task: args.taskText };
	} else {
		process.stderr.write("Provide a task: either --task <file> or a task text argument.\n");
		return 2;
	}

	const overrides: TaskOverrides = {
		role: args.role,
		cwd: args.cwd,
		model: args.model,
		provider: args.provider,
	};

	const task = resolveTask(taskFile, overrides);
	// Keep Ywa's scratch output from dirtying the target repo as untracked noise.
	ensureYwaExcluded(task.cwd);
	const logger = args.noLog ? nullLogger() : createLogger(args.logDir ?? defaultLogDir(task.cwd, task.role));

	const startedIso = new Date().toISOString();
	const startedAt = Date.now();
	// Live progress goes to stderr (on by default) so stdout stays a clean JSON channel and a
	// run is never a silent black box — on timeout the last line shows what the worker was doing.
	const onProgress = args.quiet ? undefined : (line: string) => process.stderr.write(`${line}\n`);
	const result: WorkerResult = await runWorker({ task, backend, logger, onProgress });
	const durationMs = Date.now() - startedAt;

	// Surface the log location on stderr (not stdout) so the parent can find partial output —
	// especially on timeout, where the events.jsonl is the only record of how far the worker got.
	if (logger.dir) process.stderr.write(`ywa: logs at ${logger.dir}\n`);

	if (!args.noDb) {
		await recordRun(args.db, {
			runId: startedIso,
			ts: startedIso,
			backend: backend.name,
			model: backend.effectiveModel?.(task.model) ?? task.model ?? null,
			provider: task.provider ?? null,
			task: task.task,
			cwd: task.cwd,
			durationMs,
			logDir: logger.dir || null,
			result,
		});
	}

	process.stdout.write(`${JSON.stringify(result, null, args.pretty ? 2 : 0)}\n`);
	return result.status === "ok" || result.status === "no_change" ? 0 : 1;
}

/** Record a run to the SQLite db. Profiling must never break a run, so failures only warn. */
async function recordRun(dbOverride: string | undefined, record: RunRecord): Promise<void> {
	try {
		const db = await openRunDb(resolveDbPath(record.cwd, dbOverride));
		db.record(record);
		db.close();
	} catch (error) {
		process.stderr.write(`ywa: failed to record run to db: ${error instanceof Error ? error.message : error}\n`);
	}
}

async function statsCommand(argv: string[]): Promise<number> {
	const args = parseArgs(argv);
	if (args.unknownOption) {
		process.stderr.write(`Unknown option "${args.unknownOption}". Run \`ywa --help\`.\n`);
		return 2;
	}
	const cwd = args.cwd ?? process.cwd();
	const dbPath = resolveDbPath(cwd, args.db);
	const db = await openRunDb(dbPath);
	try {
		const rows = db.stats();
		if (args.json || args.pretty) {
			process.stdout.write(`${JSON.stringify(rows, null, args.pretty ? 2 : 0)}\n`);
		} else {
			process.stdout.write(`${formatStatsTable(rows)}\n`);
		}
		return 0;
	} finally {
		db.close();
	}
}

async function main(argv: string[]): Promise<void> {
	// Self-bootstrap: load .env.local and auto-discover pi from monorepo sources.
	bootstrap();

	// Help works with no command and regardless of -h/--help position (e.g. `run --help`).
	if (argv.length === 0 || argv.includes("-h") || argv.includes("--help")) {
		process.stdout.write(HELP);
		process.exit(0);
	}

	const [command, ...rest] = argv;
	if (command !== "run" && command !== "stats") {
		process.stderr.write(`Unknown command "${command}". Run \`ywa --help\`.\n`);
		process.exit(2);
	}

	try {
		const code = command === "stats" ? await statsCommand(rest) : await runCommand(rest);
		process.exit(code);
	} catch (error) {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		process.exit(1);
	}
}

void main(process.argv.slice(2));
