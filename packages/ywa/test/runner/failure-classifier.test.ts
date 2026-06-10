import { describe, expect, it } from "vitest";
import { type ClassifierInput, classifyFailure } from "../../src/runner/failure-classifier.ts";
import { createObservations, type Observations } from "../../src/runner/observer.ts";

function baseInput(overrides: Partial<ClassifierInput> = {}): ClassifierInput {
	const observations: Observations = overrides.observations ?? createObservations();
	if (!overrides.observations) observations.finished = true;
	const { observations: _ignored, ...rest } = overrides;
	return {
		timeoutKind: null,
		observations,
		exit: { exitCode: 0, signal: null },
		role: "fixer",
		changedFiles: ["src/a.ts"],
		scopeViolations: [],
		modelHintPresent: true,
		testsFailed: false,
		...rest,
	};
}

describe("classifyFailure", () => {
	it("returns null for a clean run", () => {
		expect(classifyFailure(baseInput())).toBeNull();
	});

	it("classifies idle timeout", () => {
		expect(classifyFailure(baseInput({ timeoutKind: "idle" }))).toBe("idle_timeout");
	});

	it("classifies hard timeout as hard_timeout", () => {
		expect(classifyFailure(baseInput({ timeoutKind: "hard" }))).toBe("hard_timeout");
	});

	it("classifies a scope violation", () => {
		const violation = { tool: "read", path: "src/secret.ts", reason: "outside_diff" as const };
		expect(classifyFailure(baseInput({ scopeViolations: [violation] }))).toBe("scope_violation");
	});

	it("reports scope_violation ahead of a timeout that the spelunking caused", () => {
		const violation = { tool: "grep", path: ".git/config", reason: "denied_path" as const };
		expect(classifyFailure(baseInput({ scopeViolations: [violation], timeoutKind: "idle" }))).toBe("scope_violation");
	});

	it("classifies provider error", () => {
		const obs = createObservations();
		obs.providerError = "rate limited";
		expect(classifyFailure(baseInput({ observations: obs }))).toBe("provider_error");
	});

	it("classifies a context-overflow provider error", () => {
		const obs = createObservations();
		obs.providerError = "maximum context length exceeded";
		expect(classifyFailure(baseInput({ observations: obs }))).toBe("context_overflow");
	});

	it("classifies permission blocked from a tool error", () => {
		const obs = createObservations();
		obs.finished = true;
		obs.toolErrors.push({ toolName: "bash", message: "tool not allowed in this role" });
		expect(classifyFailure(baseInput({ observations: obs }))).toBe("permission_blocked");
	});

	it("classifies tool timeout", () => {
		const obs = createObservations();
		obs.finished = true;
		obs.toolErrors.push({ toolName: "bash", message: "command timed out after 120s" });
		expect(classifyFailure(baseInput({ observations: obs }))).toBe("tool_timeout");
	});

	it("classifies test failure", () => {
		expect(classifyFailure(baseInput({ testsFailed: true }))).toBe("test_failed");
	});

	it("classifies no file changed for fixer", () => {
		expect(classifyFailure(baseInput({ changedFiles: [] }))).toBe("no_file_changed");
	});

	it("does not flag no_file_changed for researcher", () => {
		expect(classifyFailure(baseInput({ role: "researcher", changedFiles: [] }))).toBeNull();
	});

	it("classifies missing final result on non-zero exit when events were observed", () => {
		const obs = createObservations();
		obs.finished = false;
		obs.eventCount = 5; // backend produced some output before crashing
		expect(
			classifyFailure(
				baseInput({ observations: obs, exit: { exitCode: 1, signal: null }, modelHintPresent: false }),
			),
		).toBe("missing_final_result");
	});

	it("classifies provider_error when backend exits non-zero with zero events (spawn failure)", () => {
		const obs = createObservations();
		obs.finished = false;
		// eventCount stays 0: the backend never produced any output (e.g. command not found)
		expect(
			classifyFailure(
				baseInput({ observations: obs, exit: { exitCode: 1, signal: null }, modelHintPresent: false }),
			),
		).toBe("provider_error");
	});
});
