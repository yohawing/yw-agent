/**
 * SQLite persistence for worker runs, built on Node's built-in `node:sqlite` so Agentlet
 * adds no runtime dependency (supply-chain policy). Each run is appended to a `runs` table,
 * turning a session of worker calls into a queryable profile of latency, tokens, and cost.
 *
 * `node:sqlite` is experimental and emits a process warning on first use; we silence only
 * that one warning so a profiling tool does not spam stderr on every run.
 */

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RunDb, RunRecord, StatsRow } from "./types.ts";

/** Resolve the run DB path: explicit override, then AGENTLET_DB, then `<cwd>/.agentlet/agentlet.db`. */
export function resolveDbPath(cwd: string, override?: string): string {
	if (override) return override;
	if (process.env.AGENTLET_DB) return process.env.AGENTLET_DB;
	return join(cwd, ".agentlet", "agentlet.db");
}

/**
 * Silence only the "SQLite is an experimental feature" warning. `node:sqlite` emits it when the
 * module is first evaluated, so this patch is installed at module init and the binding is loaded
 * lazily via dynamic import in {@link openRunDb} — after the patch is in place.
 */
function suppressSqliteExperimentalWarning(): void {
	const original = process.emitWarning;
	process.emitWarning = ((warning: string | Error, ...rest: unknown[]): void => {
		const message = typeof warning === "string" ? warning : (warning?.message ?? "");
		if (message.includes("SQLite is an experimental feature")) return;
		(original as (w: string | Error, ...r: unknown[]) => void)(warning, ...rest);
	}) as typeof process.emitWarning;
}

suppressSqliteExperimentalWarning();

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	run_id TEXT,
	ts TEXT NOT NULL,
	backend TEXT NOT NULL,
	model TEXT,
	provider TEXT,
	role TEXT NOT NULL,
	task TEXT,
	cwd TEXT,
	status TEXT NOT NULL,
	failure_reason TEXT,
	duration_ms INTEGER,
	input_tokens INTEGER,
	output_tokens INTEGER,
	cached_input_tokens INTEGER,
	reasoning_output_tokens INTEGER,
	total_tokens INTEGER,
	cost_usd REAL,
	changed_files INTEGER,
	commands_run INTEGER,
	tests_ran INTEGER,
	tests_passed INTEGER,
	summary TEXT,
	log_dir TEXT,
	result_json TEXT
);
`;

const INSERT = `
INSERT INTO runs (
	run_id, ts, backend, model, provider, role, task, cwd,
	status, failure_reason, duration_ms,
	input_tokens, output_tokens, cached_input_tokens, reasoning_output_tokens, total_tokens, cost_usd,
	changed_files, commands_run, tests_ran, tests_passed, summary, log_dir, result_json
) VALUES (
	?, ?, ?, ?, ?, ?, ?, ?,
	?, ?, ?,
	?, ?, ?, ?, ?, ?,
	?, ?, ?, ?, ?, ?, ?
);
`;

const STATS = `
SELECT
	backend,
	model,
	role,
	COUNT(*) AS runs,
	SUM(CASE WHEN status IN ('ok', 'no_change') THEN 1 ELSE 0 END) AS ok,
	AVG(duration_ms) AS avg_ms,
	AVG(total_tokens) AS avg_tokens,
	AVG(cost_usd) AS avg_cost,
	SUM(total_tokens) AS sum_tokens,
	SUM(cost_usd) AS sum_cost
FROM runs
GROUP BY backend, model, role
ORDER BY backend, model, role;
`;

/** Map a nullable boolean (e.g. tests.passed) to SQLite's 0/1/null. */
function boolToInt(value: boolean | null | undefined): number | null {
	if (value === null || value === undefined) return null;
	return value ? 1 : 0;
}

function num(value: number | null | undefined): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string | null {
	if (typeof value === "string") return value;
	if (value === null || value === undefined) return null;
	return String(value);
}

/**
 * Open (creating if needed) the run database at `path`, ensuring the schema exists.
 * Parent directories are created. The returned handle is synchronous and must be closed.
 */
export async function openRunDb(path: string): Promise<RunDb> {
	mkdirSync(dirname(path), { recursive: true });
	// Loaded lazily so the experimental-warning suppression above is in place before the binding
	// is evaluated (the warning fires at module evaluation time, not at construction).
	const { DatabaseSync } = await import("node:sqlite");
	const db = new DatabaseSync(path);
	db.exec(SCHEMA);
	const insert = db.prepare(INSERT);
	const statsQuery = db.prepare(STATS);

	return {
		path,
		record(record: RunRecord): void {
			const { result } = record;
			const usage = result.usage;
			insert.run(
				record.runId,
				record.ts,
				record.backend,
				record.model,
				record.provider,
				result.role,
				record.task,
				record.cwd,
				result.status,
				result.failure_reason,
				num(record.durationMs),
				num(usage?.input_tokens),
				num(usage?.output_tokens),
				num(usage?.cached_input_tokens),
				num(usage?.reasoning_output_tokens),
				num(usage?.total_tokens),
				num(usage?.cost_usd),
				result.changed_files.length,
				result.commands_run.length,
				boolToInt(result.tests.ran),
				boolToInt(result.tests.passed),
				result.summary,
				record.logDir,
				JSON.stringify(result),
			);
		},
		stats(): StatsRow[] {
			const rows = statsQuery.all() as Record<string, unknown>[];
			return rows.map((row) => ({
				backend: str(row.backend) ?? "",
				model: str(row.model),
				role: str(row.role) ?? "",
				runs: num(row.runs as number) ?? 0,
				ok: num(row.ok as number) ?? 0,
				avg_ms: num(row.avg_ms as number),
				avg_tokens: num(row.avg_tokens as number),
				avg_cost: num(row.avg_cost as number),
				sum_tokens: num(row.sum_tokens as number),
				sum_cost: num(row.sum_cost as number),
			}));
		},
		close(): void {
			db.close();
		},
	};
}
