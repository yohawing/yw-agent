/**
 * Accumulates observable facts from the backend event stream. These observations are the
 * source of truth for the parts of WorkerResult the runner synthesizes (commands_run,
 * edited paths, tool errors), independent of whatever the model claims.
 */

import type { RawEvent } from "../backends/types.ts";
import type { WorkerUsage } from "../types.ts";

export interface ToolError {
	toolName: string;
	message: string;
}

/** A structured record of a read-family tool call, used for scope enforcement. */
export interface ReadOp {
	/** One of the read-only tools: read | grep | find | ls. */
	tool: string;
	/** The filesystem path the call targeted (args.path/file_path), or null when none was given. */
	path: string | null;
}

/** The read-only tools whose calls are tracked for scope enforcement. */
const READ_TOOLS = new Set(["read", "grep", "find", "ls"]);

function emptyUsage(): WorkerUsage {
	return {
		input_tokens: 0,
		output_tokens: 0,
		cached_input_tokens: 0,
		reasoning_output_tokens: 0,
		total_tokens: 0,
		cost_usd: null,
	};
}

function num(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function addUsage(acc: WorkerUsage, partial: Partial<WorkerUsage>): void {
	acc.input_tokens += num(partial.input_tokens);
	acc.output_tokens += num(partial.output_tokens);
	acc.cached_input_tokens += num(partial.cached_input_tokens);
	acc.reasoning_output_tokens += num(partial.reasoning_output_tokens);
	acc.total_tokens += num(partial.total_tokens);
	if (typeof partial.cost_usd === "number" && Number.isFinite(partial.cost_usd)) {
		acc.cost_usd = (acc.cost_usd ?? 0) + partial.cost_usd;
	}
}

export interface Observations {
	commandsRun: string[];
	editedPaths: Set<string>;
	/** Structured read-family tool calls (read/grep/find/ls), the source for scope enforcement. */
	readOps: ReadOp[];
	toolErrors: ToolError[];
	/** Final assistant text (last assistant message's concatenated text content). */
	lastAssistantText: string;
	/** True once an `agent_end` event was seen (the run reached a clean stopping point). */
	finished: boolean;
	/** Provider/stream error surfaced by an assistant message with stopReason "error". */
	providerError: string | null;
	/** True if the backend hit a context overflow (compaction with reason "overflow"). */
	contextOverflow: boolean;
	/** Token usage summed across the run's LLM calls. */
	usage: WorkerUsage;
	/** Number of events processed by observe(). Zero means the backend produced nothing (spawn failure). */
	eventCount: number;
}

export function createObservations(): Observations {
	return {
		commandsRun: [],
		editedPaths: new Set<string>(),
		readOps: [],
		toolErrors: [],
		lastAssistantText: "",
		finished: false,
		providerError: null,
		contextOverflow: false,
		usage: emptyUsage(),
		eventCount: 0,
	};
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

/**
 * A compact, auditable description of a non-bash read/search tool call, recorded into
 * commands_run so the result carries a trail of what the worker actually inspected (read-only
 * roles run no bash, so without this their commands_run would always be empty).
 */
function describeReadOp(toolName: string, args: Record<string, unknown>): string | null {
	const primary =
		asString(args.path) ??
		asString(args.file_path) ??
		asString(args.pattern) ??
		asString(args.query) ??
		asString(args.glob);
	switch (toolName) {
		case "read":
		case "ls":
		case "grep":
		case "find":
			return primary ? `${toolName} ${primary}` : toolName;
		default:
			return null;
	}
}

/** Concatenate the text parts of an assistant message's content array. */
function extractAssistantText(message: Record<string, unknown>): string {
	const content = message.content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const item of content) {
		const record = asRecord(item);
		if (record && record.type === "text" && typeof record.text === "string") {
			parts.push(record.text);
		}
	}
	return parts.join("");
}

/** Apply a single event to the observation state. */
export function observe(state: Observations, event: RawEvent): void {
	state.eventCount++;
	switch (event.type) {
		case "tool_execution_start": {
			const toolName = asString(event.toolName);
			const args = asRecord(event.args);
			if (!toolName || !args) return;
			if (toolName === "bash") {
				const command = asString(args.command);
				if (command) state.commandsRun.push(command);
			} else if (toolName === "edit" || toolName === "write") {
				const path = asString(args.path) ?? asString(args.file_path);
				if (path) state.editedPaths.add(path);
			} else {
				// Record read/search operations too, so commands_run is an audit trail of what
				// the worker inspected (read-only roles otherwise leave it empty).
				const op = describeReadOp(toolName, args);
				if (op) state.commandsRun.push(op);
				if (READ_TOOLS.has(toolName)) {
					// Keep a structured copy (tool + path) for scope enforcement, distinct from the
					// human-readable audit string above (which may carry a pattern rather than a path).
					state.readOps.push({ tool: toolName, path: asString(args.path) ?? asString(args.file_path) ?? null });
				}
			}
			return;
		}
		case "tool_execution_end": {
			if (event.isError === true) {
				const toolName = asString(event.toolName) ?? "unknown";
				state.toolErrors.push({ toolName, message: stringifyResult(event.result) });
			}
			return;
		}
		case "message_end": {
			const message = asRecord(event.message);
			if (!message || message.role !== "assistant") return;
			const text = extractAssistantText(message);
			if (text.length > 0) state.lastAssistantText = text;
			if (message.stopReason === "error") {
				state.providerError = asString(message.errorMessage) ?? "provider error";
			}
			// pi reports per-message usage (with cost); sum it across the run.
			const usage = asRecord(message.usage);
			if (usage) {
				const cost = asRecord(usage.cost);
				addUsage(state.usage, {
					input_tokens: num(usage.input),
					output_tokens: num(usage.output),
					cached_input_tokens: num(usage.cacheRead),
					total_tokens: num(usage.totalTokens),
					cost_usd: cost ? num(cost.total) : undefined,
				});
			}
			return;
		}
		case "usage": {
			// Normalized usage carrier emitted by backends that report it per turn (codex).
			const usage = asRecord(event.usage);
			if (usage) addUsage(state.usage, usage as Partial<WorkerUsage>);
			return;
		}
		case "agent_end": {
			state.finished = true;
			return;
		}
		case "compaction_start":
		case "compaction_end": {
			if (event.reason === "overflow") state.contextOverflow = true;
			return;
		}
		default:
			return;
	}
}

function stringifyResult(result: unknown): string {
	if (typeof result === "string") return result;
	const record = asRecord(result);
	if (record) {
		const output = asString(record.output) ?? asString(record.error) ?? asString(record.message);
		if (output) return output;
	}
	try {
		return JSON.stringify(result);
	} catch {
		return String(result);
	}
}
