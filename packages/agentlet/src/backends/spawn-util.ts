/**
 * Shared subprocess plumbing for backends: spawning a child with piped stdout/stderr, reading
 * its output line by line, and exposing it through the {@link BackendProcess} contract. Each
 * backend supplies its own `mapLine` to turn raw stdout lines into {@link RawEvent}s.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import type { BackendExit, BackendProcess, RawEvent } from "./types.ts";

/** Child process with stdout/stderr piped (stdin may or may not be piped). */
export type PipedChild = ChildProcess & { stdout: Readable; stderr: Readable };

// On Windows a bare command (e.g. "pi", "codex") resolves to a .cmd shim, which Node can only
// run through a shell. Real executables (node.exe, absolute paths) spawn directly.
export function needsShell(command: string): boolean {
	if (process.platform !== "win32") return false;
	return !command.includes("/") && !command.includes("\\");
}

function winShellQuote(arg: string): string {
	if (arg.length > 0 && !/[\s"]/.test(arg)) return arg;
	return `"${arg.replace(/"/g, '\\"')}"`;
}

/**
 * Spawn a child with piped stdout/stderr. When `input` is provided it is written to stdin and
 * the stream is closed — used to pass large/multi-line prompts (e.g. codex) without exposing them
 * to shell quoting, which mangles newlines/quotes/pipes on Windows `.cmd` shims.
 */
export function spawnPiped(command: string, args: string[], cwd: string, input?: string): PipedChild {
	const useShell = needsShell(command);
	const finalArgs = useShell ? args.map(winShellQuote) : args;
	const child = spawn(command, finalArgs, {
		cwd,
		shell: useShell,
		stdio: [input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
		env: process.env,
	}) as PipedChild;
	if (input !== undefined && child.stdin) {
		child.stdin.write(input);
		child.stdin.end();
	}
	return child;
}

async function* readLines(stream: Readable): AsyncGenerator<string> {
	const rl = createInterface({ input: stream, crlfDelay: Number.POSITIVE_INFINITY });
	for await (const line of rl) {
		yield line;
	}
}

/**
 * Wrap a spawned child as a BackendProcess. `mapLine` converts one raw stdout line into zero or
 * more RawEvents (e.g. parse JSON, or adapt a foreign event schema into our vocabulary).
 */
export function makeBackendProcess(child: PipedChild, mapLine: (line: string) => RawEvent[]): BackendProcess {
	async function* events(): AsyncGenerator<RawEvent> {
		for await (const line of readLines(child.stdout)) {
			const trimmed = line.trim();
			if (trimmed.length === 0) continue;
			for (const event of mapLine(trimmed)) {
				yield event;
			}
		}
	}

	return {
		events: events(),
		stderr: readLines(child.stderr),
		kill(signal: NodeJS.Signals = "SIGTERM"): void {
			if (!child.killed) child.kill(signal);
		},
		wait(): Promise<BackendExit> {
			return new Promise<BackendExit>((resolve, reject) => {
				child.on("error", reject);
				child.on("close", (exitCode, signal) => resolve({ exitCode, signal }));
			});
		},
	};
}
