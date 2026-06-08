import { afterEach, describe, expect, it } from "vitest";
import {
	adaptCodexLine,
	buildCodexArgs,
	codexBackend,
	codexModel,
	codexSandboxArgs,
} from "../../src/backends/codex.ts";
import type { BackendSpawnOptions } from "../../src/backends/types.ts";

const baseOptions: BackendSpawnOptions = {
	cwd: "/repo",
	task: "do it",
	rolePromptPath: "/roles/fixer.md",
	tools: ["read", "edit", "write", "bash"],
};

describe("codexModel", () => {
	afterEach(() => {
		delete process.env.AGENTLET_CODEX_MODEL;
	});

	it("ignores OpenRouter-style ids (with a slash) and uses the codex default", () => {
		expect(codexModel("deepseek/deepseek-v4-flash")).toBe("gpt-5.3-codex-spark");
		expect(codexModel(undefined)).toBe("gpt-5.3-codex-spark");
	});

	it("honors a slash-free explicit model", () => {
		expect(codexModel("gpt-5.3-codex-spark")).toBe("gpt-5.3-codex-spark");
		expect(codexModel("o3")).toBe("o3");
	});

	it("respects AGENTLET_CODEX_MODEL for the default", () => {
		process.env.AGENTLET_CODEX_MODEL = "gpt-5.3-codex";
		expect(codexModel("anthropic/claude")).toBe("gpt-5.3-codex");
	});
});

describe("codexBackend.effectiveModel", () => {
	it("reports the real codex model used, not an OpenRouter request id", () => {
		expect(codexBackend.effectiveModel?.("deepseek/deepseek-v4-flash")).toBe("gpt-5.3-codex-spark");
		expect(codexBackend.effectiveModel?.(undefined)).toBe("gpt-5.3-codex-spark");
	});
});

describe("codexSandboxArgs", () => {
	it("bypasses the sandbox when explicitly requested", () => {
		expect(codexSandboxArgs([], { sandbox: "bypass", platform: "linux" })).toEqual([
			"--dangerously-bypass-approvals-and-sandbox",
		]);
	});

	it("passes an explicit sandbox mode through", () => {
		expect(codexSandboxArgs([], { sandbox: "read-only", platform: "linux" })).toEqual(["-s", "read-only"]);
	});

	it("defaults to bypass on Windows (its sandbox is broken)", () => {
		expect(codexSandboxArgs(["read"], { platform: "win32" })).toEqual(["--dangerously-bypass-approvals-and-sandbox"]);
	});

	it("derives the sandbox from tools on non-Windows", () => {
		expect(codexSandboxArgs(["read", "grep"], { platform: "linux" })).toEqual(["-s", "read-only"]);
		expect(codexSandboxArgs(["read", "edit"], { platform: "linux" })).toEqual(["-s", "workspace-write"]);
	});
});

describe("buildCodexArgs", () => {
	it("builds exec flags with cwd and model (prompt is passed via stdin, not argv)", () => {
		const args = buildCodexArgs({ ...baseOptions, model: "gpt-5.3-codex-spark" });
		expect(args.slice(0, 8)).toEqual([
			"exec",
			"--json",
			"--ephemeral",
			"--skip-git-repo-check",
			"-C",
			"/repo",
			"-m",
			"gpt-5.3-codex-spark",
		]);
		// The task/prompt text must never appear in argv.
		expect(args).not.toContain("do it");
	});
});

describe("adaptCodexLine", () => {
	it("maps lifecycle events", () => {
		expect(adaptCodexLine('{"type":"thread.started","thread_id":"x"}')).toEqual([{ type: "agent_start" }]);
		expect(adaptCodexLine('{"type":"turn.completed","usage":{}}')).toEqual([{ type: "agent_end" }]);
	});

	it("emits a normalized usage event before agent_end when turn.completed has usage", () => {
		const events = adaptCodexLine(
			'{"type":"turn.completed","usage":{"input_tokens":52419,"cached_input_tokens":37888,"output_tokens":1214,"reasoning_output_tokens":1010}}',
		);
		expect(events).toEqual([
			{
				type: "usage",
				usage: {
					input_tokens: 52419,
					output_tokens: 1214,
					cached_input_tokens: 37888,
					reasoning_output_tokens: 1010,
					total_tokens: 53633,
					cost_usd: null,
				},
			},
			{ type: "agent_end" },
		]);
	});

	it("maps a command execution to bash tool events", () => {
		const start = adaptCodexLine('{"type":"item.started","item":{"type":"command_execution","command":"ls -la"}}');
		expect(start).toEqual([{ type: "tool_execution_start", toolName: "bash", args: { command: "ls -la" } }]);

		const ok = adaptCodexLine(
			'{"type":"item.completed","item":{"type":"command_execution","command":"ls","exit_code":0,"status":"completed","aggregated_output":"a"}}',
		);
		expect(ok).toEqual([{ type: "tool_execution_end", toolName: "bash", isError: false, result: { output: "a" } }]);

		const failed = adaptCodexLine(
			'{"type":"item.completed","item":{"type":"command_execution","command":"ls","exit_code":-1,"status":"failed","aggregated_output":"boom"}}',
		);
		expect(failed[0]).toMatchObject({ type: "tool_execution_end", toolName: "bash", isError: true });
	});

	it("maps an agent message to message_end", () => {
		const events = adaptCodexLine('{"type":"item.completed","item":{"type":"agent_message","text":"done"}}');
		expect(events).toEqual([
			{ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "done" }] } },
		]);
	});

	it("maps a turn failure to an error message plus agent_end", () => {
		const events = adaptCodexLine('{"type":"turn.failed","error":{"message":"rate limited"}}');
		expect(events[0]).toMatchObject({
			type: "message_end",
			message: { stopReason: "error", errorMessage: "rate limited" },
		});
		expect(events[1]).toEqual({ type: "agent_end" });
	});

	it("maps file changes to edit paths", () => {
		const single = adaptCodexLine('{"type":"item.completed","item":{"type":"file_change","path":"a.ts"}}');
		expect(single).toEqual([{ type: "tool_execution_start", toolName: "edit", args: { path: "a.ts" } }]);

		const multi = adaptCodexLine(
			'{"type":"item.completed","item":{"type":"file_change","changes":[{"path":"a.ts"},{"path":"b.ts"}]}}',
		);
		expect(multi.map((e) => (e.args as { path: string }).path)).toEqual(["a.ts", "b.ts"]);
	});

	it("ignores unmodeled or malformed lines", () => {
		expect(adaptCodexLine("not json")).toEqual([]);
		expect(adaptCodexLine('{"type":"turn.started"}')).toEqual([]);
	});
});
