/**
 * Live progress reporting for a worker run.  The backend event stream is mostly token-level
 * streaming noise; this module distills it into a sparse sequence of human-readable one-liners
 * (tool calls, errors, phase transitions) emitted to a sink (stderr in the CLI).
 *
 * The point is diagnosability under timeout: when a worker is killed, the last progress line
 * shows exactly what it was doing, instead of the run being a silent black box. Long silent
 * stretches (e.g. a model's extended thinking phase, which streams deltas but calls no tools)
 * are covered by a throttled "working" heartbeat so the run never looks frozen.
 */

import type { RawEvent } from "../backends/types.ts";

/** A distilled progress step: a short marker glyph plus a human-readable body. */
export interface ProgressStep {
	/** ASCII marker (kept ASCII for Windows console safety): `>` tool, `!` error, `~`/`*`/`.`. */
	marker: string;
	text: string;
}

export interface ProgressReporter {
	/** Feed one backend event; emits a line for discrete events or a throttled heartbeat. */
	handle(event: RawEvent): void;
	/** Emit an arbitrary runner-level note (e.g. a timeout kill) with the current elapsed time. */
	note(text: string, marker?: string): void;
}

function str(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function truncate(text: string, max: number): string {
	const t = text.trim().replace(/\s+/g, " ");
	return t.length <= max ? t : `${t.slice(0, max)}…`;
}

/** Describe a tool call compactly: `bash: npm test`, `read src/a.ts`, `grep pattern`. */
function describeTool(toolName: string, args: Record<string, unknown>): string {
	switch (toolName) {
		case "bash": {
			const cmd = str(args.command);
			return cmd ? `bash: ${truncate(cmd, 80)}` : "bash";
		}
		case "edit":
		case "write": {
			const path = str(args.path) ?? str(args.file_path);
			return path ? `${toolName} ${path}` : toolName;
		}
		case "read":
		case "ls":
		case "grep":
		case "find": {
			const target = str(args.path) ?? str(args.file_path) ?? str(args.pattern) ?? str(args.query) ?? str(args.glob);
			return target ? `${toolName} ${truncate(target, 80)}` : toolName;
		}
		default:
			return toolName;
	}
}

/**
 * Map a raw event to a discrete progress step, or null when the event is streaming noise
 * (token deltas) or otherwise not worth a line.  Pure and stateless — exported for testing.
 */
export function describeEvent(event: RawEvent): ProgressStep | null {
	switch (event.type) {
		case "agent_start":
			return { marker: "*", text: "start" };
		case "tool_execution_start": {
			const toolName = str(event.toolName);
			const args = asRecord(event.args);
			if (!toolName) return null;
			return { marker: ">", text: describeTool(toolName, args ?? {}) };
		}
		case "tool_execution_end": {
			if (event.isError !== true) return null;
			const toolName = str(event.toolName) ?? "tool";
			return { marker: "!", text: `${toolName} error` };
		}
		case "compaction_start":
			return { marker: "~", text: event.reason === "overflow" ? "compacting (context overflow)" : "compacting" };
		case "agent_end":
			return { marker: "*", text: "done" };
		default:
			return null;
	}
}

function formatElapsed(ms: number): string {
	const totalSec = Math.max(0, Math.floor(ms / 1000));
	if (totalSec < 60) return `${totalSec}s`;
	const m = Math.floor(totalSec / 60);
	const s = totalSec % 60;
	return `${m}m${s.toString().padStart(2, "0")}s`;
}

export interface ProgressOptions {
	/** Clock injection for tests. Defaults to Date.now. */
	now?: () => number;
	/** Heartbeat threshold: emit "working" if this long passed since the last line. Default 10s. */
	heartbeatMs?: number;
}

/**
 * Create a stateful reporter that writes one formatted line per emitted step to `sink`.
 * Line format: `ywa <elapsed>  <marker> <text>` (elapsed measured from creation time).
 */
export function createProgressReporter(sink: (line: string) => void, options: ProgressOptions = {}): ProgressReporter {
	const now = options.now ?? Date.now;
	const heartbeatMs = options.heartbeatMs ?? 10_000;
	const start = now();
	let lastEmit = start;

	function emit(step: ProgressStep, at: number): void {
		lastEmit = at;
		sink(`ywa ${formatElapsed(at - start)}  ${step.marker} ${step.text}`);
	}

	return {
		handle(event: RawEvent): void {
			const at = now();
			const step = describeEvent(event);
			if (step) {
				emit(step, at);
				return;
			}
			// Streaming-only stretch (thinking/text deltas keep the worker alive but are individually
			// noise). Surface one heartbeat per interval so a long thinking phase isn't silent.
			if (at - lastEmit >= heartbeatMs) {
				emit({ marker: ".", text: "working" }, at);
			}
		},
		note(text: string, marker = "*"): void {
			emit({ marker, text }, now());
		},
	};
}
