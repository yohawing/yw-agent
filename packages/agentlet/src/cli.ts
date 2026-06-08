#!/usr/bin/env node
/**
 * Agentlet CLI: run a short-lived, structured worker and print its WorkerResult as JSON.
 *
 *   agentlet run <role> --task <file> [options]
 *   agentlet run <role> "<task text>" [options]
 */

import { join } from "node:path";
import { BACKEND_NAMES, getBackend } from "./backends/registry.ts";
import { openRunDb, resolveDbPath } from "./profile/db.ts";
import { formatStatsTable } from "./profile/format.ts";
import type { RunRecord } from "./profile/types.ts";
import { ensureAgentletExcluded } from "./runner/git-exclude.ts";
import { createLogger, nullLogger } from "./runner/logger.ts";
import { runWorker } from "./runner/run.ts";
import { loadTaskFile, resolveTask, type TaskOverrides } from "./runner/task.ts";
import { isRoleName, ROLE_NAMES, type RoleName, type TaskFile, type WorkerResult } from "./types.ts";

interface ParsedArgs {
	role?: RoleName;
	taskFile?: string;
	taskText?: string;
	backend: string;
	model?: string;
	provider?: string;
	cwd?: string;
	logDir?: string;
	noLog: boolean;
	pretty: boolean;
	db?: string;
	noDb: boolean;
	json: boolean;
}

const HELP = `agentlet - reliable subagents for coding agents

Usage:
  agentlet run <role> --task <file> [options]
  agentlet run <role> "<task text>" [options]
  agentlet stats [options]

Roles:
  ${ROLE_NAMES.join(", ")}

Run options:
  --task <file>       Task JSON file (.agentlet/tasks/*.json)
  --backend <name>    Backend to use: pi (default) or codex
  --model <id>        Model id passed to the backend
  --provider <name>   Provider passed to the backend
  --cwd <dir>         Working directory for the worker (default: task.cwd or .)
  --log-dir <dir>     Directory for run logs (default: .agentlet/logs/<ts>-<role>)
  --no-log            Disable run logging
  --db <file>         Run database (default: AGENTLET_DB or .agentlet/agentlet.db)
  --no-db             Do not record this run to the database
  --pretty            Pretty-print the result JSON
  -h, --help          Show this help

stats options:
  --db <file>         Run database to read (default: AGENTLET_DB or .agentlet/agentlet.db)
  --cwd <dir>         Base directory for the default db path
  --json              Print aggregated rows as JSON instead of a table

Every run is recorded to a SQLite db (one row per run: backend, model, role, status,
duration, tokens, cost) so backends/models can be profiled with \`agentlet stats\`.

Scratch output lives under <cwd>/.agentlet (logs + db) and is auto-added to the repo's
local .git/info/exclude so it never dirties the target repo. Set AGENTLET_LOG_DIR and/or
AGENTLET_DB to relocate logs/db out of the target repo entirely.

The result is always printed to stdout as JSON. Exit code is 0 for status ok/no_change,
otherwise 1.
`;

function parseArgs(argv: string[]): ParsedArgs {
	const parsed: ParsedArgs = { backend: "pi", noLog: false, pretty: false, noDb: false, json: false };
	const positionals: string[] = [];

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		switch (arg) {
			case "--task":
				parsed.taskFile = argv[++i];
				break;
			case "--backend":
				parsed.backend = argv[++i];
				break;
			case "--model":
				parsed.model = argv[++i];
				break;
			case "--provider":
				parsed.provider = argv[++i];
				break;
			case "--cwd":
				parsed.cwd = argv[++i];
				break;
			case "--log-dir":
				parsed.logDir = argv[++i];
				break;
			case "--no-log":
				parsed.noLog = true;
				break;
			case "--db":
				parsed.db = argv[++i];
				break;
			case "--no-db":
				parsed.noDb = true;
				break;
			case "--pretty":
				parsed.pretty = true;
				break;
			case "--json":
				parsed.json = true;
				break;
			default:
				positionals.push(arg);
				break;
		}
	}

	if (positionals.length > 0 && isRoleName(positionals[0])) {
		parsed.role = positionals[0];
		positionals.shift();
	}
	if (positionals.length > 0) {
		parsed.taskText = positionals.join(" ");
	}
	return parsed;
}

function defaultLogDir(cwd: string, role: RoleName): string {
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	// AGENTLET_LOG_DIR relocates the log base out of the target repo when dogfooding elsewhere.
	const base = process.env.AGENTLET_LOG_DIR ?? join(cwd, ".agentlet", "logs");
	return join(base, `${stamp}-${role}`);
}

async function runCommand(argv: string[]): Promise<number> {
	const args = parseArgs(argv);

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
	// Keep Agentlet's scratch output from dirtying the target repo as untracked noise.
	ensureAgentletExcluded(task.cwd);
	const logger = args.noLog ? nullLogger() : createLogger(args.logDir ?? defaultLogDir(task.cwd, task.role));

	const startedIso = new Date().toISOString();
	const startedAt = Date.now();
	const result: WorkerResult = await runWorker({ task, backend, logger });
	const durationMs = Date.now() - startedAt;

	// Surface the log location on stderr (not stdout) so the parent can find partial output —
	// especially on timeout, where the events.jsonl is the only record of how far the worker got.
	if (logger.dir) process.stderr.write(`agentlet: logs at ${logger.dir}\n`);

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
		process.stderr.write(`agentlet: failed to record run to db: ${error instanceof Error ? error.message : error}\n`);
	}
}

async function statsCommand(argv: string[]): Promise<number> {
	const args = parseArgs(argv);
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
	if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
		process.stdout.write(HELP);
		process.exit(0);
	}

	const [command, ...rest] = argv;
	if (command !== "run" && command !== "stats") {
		process.stderr.write(`Unknown command "${command}". Run \`agentlet --help\`.\n`);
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
