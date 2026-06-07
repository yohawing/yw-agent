import { describe, expect, it } from "vitest";
import { createObservations } from "../../src/runner/observer.ts";
import { buildResult, deriveTests, statusForFailure } from "../../src/runner/result-builder.ts";

describe("statusForFailure", () => {
	it("maps reasons to statuses", () => {
		expect(statusForFailure(null)).toBe("ok");
		expect(statusForFailure("no_file_changed")).toBe("no_change");
		expect(statusForFailure("permission_blocked")).toBe("blocked");
		expect(statusForFailure("idle_timeout")).toBe("timeout");
		expect(statusForFailure("tool_timeout")).toBe("timeout");
		expect(statusForFailure("test_failed")).toBe("failed");
		expect(statusForFailure("provider_error")).toBe("failed");
	});
});

describe("deriveTests", () => {
	it("returns inert tests for non-testing roles", () => {
		const obs = createObservations();
		expect(deriveTests("researcher", obs, null, undefined)).toEqual({ ran: false, passed: null, details: "" });
	});

	it("infers passed when a test command ran without error", () => {
		const obs = createObservations();
		obs.commandsRun.push("pnpm test auth");
		expect(deriveTests("tester", obs, null, undefined)).toEqual({ ran: true, passed: true, details: "" });
	});

	it("infers failed when a bash tool errored", () => {
		const obs = createObservations();
		obs.commandsRun.push("vitest run");
		obs.toolErrors.push({ toolName: "bash", message: "1 failed" });
		const tests = deriveTests("tester", obs, null, undefined);
		expect(tests.ran).toBe(true);
		expect(tests.passed).toBe(false);
		expect(tests.details).toBe("1 failed");
	});

	it("honors an explicit model hint over inference", () => {
		const obs = createObservations();
		obs.commandsRun.push("vitest run");
		obs.toolErrors.push({ toolName: "bash", message: "noise" });
		const tests = deriveTests("tester", obs, { tests: { passed: true, details: "all green" } }, undefined);
		expect(tests).toEqual({ ran: true, passed: true, details: "all green" });
	});

	it("matches the provided test command even when no known runner is named", () => {
		const obs = createObservations();
		obs.commandsRun.push("make verify-auth");
		expect(deriveTests("tester", obs, null, "make verify-auth").ran).toBe(true);
	});

	it("keeps passed null when tests did not run, ignoring an incoherent hint", () => {
		const obs = createObservations();
		// No test command was run; a hint claiming passed:false with ran:false must not stick.
		const tests = deriveTests("fixer", obs, { tests: { ran: false, passed: false } }, undefined);
		expect(tests).toEqual({ ran: false, passed: null, details: "" });
	});
});

describe("buildResult", () => {
	it("prefers the model hint summary and merges extras", () => {
		const obs = createObservations();
		obs.commandsRun.push("ls");
		const result = buildResult({
			role: "researcher",
			failureReason: null,
			timeoutKind: null,
			observations: obs,
			changedFiles: [],
			tests: { ran: false, passed: null, details: "" },
			hint: { summary: "found it", next_action: "do x", extra: { evidence: ["a.ts:1"] } },
		});
		expect(result.status).toBe("ok");
		expect(result.summary).toBe("found it");
		expect(result.next_action).toBe("do x");
		expect(result.commands_run).toEqual(["ls"]);
		expect(result.extra).toEqual({ evidence: ["a.ts:1"] });
	});

	it("falls back to assistant text, then to a generated summary", () => {
		const obs = createObservations();
		obs.lastAssistantText = "  some final words  ";
		const withText = buildResult({
			role: "fixer",
			failureReason: null,
			timeoutKind: null,
			observations: obs,
			changedFiles: ["a.ts"],
			tests: { ran: false, passed: null, details: "" },
			hint: null,
		});
		expect(withText.summary).toBe("some final words");

		const empty = createObservations();
		const timedOut = buildResult({
			role: "fixer",
			failureReason: "idle_timeout",
			timeoutKind: "hard",
			observations: empty,
			changedFiles: [],
			tests: { ran: false, passed: null, details: "" },
			hint: null,
		});
		expect(timedOut.status).toBe("timeout");
		expect(timedOut.summary).toContain("hard time limit");
	});
});
