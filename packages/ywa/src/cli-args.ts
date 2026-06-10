/**
 * Argument parsing for the ywa CLI, split out from cli.ts so it can be unit-tested without
 * triggering cli.ts's top-level `main()` side effect.
 *
 * Positionals are collected independently of position, so `run reviewer --backend codex` and
 * `run --backend codex reviewer` parse identically. Any unrecognized `-`/`--` token is captured
 * as `unknownOption` so the command can fail fast instead of silently folding it into the task
 * text.
 */

import { isRoleName, type RoleName } from "./types.ts";

export interface ParsedArgs {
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
	/** Suppress live progress lines on stderr (progress is on by default). */
	quiet: boolean;
	/** True if -h/--help appeared anywhere. */
	help: boolean;
	/** The first unrecognized option token, if any (e.g. a typo like `--bakcend`). */
	unknownOption?: string;
}

/** Options that consume the following argv token as their value. */
const VALUE_FLAGS = new Set(["--task", "--backend", "--model", "--provider", "--cwd", "--log-dir", "--db"]);

export function parseArgs(argv: string[]): ParsedArgs {
	const parsed: ParsedArgs = {
		backend: "pi",
		noLog: false,
		pretty: false,
		noDb: false,
		json: false,
		help: false,
		quiet: false,
	};
	const positionals: string[] = [];

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (VALUE_FLAGS.has(arg)) {
			const value = argv[++i];
			switch (arg) {
				case "--task":
					parsed.taskFile = value;
					break;
				case "--backend":
					parsed.backend = value;
					break;
				case "--model":
					parsed.model = value;
					break;
				case "--provider":
					parsed.provider = value;
					break;
				case "--cwd":
					parsed.cwd = value;
					break;
				case "--log-dir":
					parsed.logDir = value;
					break;
				case "--db":
					parsed.db = value;
					break;
			}
			continue;
		}
		switch (arg) {
			case "-h":
			case "--help":
				parsed.help = true;
				break;
			case "--no-log":
				parsed.noLog = true;
				break;
			case "--no-db":
				parsed.noDb = true;
				break;
			case "--quiet":
				parsed.quiet = true;
				break;
			case "--pretty":
				parsed.pretty = true;
				break;
			case "--json":
				parsed.json = true;
				break;
			default:
				// Anything that looks like an option but isn't recognized is an error (fail fast),
				// rather than being silently swallowed into the positional task text.
				if (arg.startsWith("-") && arg !== "-") {
					if (parsed.unknownOption === undefined) parsed.unknownOption = arg;
				} else {
					positionals.push(arg);
				}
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
