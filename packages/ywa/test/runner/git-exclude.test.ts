import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureYwaExcluded } from "../../src/runner/git-exclude.ts";

describe("ensureYwaExcluded", () => {
	it("adds .ai/ to .git/info/exclude exactly once (idempotent)", () => {
		const cwd = mkdtempSync(join(tmpdir(), "ywa-ex-"));
		execFileSync("git", ["-C", cwd, "init", "-q"], { stdio: "ignore" });

		ensureYwaExcluded(cwd);
		ensureYwaExcluded(cwd);

		const content = readFileSync(join(cwd, ".git", "info", "exclude"), "utf8");
		const count = content.split(/\r?\n/).filter((line) => line.trim() === ".ai/").length;
		expect(count).toBe(1);
	});

	it("is a no-op (no throw) outside a git repo", () => {
		const cwd = mkdtempSync(join(tmpdir(), "ywa-nogit-"));
		expect(() => ensureYwaExcluded(cwd)).not.toThrow();
	});
});
