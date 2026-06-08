/**
 * Codex backend: runs `codex exec --json` as a subprocess so workers can use a Codex/ChatGPT
 * subscription (e.g. gpt-5.3-codex-spark) instead of metered API billing. Agentlet uses codex
 * only through its CLI contract.
 *
 * codex emits a thread/turn/item event schema that differs from our RawEvent vocabulary, so
 * {@link adaptCodexLine} translates each line. git-diff change detection, timeouts, and failure
 * classification in the runner are backend-independent and apply unchanged.
 *
 * Env:
 *   - AGENTLET_CODEX_BIN      executable (default: "codex")
 *   - AGENTLET_CODEX_MODEL    default model when none is given / an OpenRouter-style id is passed
 *   - AGENTLET_CODEX_SANDBOX  "bypass" | "read-only" | "workspace-write" | "danger-full-access"
 */

import { readFileSync } from "node:fs";
import { makeBackendProcess, spawnPiped } from "./spawn-util.ts";
import type { Backend, BackendProcess, BackendSpawnOptions, RawEvent } from "./types.ts";

const DEFAULT_CODEX_MODEL = "gpt-5.3-codex-spark";

/**
 * Pick the codex model. Role policies default to OpenRouter ids (which contain "/"), which codex
 * cannot use, so those are ignored in favor of a codex model. A slash-free explicit model wins.
 */
export function codexModel(optModel: string | undefined): string {
	if (optModel && !optModel.includes("/")) return optModel;
	return process.env.AGENTLET_CODEX_MODEL ?? DEFAULT_CODEX_MODEL;
}

export interface CodexSandboxContext {
	platform?: NodeJS.Platform;
	sandbox?: string;
}

/**
 * Map role tools to a codex sandbox flag. On Windows the codex sandbox is broken
 * (CreateProcessWithLogonW failure), so the default there is to bypass it; AGENTLET_CODEX_SANDBOX
 * overrides on any platform.
 */
export function codexSandboxArgs(tools: string[], ctx: CodexSandboxContext = {}): string[] {
	const platform = ctx.platform ?? process.platform;
	const sandbox = ctx.sandbox ?? process.env.AGENTLET_CODEX_SANDBOX;

	if (sandbox === "bypass") return ["--dangerously-bypass-approvals-and-sandbox"];
	if (sandbox === "read-only" || sandbox === "workspace-write" || sandbox === "danger-full-access") {
		return ["-s", sandbox];
	}
	if (platform === "win32") return ["--dangerously-bypass-approvals-and-sandbox"];
	const mode = tools.includes("edit") || tools.includes("write") ? "workspace-write" : "read-only";
	return ["-s", mode];
}

/**
 * Build the `codex exec` argv. The prompt is NOT included here: it is passed via stdin (see the
 * backend's spawn) so large multi-line prompts survive Windows `.cmd` shell quoting.
 */
