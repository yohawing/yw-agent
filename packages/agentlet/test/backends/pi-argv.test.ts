import { describe, expect, it } from "vitest";
import { buildPiArgs } from "../../src/backends/pi.ts";

describe("buildPiArgs", () => {
	it("builds the base flags with tools, role prompt, and task", () => {
		const args = buildPiArgs({
			cwd: "/repo",
			task: "do the thing",
			rolePromptPath: "/roles/fixer.md",
			tools: ["read", "edit", "bash"],
		});
		expect(args).toEqual([
			"--mode",
			"json",
			"--no-session",
			"--offline",
			"--no-context-files",
			"--tools",
			"read,edit,bash",
			"--append-system-prompt",
			"/roles/fixer.md",
			"-p",
			"do the thing",
		]);
	});

	it("includes provider and model when set", () => {
		const args = buildPiArgs({
			cwd: "/repo",
			task: "t",
			rolePromptPath: "/roles/tester.md",
			tools: ["read"],
			provider: "openai",
			model: "gpt-5.3-codex-spark",
		});
		expect(args).toContain("--provider");
		expect(args[args.indexOf("--provider") + 1]).toBe("openai");
		expect(args).toContain("--model");
		expect(args[args.indexOf("--model") + 1]).toBe("gpt-5.3-codex-spark");
		// task is always last
		expect(args[args.length - 2]).toBe("-p");
		expect(args[args.length - 1]).toBe("t");
	});
});
