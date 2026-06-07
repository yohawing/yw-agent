#!/usr/bin/env node
/**
 * Agentlet CLI: run a short-lived, structured worker and print its WorkerResult as JSON.
 *
 *   agentlet run <role> --task <file> [options]
 *   agentlet run <role> "<task text>" [options]
 */

import { join } from "node:path";
import { BACKEND_NAMES, getBackend } from "./backends/registry.ts";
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
}

const HELP = `agentlet - reliable subagents for coding agents

Usage:
  agentlet run <role> --task <file> [options]
  agentlet run <role> "<task text>" [options]

Roles:
  ${ROLE_NAMES.join(", ")}

Options:
  --task <file>       Task JSON file (.agentlet/tasks/*.json)
  --backend <name>    Backend to use: pi (default) or codex
  --model <id>        Model id passed to the backend
  --provider <name>   Provider passed to the backend
  --cwd <dir>         Working directory for the worker (default: task.cwd or .)
  --log-dir <dir>     Directory for run logs (default: .agentlet/logs/<ts>-<role>)
  --no-log            Disable run logging
  --pretty            Pretty-print the result JSON
  -h, --help          Show this help

The result is always printed to stdout as JSON. Exit code is 0 for status ok/no_change,
otherwise 1.
`;

function parseArgs(argv: string[]): ParsedArgs {
	const parsed: ParsedArgs = { backend: "pi", noLog: false, pretty: false };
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
			case "--pretty":
				parsed.pretty = true;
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
	return join(cwd, ".agentlet", "logs", `${stamp}-${role}`);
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
	const logger = args.noLog ? nullLogger() : createLogger(args.logDir ?? defaultLogDir(task.cwd, task.role));

	const result: WorkerResult = await runWorker({ task, backend, logger });

	process.stdout.write(`${JSON.stringify(result, null, args.pretty ? 2 : 0)}\n`);
	return result.status === "ok" || result.status === "no_change" ? 0 : 1;
}

async function main(argv: string[]): Promise<void> {
	if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
		process.stdout.write(HELP);
		process.exit(0);
	}

	const [command, ...rest] = argv;
	if (command !== "run") {
		process.stderr.write(`Unknown command "${command}". Run \`agentlet --help\`.\n`);
		process.exit(2);
	}

	try {
		const code = await runCommand(rest);
		process.exit(code);
	} catch (error) {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		process.exit(1);
	}
}

void main(process.argv.slice(2));
