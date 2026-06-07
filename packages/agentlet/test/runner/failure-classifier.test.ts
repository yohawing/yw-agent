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

	it("classifies hard timeout as idle_timeout", () => {
		expect(classifyFailure(baseInput({ timeoutKind: "hard" }))).toBe("idle_timeout");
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

	it("classifies missing final result on non-zero exit", () => {
		const obs = createObservations();
		obs.finished = false;
		expect(
			classifyFailure(
				baseInput({ observations: obs, exit: { exitCode: 1, signal: null }, modelHintPresent: false }),
			),
		).toBe("missing_final_result");
	});
});
