import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openRunDb, resolveDbPath } from "../../src/profile/db.ts";
import type { RunRecord } from "../../src/profile/types.ts";
import type { WorkerResult } from "../../src/types.ts";

function result(overrides: Partial<WorkerResult> = {}): WorkerResult {
	return {
		status: "ok",
		role: "researcher",
		summary: "did the thing",
		changed_files: [],
		commands_run: [],
		tests: { ran: false, passed: null, details: "" },
		failure_reason: null,
		next_action: null,
		...overrides,
	};
}

function record(overrides: Partial<RunRecord> = {}): RunRecord {
	return {
		runId: "2026-06-08T00:00:00.000Z",
		ts: "2026-06-08T00:00:00.000Z",
		backend: "pi",
		model: "deepseek/deepseek-v4-flash",
		provider: "openrouter",
		task: "list files",
		cwd: "/repo",
		durationMs: 1234,
		logDir: null,
		result: result(),
		...overrides,
	};
}

function tmpDbPath(): string {
	return join(mkdtempSync(join(tmpdir(), "agentlet-db-")), "runs.db");
}

describe("resolveDbPath", () => {
	it("prefers an explicit override", () => {
		expect(resolveDbPath("/repo", "/tmp/x.db")).toBe("/tmp/x.db");
	});

	it("falls back to AGENTLET_DB then the default under cwd", () => {
		const prev = process.env.AGENTLET_DB;
		try {
			process.env.AGENTLET_DB = "/env/x.db";
			expect(resolveDbPath("/repo")).toBe("/env/x.db");
			delete process.env.AGENTLET_DB;
			expect(resolveDbPath("/repo").replace(/\\/g, "/")).toBe("/repo/.agentlet/agentlet.db");
		} finally {
			if (prev === undefined) delete process.env.AGENTLET_DB;
			else process.env.AGENTLET_DB = prev;
		}
	});
});

describe("openRunDb", () => {
	it("creates the schema and persists a run with usage", async () => {
		const db = await openRunDb(tmpDbPath());
		db.record(
			record({
				result: result({
					status: "ok",
					changed_files: ["a.ts"],
					commands_run: ["vitest run"],
					usage: {
						input_tokens: 1000,
						output_tokens: 200,
						cached_input_tokens: 300,
						reasoning_output_tokens: 0,
						total_tokens: 1200,
						cost_usd: 0.0012,
					},
				}),
			}),
		);
		const rows = db.stats();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			backend: "pi",
			model: "deepseek/deepseek-v4-flash",
			role: "researcher",
			runs: 1,
			ok: 1,
			avg_ms: 1234,
			avg_tokens: 1200,
			avg_cost: 0.0012,
		});
		db.close();
	});

	it("persists a run without usage (codex-style) and reports null token/cost averages", async () => {
		const db = await openRunDb(tmpDbPath());
		db.record(record({ backend: "codex", model: "gpt-5.3-codex-spark", result: result({ status: "ok" }) }));
		const rows = db.stats();
		expect(rows[0].avg_tokens).toBeNull();
		expect(rows[0].avg_cost).toBeNull();
		expect(rows[0].ok).toBe(1);
		db.close();
	});

	it("groups by (backend, model, role) and counts ok vs failed", async () => {
		const path = tmpDbPath();
		const db = await openRunDb(path);
		db.record(record({ result: result({ status: "ok" }) }));
		db.record(record({ result: result({ status: "failed", failure_reason: "provider_error" }) }));
		db.record(record({ backend: "codex", model: "gpt-5.3-codex-spark", result: result({ status: "ok" }) }));
		db.close();

		// Reopen to confirm durability across handles.
		const reopened = await openRunDb(path);
		const rows = reopened.stats();
		expect(rows).toHaveLength(2);
		const pi = rows.find((r) => r.backend === "pi");
		expect(pi).toMatchObject({ runs: 2, ok: 1 });
		const codex = rows.find((r) => r.backend === "codex");
		expect(codex).toMatchObject({ runs: 1, ok: 1 });
		reopened.close();
	});

	it("counts no_change as ok for success rate", async () => {
		const db = await openRunDb(tmpDbPath());
		db.record(record({ result: result({ status: "no_change", failure_reason: "no_file_changed" }) }));
		expect(db.stats()[0].ok).toBe(1);
		db.close();
	});
});
