import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ReadOp } from "../../src/runner/observer.ts";
import { detectScopeViolations, gitIgnoredPaths, type ScopeRules } from "../../src/runner/scope.ts";

const CWD = process.platform === "win32" ? "C:\\repo" : "/repo";

function rules(overrides: Partial<ScopeRules> = {}): ScopeRules {
	return { diffOnly: false, allowedPaths: [], deniedPaths: [], ignoredPaths: new Set(), ...overrides };
}

describe("detectScopeViolations", () => {
	it("returns nothing when no rules apply", () => {
		const reads: ReadOp[] = [{ tool: "read", path: "src/a.ts" }];
		expect(detectScopeViolations(reads, rules(), CWD)).toEqual([]);
	});

	it("flags reads of denied paths regardless of diff_only", () => {
		const reads: ReadOp[] = [
			{ tool: "grep", path: ".git/config" },
			{ tool: "read", path: "target/debug/x" },
			{ tool: "read", path: ".claude.json" },
			{ tool: "read", path: "src/a.ts" },
		];
		const result = detectScopeViolations(reads, rules({ deniedPaths: [".git", "target", ".claude*"] }), CWD);
		expect(result).toEqual([
			{ tool: "grep", path: ".git/config", reason: "denied_path" },
			{ tool: "read", path: "target/debug/x", reason: "denied_path" },
			{ tool: "read", path: ".claude.json", reason: "denied_path" },
		]);
	});

	it("matches a denied glob in a nested segment too", () => {
		const reads: ReadOp[] = [{ tool: "read", path: "sub/.git/HEAD" }];
		expect(detectScopeViolations(reads, rules({ deniedPaths: [".git"] }), CWD)).toEqual([
			{ tool: "read", path: "sub/.git/HEAD", reason: "denied_path" },
		]);
	});

	it("under diff_only, flags any read outside the allowed paths", () => {
		const reads: ReadOp[] = [
			{ tool: "read", path: "src/auth/session.ts" },
			{ tool: "read", path: "src/other.ts" },
		];
		const result = detectScopeViolations(reads, rules({ diffOnly: true, allowedPaths: ["src/auth"] }), CWD);
		expect(result).toEqual([{ tool: "read", path: "src/other.ts", reason: "outside_diff" }]);
	});

	it("under diff_only with no allowance, flags even a pathless whole-repo grep", () => {
		const reads: ReadOp[] = [{ tool: "grep", path: null }];
		expect(detectScopeViolations(reads, rules({ diffOnly: true }), CWD)).toEqual([
			{ tool: "grep", path: "(cwd)", reason: "outside_diff" },
		]);
	});

	it("does not flag pathless reads when not under diff_only", () => {
		const reads: ReadOp[] = [{ tool: "ls", path: null }];
		expect(detectScopeViolations(reads, rules(), CWD)).toEqual([]);
	});

	it("normalizes absolute paths back under cwd before matching allowances", () => {
		const abs = process.platform === "win32" ? "C:\\repo\\src\\auth\\a.ts" : "/repo/src/auth/a.ts";
		const reads: ReadOp[] = [{ tool: "read", path: abs }];
		expect(detectScopeViolations(reads, rules({ diffOnly: true, allowedPaths: ["src/auth"] }), CWD)).toEqual([]);
	});

	it("reports denied_path ahead of outside_diff for the same read", () => {
		const reads: ReadOp[] = [{ tool: "read", path: "target/x" }];
		const result = detectScopeViolations(
			reads,
			rules({ diffOnly: true, allowedPaths: [], deniedPaths: ["target"] }),
			CWD,
		);
		expect(result).toEqual([{ tool: "read", path: "target/x", reason: "denied_path" }]);
	});

	it("flags reads of git-ignored paths via the precomputed ignored set", () => {
		const reads: ReadOp[] = [
			{ tool: "read", path: "dist/bundle.js" },
			{ tool: "read", path: "src/a.ts" },
		];
		const result = detectScopeViolations(reads, rules({ ignoredPaths: new Set(["dist/bundle.js"]) }), CWD);
		expect(result).toEqual([{ tool: "read", path: "dist/bundle.js", reason: "ignored_path" }]);
	});
});

describe("gitIgnoredPaths", () => {
	function tempRepo(gitignore: string): string {
		const cwd = mkdtempSync(join(tmpdir(), "ywa-ignore-"));
		execFileSync("git", ["-C", cwd, "init", "-q"], { stdio: "ignore" });
		writeFileSync(join(cwd, ".gitignore"), gitignore);
		return cwd;
	}

	it("returns the subset of paths the repo ignores", () => {
		const cwd = tempRepo("node_modules/\ndist/\n");
		const ignored = gitIgnoredPaths(cwd, ["node_modules/x.js", "dist/a.js", "src/a.ts"]);
		expect([...ignored].sort()).toEqual(["dist/a.js", "node_modules/x.js"]);
	});

	it("returns an empty set outside a git repo", () => {
		const cwd = mkdtempSync(join(tmpdir(), "ywa-nogit-"));
		expect(gitIgnoredPaths(cwd, ["dist/a.js"]).size).toBe(0);
	});

	it("returns an empty set when nothing is ignored", () => {
		const cwd = tempRepo("dist/\n");
		expect(gitIgnoredPaths(cwd, ["src/a.ts"]).size).toBe(0);
	});
});
