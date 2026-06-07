/**
 * Pi backend: launches `pi --mode json` as a subprocess and exposes its NDJSON event
 * stream. Agentlet only uses pi through its CLI contract; it does not link pi as a library.
 *
 * Process resolution (so dev-from-sources and installed pi both work):
 *   - AGENTLET_PI_BIN        executable to run (default: "pi")
 *   - AGENTLET_PI_PREFIX_ARGS JSON array of args inserted before pi flags
 *
 * Example for running pi from this monorepo's sources on any OS:
 *   AGENTLET_PI_BIN=node
 *   AGENTLET_PI_PREFIX_ARGS=["--import","<repo>/node_modules/tsx/dist/loader.mjs","<repo>/packages/coding-agent/src/cli.ts"]
 */

import { makeBackendProcess, spawnPiped } from "./spawn-util.ts";
import type { Backend, BackendProcess, BackendSpawnOptions, RawEvent } from "./types.ts";

/** Build the pi CLI flags for a worker run. Exported for unit testing without spawning. */
export function buildPiArgs(options: BackendSpawnOptions): string[] {
	const args = [
		"--mode",
		"json",
		"--no-session",
		"--offline",
		"--no-context-files",
		"--tools",
		options.tools.join(","),
		"--append-system-prompt",
		options.rolePromptPath,
	];
	if (options.provider) {
		args.push("--provider", options.provider);
	}
	if (options.model) {
		args.push("--model", options.model);
	}
	args.push("-p", options.task);
	return args;
}

function resolvePiCommand(): { command: string; prefixArgs: string[] } {
	const command = process.env.AGENTLET_PI_BIN ?? "pi";
	const rawPrefix = process.env.AGENTLET_PI_PREFIX_ARGS;
	let prefixArgs: string[] = [];
	if (rawPrefix) {
		const parsed = JSON.parse(rawPrefix);
		if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
			throw new Error("AGENTLET_PI_PREFIX_ARGS must be a JSON array of strings");
		}
		prefixArgs = parsed;
	}
	return { command, prefixArgs };
}

/** Parse one pi NDJSON line into a RawEvent (pi already emits our event vocabulary). */
function mapPiLine(line: string): RawEvent[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return []; // non-JSON noise on stdout is ignored
	}
	if (parsed && typeof parsed === "object" && typeof (parsed as { type?: unknown }).type === "string") {
		return [parsed as RawEvent];
	}
	return [];
}

export const piBackend: Backend = {
	name: "pi",
	spawn(options: BackendSpawnOptions): BackendProcess {
		const { command, prefixArgs } = resolvePiCommand();
		const child = spawnPiped(command, [...prefixArgs, ...buildPiArgs(options)], options.cwd);
		return makeBackendProcess(child, mapPiLine);
	},
};
