import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Backend, BackendProcess, RawEvent } from "../../src/backends/types.ts";
import { createLogger } from "../../src/runner/logger.ts";
import { runWorker } from "../../src/runner/run.ts";
import type { ResolvedTask } from "../../src/types.ts";

function fakeBackend(events: RawEvent[], exitCode = 0): Backend {
	return {
		name: "fake",
		spawn(): BackendProcess {
			async function* gen(): AsyncGenerator<RawEvent> {
				for (const event of events) {
					await Promise.resolve();
					yield event;
				}
			}
			async function* noStderr(): AsyncGenerator<string> {
				// no stderr
			}
			return {
				events: gen(),
				stderr: noStderr(),
				kill() {},
				wait() {
					return Promise.resolve({ exitCode, signal: null });
				},
			};
		},
	};
}

/** A backend whose event stream and wait() never complete, to exercise the timeout/abort path. */
function hangingBackend(): Backend {
	return {
		name: "hang",
		spawn(): BackendProcess {
			async function* gen(): AsyncGenerator<RawEvent> {
				yield { type: "agent_start" };
				await new Promise<void>(() => {}); // never resolves: simulates a wedged child
			}
			async function* noStderr(): AsyncGenerator<string> {
				// no stderr
			}
			return {
				events: gen(),
				stderr: noStderr(),
				kill() {},
				wait() {
					return new Promise(() => {}); // never resolves
				},
			};
		},
	};
}

function task(overrides: Partial<ResolvedTask> = {}): ResolvedTask {
	const cwd = mkdtempSync(join(tmpdir(), "ywa-e2e-"));
	return {
		role: "fixer",
		task: "fix it",
		cwd,
		allowedPaths: [],
		diffOnly: false,
		deniedPaths: [],
		denyGitignored: false,
		tools: ["read", "edit", "write", "bash"],
		timeouts: { idle_ms: 5000, hard_ms: 10000 },
		...overrides,
	};
}

