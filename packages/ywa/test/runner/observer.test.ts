import { describe, expect, it } from "vitest";
import { createObservations, observe } from "../../src/runner/observer.ts";

describe("observe: command/audit trail", () => {
	it("records read/grep/find/ls operations into commandsRun for audit", () => {
		const s = createObservations();
		observe(s, { type: "tool_execution_start", toolName: "read", args: { path: "a.ts" } });
		observe(s, { type: "tool_execution_start", toolName: "grep", args: { pattern: "foo" } });
		observe(s, { type: "tool_execution_start", toolName: "find", args: { query: "*.ts" } });
		observe(s, { type: "tool_execution_start", toolName: "ls", args: { path: "src" } });
		expect(s.commandsRun).toEqual(["read a.ts", "grep foo", "find *.ts", "ls src"]);
	});

	it("keeps bash commands verbatim and routes edits to editedPaths, not commandsRun", () => {
		const s = createObservations();
		observe(s, { type: "tool_execution_start", toolName: "bash", args: { command: "vitest run" } });
		observe(s, { type: "tool_execution_start", toolName: "edit", args: { path: "a.ts" } });
		observe(s, { type: "tool_execution_start", toolName: "write", args: { path: "b.ts" } });
		expect(s.commandsRun).toEqual(["vitest run"]);
		expect([...s.editedPaths].sort()).toEqual(["a.ts", "b.ts"]);
	});

	it("falls back to the tool name when a read op has no recognizable argument", () => {
		const s = createObservations();
		observe(s, { type: "tool_execution_start", toolName: "ls", args: {} });
		expect(s.commandsRun).toEqual(["ls"]);
	});

	it("records structured readOps (tool + path) for scope enforcement", () => {
		const s = createObservations();
		observe(s, { type: "tool_execution_start", toolName: "read", args: { path: "a.ts" } });
		observe(s, { type: "tool_execution_start", toolName: "grep", args: { pattern: "foo", path: "src" } });
		observe(s, { type: "tool_execution_start", toolName: "find", args: { query: "*.ts" } });
		observe(s, { type: "tool_execution_start", toolName: "edit", args: { path: "b.ts" } });
		expect(s.readOps).toEqual([
			{ tool: "read", path: "a.ts" },
			{ tool: "grep", path: "src" },
			{ tool: "find", path: null },
		]);
	});
});
