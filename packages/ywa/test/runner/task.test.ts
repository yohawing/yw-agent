import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectTestCommand, loadPolicy, resolveTask } from "../../src/runner/task.ts";

describe("loadPolicy", () => {
	it("loads per-role tools and default provider/model", () => {
		expect(loadPolicy("researcher")).toMatchObject({
			role: "researcher",
			tools: ["read", "grep", "find", "ls"],
			provider: "openrouter",
			model: "deepseek/deepseek-v4-flash-0731",
		});
		expect(loadPolicy("tester").tools).toContain("bash");
		expect(loadPolicy("fixer")).toMatchObject({
			tools: expect.arrayContaining(["edit"]),
			timeouts: { idle_ms: 120000, hard_ms: 7200000 },
		});
	});

	it("loads the reviewer's diff_only + denied_paths + deny_gitignored scope defaults", () => {
		expect(loadPolicy("reviewer")).toMatchObject({
			diffOnly: true,
			deniedPaths: [".git", ".ai", ".claude*", "target"],
			denyGitignored: true,
		});
	});
});

describe("resolveTask precedence", () => {
	it("falls back to the role policy's default model/provider", () => {
		const resolved = resolveTask({ task: "investigate" }, { role: "researcher" });
		expect(resolved.provider).toBe("openrouter");
		expect(resolved.model).toBe("deepseek/deepseek-v4-flash-0731");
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

	it("inherits the reviewer policy's diff_only, denied_paths, and deny_gitignored defaults", () => {
		const resolved = resolveTask({ task: "review this diff" }, { role: "reviewer" });
		expect(resolved.diffOnly).toBe(true);
		expect(resolved.deniedPaths).toEqual([".git", ".ai", ".claude*", "target"]);
		expect(resolved.denyGitignored).toBe(true);
	});

	it("unions task denied_paths onto the policy defaults and lets the task override diff_only", () => {
		const resolved = resolveTask(
			{ task: "x", diff_only: false, denied_paths: ["secrets", ".git"] },
			{ role: "reviewer" },
		);
		expect(resolved.diffOnly).toBe(false);
		// .git is deduped; the task-only "secrets" is appended.
		expect(resolved.deniedPaths).toEqual([".git", ".ai", ".claude*", "target", "secrets"]);
	});

	it("strips read-family tools when diff_only is true and allowed_paths is empty", () => {
		// reviewer policy has diff_only: true and tools: [read, grep, find, ls]
		const resolved = resolveTask({ task: "review this diff" }, { role: "reviewer" });
		expect(resolved.diffOnly).toBe(true);
		expect(resolved.allowedPaths).toEqual([]);
		// All read-family tools should be stripped
		expect(resolved.tools).toEqual([]);
	});

	it("keeps read-family tools when diff_only is true but allowed_paths are granted", () => {
		const resolved = resolveTask(
			{ task: "review with context", allowed_paths: ["src/auth.ts"] },
			{ role: "reviewer" },
		);
		expect(resolved.diffOnly).toBe(true);
		expect(resolved.tools).toEqual(["read", "grep", "find", "ls"]);
	});

	it("keeps read-family tools when diff_only is false", () => {
		const resolved = resolveTask({ task: "investigate", diff_only: false }, { role: "reviewer" });
		expect(resolved.diffOnly).toBe(false);
		expect(resolved.tools).toEqual(["read", "grep", "find", "ls"]);
	});

	it("requires a role from either source", () => {
		expect(() => resolveTask({ task: "x" }, {})).toThrow(/role is required/);
	});

	it("auto-detects testCommand from cwd when task file omits test_command", () => {
		// This repo root has a vitest config, so detection should find it.
		const resolved = resolveTask({ task: "run tests" }, { role: "tester" });
		expect(resolved.testCommand).toBeDefined();
	});

	it("prefers explicit test_command over auto-detection", () => {
		const resolved = resolveTask({ task: "run tests", test_command: "pnpm test:unit" }, { role: "tester" });
		expect(resolved.testCommand).toBe("pnpm test:unit");
	});
});

describe("detectTestCommand", () => {
	let tmp: string;

	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), "ywa-detect-test-"));
	});

	afterEach(() => {
		rmSync(tmp, { recursive: true, force: true });
	});

	it("returns undefined for an empty directory", () => {
		expect(detectTestCommand(tmp)).toBeUndefined();
	});

	it("detects vitest.config.ts", () => {
		writeFileSync(join(tmp, "vitest.config.ts"), "export default {}");
		expect(detectTestCommand(tmp)).toBe("npx vitest --run");
	});

	it("detects vitest.workspace.mjs", () => {
		writeFileSync(join(tmp, "vitest.workspace.mjs"), "export default []");
		expect(detectTestCommand(tmp)).toBe("npx vitest --run");
	});

	it("detects package.json with scripts.test", () => {
		writeFileSync(join(tmp, "package.json"), JSON.stringify({ scripts: { test: "jest" } }));
		expect(detectTestCommand(tmp)).toBe("npm test");
	});

	it("ignores package.json without scripts.test", () => {
		writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "foo" }));
		expect(detectTestCommand(tmp)).toBeUndefined();
	});

	it("detects Cargo.toml", () => {
		writeFileSync(join(tmp, "Cargo.toml"), "[package]\nname = 'foo'");
		expect(detectTestCommand(tmp)).toBe("cargo test");
	});

	it("detects pyproject.toml", () => {
		writeFileSync(join(tmp, "pyproject.toml"), "[tool.pytest]");
		expect(detectTestCommand(tmp)).toBe("pytest");
	});

	it("detects pytest.ini", () => {
		writeFileSync(join(tmp, "pytest.ini"), "[pytest]");
		expect(detectTestCommand(tmp)).toBe("pytest");
	});

	it("prefers vitest config over package.json scripts.test", () => {
		writeFileSync(join(tmp, "vitest.config.ts"), "export default {}");
		writeFileSync(join(tmp, "package.json"), JSON.stringify({ scripts: { test: "jest" } }));
		expect(detectTestCommand(tmp)).toBe("npx vitest --run");
	});
});