describe("runWorker (e2e with fake backend)", () => {
	it("synthesizes a successful fixer result from observed edits", async () => {
		const events: RawEvent[] = [
			{ type: "agent_start" },
			{ type: "tool_execution_start", toolName: "edit", args: { path: "a.ts" } },
			{ type: "tool_execution_end", toolName: "edit", isError: false, result: { ok: true } },
			{
				type: "message_end",
				message: {
					role: "assistant",
					content: [
						{
							type: "text",
							text: 'Done.\n```json\n{"summary":"patched a.ts","next_action":null}\n```',
						},
					],
				},
			},
			{ type: "agent_end" },
		];
		const result = await runWorker({ task: task(), backend: fakeBackend(events) });
		expect(result.status).toBe("ok");
		expect(result.role).toBe("fixer");
		expect(result.summary).toBe("patched a.ts");
		expect(result.changed_files).toEqual(["a.ts"]);
		expect(result.failure_reason).toBeNull();
	});

	it("reports no_change when a fixer touches nothing", async () => {
		const events: RawEvent[] = [
			{
				type: "message_end",
				message: { role: "assistant", content: [{ type: "text", text: "nothing to do" }] },
			},
			{ type: "agent_end" },
		];
		const result = await runWorker({ task: task(), backend: fakeBackend(events) });
		expect(result.status).toBe("no_change");
		expect(result.failure_reason).toBe("no_file_changed");
		expect(result.changed_files).toEqual([]);
	});

	it("classifies a failing tester run as test_failed", async () => {
		const events: RawEvent[] = [
			{ type: "tool_execution_start", toolName: "bash", args: { command: "vitest run auth" } },
			{ type: "tool_execution_end", toolName: "bash", isError: true, result: { output: "1 failed" } },
			{
				type: "message_end",
				message: {
					role: "assistant",
					content: [
						{
							type: "text",
							text: '```json\n{"summary":"auth test fails","tests":{"ran":true,"passed":false,"details":"missing expiresAt"}}\n```',
						},
					],
				},
			},
			{ type: "agent_end" },
		];
		const result = await runWorker({
			task: task({ role: "tester", tools: ["read", "grep", "find", "ls", "bash"] }),
			backend: fakeBackend(events),
		});
		expect(result.status).toBe("failed");
		expect(result.failure_reason).toBe("test_failed");
		expect(result.commands_run).toEqual(["vitest run auth"]);
		expect(result.tests).toEqual({ ran: true, passed: false, details: "missing expiresAt" });
	});

	it("classifies a provider error", async () => {
		const events: RawEvent[] = [
			{
				type: "message_end",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "" }],
					stopReason: "error",
					errorMessage: "429 rate limited",
				},
			},
			{ type: "agent_end" },
		];
		const result = await runWorker({
			task: task({ role: "researcher", tools: ["read"] }),
			backend: fakeBackend(events),
		});
		expect(result.status).toBe("failed");
		expect(result.failure_reason).toBe("provider_error");
	});

	it("excludes the run's own log directory from changed_files", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "ywa-git-"));
		execFileSync("git", ["-C", cwd, "init", "-q"], { stdio: "ignore" });
		const logger = createLogger(join(cwd, ".ai", "ywa", "logs", "run1"));
		const events: RawEvent[] = [
			{
				type: "message_end",
				message: { role: "assistant", content: [{ type: "text", text: "looked around" }] },
			},
			{ type: "agent_end" },
		];
		const result = await runWorker({
			task: task({ role: "researcher", cwd, tools: ["read"] }),
			backend: fakeBackend(events),
			logger,
		});
		// The logger writes events.jsonl/result.json under cwd; they must not leak into the diff.
		expect(result.changed_files).toEqual([]);
	});

	it("captures pi-style per-message usage (with cost) into result.usage", async () => {
		const events: RawEvent[] = [
			{
				type: "message_end",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "ok" }],
					usage: {
						input: 1000,
						output: 200,
						cacheRead: 300,
						cacheWrite: 0,
						totalTokens: 1200,
						cost: { total: 0.0042 },
					},
				},
			},
			{ type: "agent_end" },
		];
		const result = await runWorker({ task: task({ role: "researcher" }), backend: fakeBackend(events) });
		expect(result.usage).toEqual({
			input_tokens: 1000,
			output_tokens: 200,
			cached_input_tokens: 300,
			reasoning_output_tokens: 0,
			total_tokens: 1200,
			cost_usd: 0.0042,
		});
	});

	it("captures a normalized usage event (codex, no cost) into result.usage", async () => {
		const events: RawEvent[] = [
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
			{ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "done" }] } },
			{ type: "agent_end" },
		];
		const result = await runWorker({ task: task({ role: "researcher" }), backend: fakeBackend(events) });
		expect(result.usage?.total_tokens).toBe(53633);
		expect(result.usage?.cost_usd).toBeNull();
	});

	it("always emits a timeout result even if the backend stream never closes after kill", async () => {
		const result = await runWorker({
			task: task({ role: "researcher", tools: ["read"], timeouts: { idle_ms: 50, hard_ms: 5000 } }),
			backend: hangingBackend(),
		});
		expect(result.status).toBe("timeout");
		expect(result.failure_reason).toBe("idle_timeout");
	}, 10000);

	it("flags a diff_only reviewer that reads from disk as a scope_violation", async () => {
		const events: RawEvent[] = [
			{ type: "tool_execution_start", toolName: "read", args: { path: "src/other.ts" } },
			{ type: "tool_execution_end", toolName: "read", isError: false, result: { ok: true } },
			{
				type: "message_end",
				message: { role: "assistant", content: [{ type: "text", text: "looks fine" }] },
			},
			{ type: "agent_end" },
		];
		const result = await runWorker({
			task: task({ role: "reviewer", tools: ["read", "grep", "find", "ls"], diffOnly: true }),
			backend: fakeBackend(events),
		});
		expect(result.status).toBe("blocked");
		expect(result.failure_reason).toBe("scope_violation");
		expect(result.extra?.scope_violations).toEqual([{ tool: "read", path: "src/other.ts", reason: "outside_diff" }]);
	});

	it("flags a reviewer reading a denied path even when not diff_only", async () => {
		const events: RawEvent[] = [
			{ type: "tool_execution_start", toolName: "grep", args: { pattern: "token", path: ".git/config" } },
			{ type: "tool_execution_end", toolName: "grep", isError: false, result: { ok: true } },
			{
				type: "message_end",
				message: { role: "assistant", content: [{ type: "text", text: "snooping" }] },
			},
			{ type: "agent_end" },
		];
		const result = await runWorker({
			task: task({ role: "reviewer", tools: ["read", "grep", "find", "ls"], deniedPaths: [".git", "target"] }),
			backend: fakeBackend(events),
		});
		expect(result.failure_reason).toBe("scope_violation");
		expect(result.extra?.scope_violations).toEqual([{ tool: "grep", path: ".git/config", reason: "denied_path" }]);
	});

	it("flags a deny_gitignored reviewer that reads a git-ignored path", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "ywa-ignore-e2e-"));
		execFileSync("git", ["-C", cwd, "init", "-q"], { stdio: "ignore" });
		writeFileSync(join(cwd, ".gitignore"), "dist/\n");
		const events: RawEvent[] = [
			{ type: "tool_execution_start", toolName: "read", args: { path: "dist/bundle.js" } },
			{ type: "tool_execution_end", toolName: "read", isError: false, result: { ok: true } },
			{
				type: "message_end",
				message: { role: "assistant", content: [{ type: "text", text: "peeked at build output" }] },
			},
			{ type: "agent_end" },
		];
		const result = await runWorker({
			// diff_only off so only the git-ignore rule can trip: isolates deny_gitignored.
			task: task({ role: "reviewer", cwd, tools: ["read", "grep", "find", "ls"], denyGitignored: true }),
			backend: fakeBackend(events),
		});
		expect(result.failure_reason).toBe("scope_violation");
		expect(result.extra?.scope_violations).toEqual([
			{ tool: "read", path: "dist/bundle.js", reason: "ignored_path" },
		]);
	});

	it("allows a diff_only reviewer to read within an explicitly allowed path", async () => {
		const events: RawEvent[] = [
			{ type: "tool_execution_start", toolName: "read", args: { path: "src/auth/session.ts" } },
			{ type: "tool_execution_end", toolName: "read", isError: false, result: { ok: true } },
			{
				type: "message_end",
				message: { role: "assistant", content: [{ type: "text", text: "reviewed" }] },
			},
			{ type: "agent_end" },
		];
		const result = await runWorker({
			task: task({
				role: "reviewer",
				tools: ["read", "grep", "find", "ls"],
				diffOnly: true,
				allowedPaths: ["src/auth"],
			}),
			backend: fakeBackend(events),
		});
		expect(result.status).toBe("ok");
		expect(result.failure_reason).toBeNull();
	});

	it("detects an edit to an already-untracked file via observed edit paths", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "ywa-git2-"));
		execFileSync("git", ["-C", cwd, "init", "-q"], { stdio: "ignore" });
		// git porcelain status for an untracked file stays "??" before and after a content edit,
		// so the observed edit path is what proves the change happened.
		const events: RawEvent[] = [
			{ type: "tool_execution_start", toolName: "edit", args: { path: "add.ts" } },
			{ type: "tool_execution_end", toolName: "edit", isError: false, result: { ok: true } },
			{
				type: "message_end",
				message: { role: "assistant", content: [{ type: "text", text: "fixed add.ts" }] },
			},
			{ type: "agent_end" },
		];
		const result = await runWorker({
			task: task({ role: "fixer", cwd }),
			backend: fakeBackend(events),
		});
		expect(result.changed_files).toEqual(["add.ts"]);
		expect(result.status).toBe("ok");
		expect(result.failure_reason).toBeNull();
	});
});
