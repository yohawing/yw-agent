/**
 * Profiling types: a single run row persisted to SQLite, and the aggregated stats shape
 * used by `agentlet stats`. The DB is a flat, append-only log of runs so a parent agent (or
 * a human) can compare backends/models/roles by latency, token usage, cost, and success rate.
 */

import type { WorkerResult } from "../types.ts";

/** One worker run, captured around {@link runWorker} with wall-clock timing and run metadata. */
export interface RunRecord {
	/** Stable id for the run (defaults to its start ISO timestamp). */
	runId: string;
	/** ISO timestamp of when the run started. */
	ts: string;
	backend: string;
	model: string | null;
	provider: string | null;
	task: string;
	cwd: string;
	/** Wall-clock duration of the run in milliseconds. */
	durationMs: number;
	/** Log directory for the run, when logging was enabled. */
	logDir: string | null;
	result: WorkerResult;
}

/** One aggregated row: a (backend, model, role) group with averages for profiling. */
export interface StatsRow {
	backend: string;
	model: string | null;
	role: string;
	runs: number;
	ok: number;
	avg_ms: number | null;
	avg_tokens: number | null;
	avg_cost: number | null;
	sum_tokens: number | null;
	sum_cost: number | null;
}

/** Handle over the run database. Writes are synchronous and durable. */
export interface RunDb {
	readonly path: string;
	record(record: RunRecord): void;
	stats(): StatsRow[];
	close(): void;
}
