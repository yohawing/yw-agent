import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureAgentletExcluded } from "../../src/runner/git-exclude.ts";

describe("ensureAgentletExcluded", () => {
	it("adds .agentlet/ to .git/info/exclude exactly once (idempotent)", () => {
		const cwd = mkdtempSync(join(tmpdir(), "agentlet-ex-"));
		execFileSync("git", ["-C", cwd, "init", "-q"], { stdio: "ignore" });

		ensureAgentletExcluded(cwd);
		ensureAgentletExcluded(cwd);

		const content = readFileSync(join(cwd, ".git", "info", "exclude"), "utf8");
		const count = content.split(/\r?\n/).filter((line) => line.trim() === ".agentlet/").length;
		expect(count).toBe(1);
	});

	it("is a no-op (no throw) outside a git repo", () => {
		const cwd = mkdtempSync(join(tmpdir(), "agentlet-nogit-"));
		expect(() => ensureAgentletExcluded(cwd)).not.toThrow();
	});
});
