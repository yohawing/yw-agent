import { describe, expect, it } from "vitest";
import { createObservations } from "../../src/runner/observer.ts";
import { buildResult, deriveTests, statusForFailure } from "../../src/runner/result-builder.ts";

describe("statusForFailure", () => {
	it("maps reasons to statuses", () => {
		expect(statusForFailure(null)).toBe("ok");
		expect(statusForFailure("no_file_changed")).toBe("no_change");
		expect(statusForFailure("permission_blocked")).toBe("blocked");
		expect(statusForFailure("idle_timeout")).toBe("timeout");
		expect(statusForFailure("hard_timeout")).toBe("timeout");
		expect(statusForFailure("tool_timeout")).toBe("timeout");
		expect(statusForFailure("test_failed")).toBe("failed");
		expect(statusForFailure("provider_error")).toBe("failed");
		expect(statusForFailure("scope_violation")).toBe("blocked");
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
			scopeViolations: [],
		});
		expect(result.status).toBe("ok");
		expect(result.summary).toBe("found it");
		expect(result.next_action).toBe("do x");
		expect(result.commands_run).toEqual(["ls"]);
		expect(result.extra).toEqual({ evidence: ["a.ts:1"] });
	});

	it("surfaces scope violations under extra alongside model extras", () => {
		const obs = createObservations();
		const result = buildResult({
			role: "reviewer",
			failureReason: "scope_violation",
			timeoutKind: null,
			observations: obs,
			changedFiles: [],
			tests: { ran: false, passed: null, details: "" },
			hint: { summary: "reviewed", extra: { risk: "low" } },
			scopeViolations: [{ tool: "read", path: ".git/config", reason: "denied_path" }],
		});
		expect(result.status).toBe("blocked");
		expect(result.extra).toEqual({
			risk: "low",
			scope_violations: [{ tool: "read", path: ".git/config", reason: "denied_path" }],
		});
	});

	it("uses spawn-failure summary when provider_error with zero events", () => {
		const obs = createObservations();
		// eventCount stays 0: backend never started
		const result = buildResult({
			role: "tester",
			failureReason: "provider_error",
			timeoutKind: null,
			observations: obs,
			changedFiles: [],
			tests: { ran: false, passed: null, details: "" },
			hint: null,
			scopeViolations: [],
		});
		expect(result.status).toBe("failed");
		expect(result.summary).toContain("failed to start");
	});

	it("uses provider-error summary when provider_error with some events", () => {
		const obs = createObservations();
		obs.eventCount = 3;
		obs.providerError = "rate limited";
		const result = buildResult({
			role: "researcher",
			failureReason: "provider_error",
			timeoutKind: null,
			observations: obs,
			changedFiles: [],
			tests: { ran: false, passed: null, details: "" },
			hint: null,
			scopeViolations: [],
		});
		expect(result.summary).toContain("provider");
		expect(result.summary).not.toContain("failed to start");
	});

	it("attaches partial_progress on timeout with observations snapshot", () => {
		const obs = createObservations();
		obs.commandsRun.push("npx vitest --run");
		obs.readOps.push({ tool: "read", path: "src/auth.ts" });
		obs.readOps.push({ tool: "grep", path: null });
		obs.editedPaths.add("src/fix.ts");
		obs.toolErrors.push({ toolName: "bash", message: "test failed: auth.test.ts" });
		obs.lastAssistantText = "I found the issue in auth.ts, the session token is not being refreshed";
		const result = buildResult({
			role: "tester",
			failureReason: "idle_timeout",
			timeoutKind: "idle",
			observations: obs,
			changedFiles: [],
			tests: { ran: true, passed: false, details: "test failed" },
			hint: null,
			scopeViolations: [],
		});
		expect(result.status).toBe("timeout");
		expect(result.next_action).toContain("Continue with a narrower follow-up task");
		expect(result.extra).toBeDefined();
		const progress = result.extra?.partial_progress as Record<string, unknown>;
		expect(progress).toBeDefined();
		expect(progress.reads).toEqual([
			{ tool: "read", path: "src/auth.ts" },
			{ tool: "grep", path: null },
		]);
		expect(progress.edited_paths).toEqual(["src/fix.ts"]);
		expect(progress.errors).toEqual([{ tool: "bash", message: "test failed: auth.test.ts" }]);
		expect(progress.last_assistant_text).toContain("session token");
	});

	it("does not attach partial_progress when there is no timeout", () => {
		const obs = createObservations();
		obs.commandsRun.push("ls");
		const result = buildResult({
			role: "researcher",
			failureReason: null,
			timeoutKind: null,
			observations: obs,
			changedFiles: [],
			tests: { ran: false, passed: null, details: "" },
			hint: { summary: "done" },
			scopeViolations: [],
		});
		expect(result.extra?.partial_progress).toBeUndefined();
	});

	it("merges partial_progress with scope_violations and model extras on timeout", () => {
		const obs = createObservations();
		obs.readOps.push({ tool: "read", path: ".git/config" });
		obs.lastAssistantText = "checking config";
		const result = buildResult({
			role: "reviewer",
			failureReason: "scope_violation",
			timeoutKind: "hard",
			observations: obs,
			changedFiles: [],
			tests: { ran: false, passed: null, details: "" },
			hint: { summary: "partial review", extra: { risk: "high" } },
			scopeViolations: [{ tool: "read", path: ".git/config", reason: "denied_path" }],
		});
		expect(result.extra?.risk).toBe("high");
		expect(result.extra?.scope_violations).toHaveLength(1);
		expect(result.extra?.partial_progress).toBeDefined();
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
			scopeViolations: [],
		});
		expect(withText.summary).toBe("some final words");

		const empty = createObservations();
		const timedOut = buildResult({
			role: "fixer",
			failureReason: "hard_timeout",
			timeoutKind: "hard",
			observations: empty,
			changedFiles: [],
			tests: { ran: false, passed: null, details: "" },
			hint: null,
			scopeViolations: [],
		});
		expect(timedOut.status).toBe("timeout");
		expect(timedOut.summary).toContain("hard time limit");
	});
});