export function buildCodexArgs(options: BackendSpawnOptions): string[] {
	const args = [
		"exec",
		"--json",
		"--ephemeral",
		"--skip-git-repo-check",
		"-C",
		options.cwd,
		"-m",
		codexModel(options.model),
	];
	args.push(...codexSandboxArgs(options.tools));
	return args;
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

function numberOf(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Pull changed file paths out of a codex file-change item, tolerating a few shapes. */
function changedPaths(item: Record<string, unknown>): string[] {
	const direct = asString(item.path);
	if (direct) return [direct];
	const changes = item.changes;
	if (Array.isArray(changes)) {
		const paths: string[] = [];
		for (const change of changes) {
			const record = asRecord(change);
			const path = record ? asString(record.path) : null;
			if (path) paths.push(path);
		}
		return paths;
	}
	return [];
}

/**
 * Translate one codex JSONL line into RawEvents. Returns [] for lines we don't model.
 * Exported for unit testing against captured codex output.
 */
export function adaptCodexLine(line: string): RawEvent[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return [];
	}
	const event = asRecord(parsed);
	if (!event) return [];

	switch (event.type) {
		case "thread.started":
			return [{ type: "agent_start" }];
		case "turn.completed": {
			const usage = asRecord(event.usage);
			const events: RawEvent[] = [];
			if (usage) {
				const input = numberOf(usage.input_tokens);
				const output = numberOf(usage.output_tokens);
				const cached = numberOf(usage.cached_input_tokens);
				const reasoning = numberOf(usage.reasoning_output_tokens);
				if (input > 0 || output > 0 || cached > 0 || reasoning > 0) {
					events.push({
						type: "usage",
						usage: {
							input_tokens: input,
							output_tokens: output,
							cached_input_tokens: cached,
							reasoning_output_tokens: reasoning,
							total_tokens: input + output,
							cost_usd: null,
						},
					});
				}
			}
			events.push({ type: "agent_end" });
			return events;
		}
		case "turn.failed": {
			const error = asRecord(event.error);
			const message = (error && asString(error.message)) ?? "codex turn failed";
			return [
				{
					type: "message_end",
					message: { role: "assistant", content: [], stopReason: "error", errorMessage: message },
				},
				{ type: "agent_end" },
			];
		}
		case "item.started":
		case "item.completed": {
			const item = asRecord(event.item);
			if (!item) return [];
			const itemType = asString(item.type);
			if (itemType === "command_execution") {
				const command = asString(item.command) ?? "";
				if (event.type === "item.started") {
					return [{ type: "tool_execution_start", toolName: "bash", args: { command } }];
				}
				const exitCode = item.exit_code;
				const isError = item.status === "failed" || (typeof exitCode === "number" && exitCode !== 0);
				return [
					{ type: "tool_execution_end", toolName: "bash", isError, result: { output: item.aggregated_output } },
				];
			}
			if (itemType === "agent_message") {
				if (event.type !== "item.completed") return [];
				const text = asString(item.text) ?? "";
				return [{ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } }];
			}
			if (itemType === "file_change" || (typeof itemType === "string" && itemType.includes("patch"))) {
				if (event.type !== "item.completed") return [];
				return changedPaths(item).map((path) => ({
					type: "tool_execution_start",
					toolName: "edit",
					args: { path },
				}));
			}
			return [];
		}
		default:
			return [];
	}
}

// codex has no system-prompt flag, and prepending the role prompt alone makes the model treat it
// as a persona setup and ask for direction. This directive forces single-shot execution.
const CODEX_DIRECTIVE =
	"You are running non-interactively as a one-shot worker. Start working on the task below immediately using your available tools. Do NOT ask clarifying questions, restate your role, or wait for confirmation — there will be no further input. When finished, output exactly the final fenced ```json block specified above, and nothing after it.";

/** Combine the role prompt, a non-interactive directive, and the task into a single codex prompt. */
function buildPrompt(options: BackendSpawnOptions): string {
	let rolePrompt = "";
	try {
		rolePrompt = readFileSync(options.rolePromptPath, "utf8").trim();
	} catch {
		rolePrompt = "";
	}
	const head = rolePrompt.length > 0 ? `${rolePrompt}\n\n${CODEX_DIRECTIVE}` : CODEX_DIRECTIVE;
	return `${head}\n\n# Task\n\n${options.task}`;
}

export const codexBackend: Backend = {
	name: "codex",
	effectiveModel(requested: string | undefined): string {
		return codexModel(requested);
	},
	spawn(options: BackendSpawnOptions): BackendProcess {
		const command = process.env.AGENTLET_CODEX_BIN ?? "codex";
		// Prompt goes via stdin, not argv, to avoid shell-quoting corruption of the multi-line
		// role prompt on Windows (codex resolves to a .cmd shim and must run through a shell).
		const child = spawnPiped(command, buildCodexArgs(options), options.cwd, buildPrompt(options));
		return makeBackendProcess(child, adaptCodexLine);
	},
};
