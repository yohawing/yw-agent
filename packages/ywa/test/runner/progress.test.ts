import { describe, expect, it } from "vitest";
import type { RawEvent } from "../../src/backends/types.ts";
import { createProgressReporter, describeEvent } from "../../src/runner/progress.ts";

describe("describeEvent", () => {
	it("marks agent start and end", () => {
		expect(describeEvent({ type: "agent_start" })).toEqual({ marker: "*", text: "start" });
		expect(describeEvent({ type: "agent_end" })).toEqual({ marker: "*", text: "done" });
	});

	it("describes a bash tool call with a truncated command", () => {
		const step = describeEvent({ type: "tool_execution_start", toolName: "bash", args: { command: "npm test" } });
		expect(step).toEqual({ marker: ">", text: "bash: npm test" });
	});

	it("describes a read tool call with its path", () => {
		const step = describeEvent({
			type: "tool_execution_start",
			toolName: "read",
			args: { path: "src/cli.ts" },
		});
		expect(step).toEqual({ marker: ">", text: "read src/cli.ts" });
	});

	it("describes a grep by its pattern when no path is given", () => {
		const step = describeEvent({
			type: "tool_execution_start",
			toolName: "grep",
			args: { pattern: "resolveDbPath" },
		});
		expect(step).toEqual({ marker: ">", text: "grep resolveDbPath" });
	});

	it("falls back to the bare tool name when args are missing", () => {
		const step = describeEvent({ type: "tool_execution_start", toolName: "read", args: {} });
		expect(step).toEqual({ marker: ">", text: "read" });
	});

	it("emits an error line only for failed tool executions", () => {
		expect(describeEvent({ type: "tool_execution_end", toolName: "bash", isError: true })).toEqual({
			marker: "!",
			text: "bash error",
		});
		expect(describeEvent({ type: "tool_execution_end", toolName: "bash", isError: false })).toBeNull();
	});

	it("marks context-overflow compaction distinctly", () => {
		expect(describeEvent({ type: "compaction_start", reason: "overflow" })).toEqual({
			marker: "~",
			text: "compacting (context overflow)",
		});
		expect(describeEvent({ type: "compaction_start" })).toEqual({ marker: "~", text: "compacting" });
	});

	it("returns null for streaming-noise events", () => {
		expect(describeEvent({ type: "message_update", assistantMessageEvent: { type: "thinking_delta" } })).toBeNull();
		expect(describeEvent({ type: "turn_start" })).toBeNull();
		expect(describeEvent({ type: "message_start", message: { role: "assistant" } })).toBeNull();
	});
});

describe("createProgressReporter", () => {
	/** A controllable clock so tests can advance time deterministically. */
	function fakeClock(start = 0) {
		let t = start;
		return {
			now: () => t,
			advance: (ms: number) => {
				t += ms;
			},
		};
	}

	it("emits a formatted line for a discrete event with elapsed time", () => {
		const lines: string[] = [];
		const clock = fakeClock();
		const reporter = createProgressReporter((l) => lines.push(l), { now: clock.now });

		clock.advance(2000);
		reporter.handle({ type: "tool_execution_start", toolName: "grep", args: { pattern: "foo" } });

		expect(lines).toEqual(["ywa 2s  > grep foo"]);
	});

	it("ignores streaming events until the heartbeat threshold, then emits 'working'", () => {
		const lines: string[] = [];
		const clock = fakeClock();
		const reporter = createProgressReporter((l) => lines.push(l), { now: clock.now, heartbeatMs: 10_000 });

		const noise: RawEvent = { type: "message_update", assistantMessageEvent: { type: "thinking_delta" } };

		clock.advance(3000);
		reporter.handle(noise); // 3s since start — below threshold, no line
		clock.advance(3000);
		reporter.handle(noise); // 6s — still below
		expect(lines).toEqual([]);

		clock.advance(5000);
		reporter.handle(noise); // 11s since last emit — heartbeat fires
		expect(lines).toEqual(["ywa 11s  . working"]);
	});

	it("resets the heartbeat clock after each emitted line", () => {
		const lines: string[] = [];
		const clock = fakeClock();
		const reporter = createProgressReporter((l) => lines.push(l), { now: clock.now, heartbeatMs: 10_000 });

		clock.advance(11_000);
		reporter.handle({ type: "message_update" }); // heartbeat at 11s
		clock.advance(5000);
		reporter.handle({ type: "tool_execution_start", toolName: "read", args: { path: "a.ts" } }); // 16s tool
		clock.advance(5000);
		reporter.handle({ type: "message_update" }); // 21s: only 5s since last emit — no heartbeat

		expect(lines).toEqual(["ywa 11s  . working", "ywa 16s  > read a.ts"]);
	});

	it("formats elapsed over a minute as Xm SS s", () => {
		const lines: string[] = [];
		const clock = fakeClock();
		const reporter = createProgressReporter((l) => lines.push(l), { now: clock.now });

		clock.advance(65_000);
		reporter.note("hard timeout — stopping", "!");

		expect(lines).toEqual(["ywa 1m05s  ! hard timeout — stopping"]);
	});

	it("note() emits an arbitrary runner line with the default marker", () => {
		const lines: string[] = [];
		const clock = fakeClock();
		const reporter = createProgressReporter((l) => lines.push(l), { now: clock.now });

		clock.advance(1000);
		reporter.note("done");

		expect(lines).toEqual(["ywa 1s  * done"]);
	});
});
