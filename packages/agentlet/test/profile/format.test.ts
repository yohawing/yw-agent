import { describe, expect, it } from "vitest";
import { formatStatsTable } from "../../src/profile/format.ts";
import type { StatsRow } from "../../src/profile/types.ts";

function row(overrides: Partial<StatsRow> = {}): StatsRow {
	return {
		backend: "pi",
		model: "deepseek/deepseek-v4-flash",
		role: "researcher",
		runs: 3,
		ok: 3,
		avg_ms: 16600,
		avg_tokens: 13526,
		avg_cost: 0.0012,
		sum_tokens: 40578,
		sum_cost: 0.0036,
		...overrides,
	};
}

describe("formatStatsTable", () => {
	it("returns a friendly note when there are no rows", () => {
		expect(formatStatsTable([])).toBe("No runs recorded yet.");
	});

	it("renders a header, separator, and one line per row", () => {
		const out = formatStatsTable([row()]);
		const lines = out.split("\n");
		expect(lines[0]).toContain("backend");
		expect(lines[0]).toContain("avg_cost");
		expect(lines[1]).toMatch(/^-+/);
		expect(lines[2]).toContain("pi");
		expect(lines[2]).toContain("16.6s");
		expect(lines[2]).toContain("$0.0012");
		expect(lines[2]).toContain("3/3");
	});

	it("renders dashes for null token/cost values (subscription backend)", () => {
		const out = formatStatsTable([
			row({ backend: "codex", model: "gpt-5.3-codex-spark", avg_tokens: null, avg_cost: null, sum_cost: null }),
		]);
		const dataLine = out.split("\n")[2];
		expect(dataLine).toContain("codex");
		expect(dataLine).toContain("-");
	});

	it("formats sub-second durations in ms", () => {
		const out = formatStatsTable([row({ avg_ms: 850 })]);
		expect(out).toContain("850ms");
	});
});
