import { describe, expect, it } from "vitest";
import { computeChangedFiles, type GitSnapshot } from "../../src/runner/diff.ts";

function snap(entries: Array<[string, string]>): GitSnapshot {
	return new Map(entries);
}

describe("computeChangedFiles", () => {
	it("detects newly modified files", () => {
		const before = snap([]);
		const after = snap([["src/a.ts", " M"]]);
		expect(computeChangedFiles(before, after)).toEqual(["src/a.ts"]);
	});

	it("detects status changes on already-dirty files", () => {
		const before = snap([["src/a.ts", " M"]]);
		const after = snap([["src/a.ts", "M "]]);
		expect(computeChangedFiles(before, after)).toEqual(["src/a.ts"]);
	});

	it("ignores files that did not change", () => {
		const before = snap([["src/a.ts", " M"]]);
		const after = snap([["src/a.ts", " M"]]);
		expect(computeChangedFiles(before, after)).toEqual([]);
	});

	it("returns sorted results", () => {
		const before = snap([]);
		const after = snap([
			["src/z.ts", "??"],
			["src/a.ts", "??"],
		]);
		expect(computeChangedFiles(before, after)).toEqual(["src/a.ts", "src/z.ts"]);
	});
});
