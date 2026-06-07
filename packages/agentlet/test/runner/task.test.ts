import { describe, expect, it } from "vitest";
import { loadPolicy, resolveTask } from "../../src/runner/task.ts";

describe("loadPolicy", () => {
	it("loads per-role tools and default provider/model", () => {
		expect(loadPolicy("researcher")).toMatchObject({
			role: "researcher",
			tools: ["read", "grep", "find", "ls"],
			provider: "openrouter",
			model: "deepseek/deepseek-v4-flash",
		});
		expect(loadPolicy("tester").tools).toContain("bash");
		expect(loadPolicy("fixer").tools).toContain("edit");
	});
});

describe("resolveTask precedence", () => {
	it("falls back to the role policy's default model/provider", () => {
		const resolved = resolveTask({ task: "investigate" }, { role: "researcher" });
		expect(resolved.provider).toBe("openrouter");
		expect(resolved.model).toBe("deepseek/deepseek-v4-flash");
		expect(resolved.tools).toEqual(["read", "grep", "find", "ls"]);
	});

	it("lets the task file override the policy default", () => {
		const resolved = resolveTask({ task: "x", model: "task/model", provider: "taskprov" }, { role: "fixer" });
		expect(resolved.model).toBe("task/model");
		expect(resolved.provider).toBe("taskprov");
	});

	it("lets a CLI override beat both task file and policy", () => {
		const resolved = resolveTask({ task: "x", model: "task/model" }, { role: "fixer", model: "cli/model" });
		expect(resolved.model).toBe("cli/model");
	});

	it("requires a role from either source", () => {
		expect(() => resolveTask({ task: "x" }, {})).toThrow(/role is required/);
	});
});
