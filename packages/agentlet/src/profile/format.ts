/**
 * Renders aggregated {@link StatsRow}s as a compact monospace table for `agentlet stats`.
 * Pure string formatting so it is trivially testable.
 */

import type { StatsRow } from "./types.ts";

interface Column {
	header: string;
	value(row: StatsRow): string;
	align: "left" | "right";
}

function fmtMs(ms: number | null): string {
	if (ms === null) return "-";
	return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

function fmtInt(value: number | null): string {
	return value === null ? "-" : Math.round(value).toLocaleString("en-US");
}

function fmtCost(value: number | null): string {
	return value === null ? "-" : `$${value.toFixed(4)}`;
}

const COLUMNS: Column[] = [
	{ header: "backend", align: "left", value: (r) => r.backend },
	{ header: "model", align: "left", value: (r) => r.model ?? "-" },
	{ header: "role", align: "left", value: (r) => r.role },
	{ header: "runs", align: "right", value: (r) => String(r.runs) },
	{ header: "ok", align: "right", value: (r) => `${r.ok}/${r.runs}` },
	{ header: "avg_ms", align: "right", value: (r) => fmtMs(r.avg_ms) },
	{ header: "avg_tok", align: "right", value: (r) => fmtInt(r.avg_tokens) },
	{ header: "avg_cost", align: "right", value: (r) => fmtCost(r.avg_cost) },
	{ header: "sum_cost", align: "right", value: (r) => fmtCost(r.sum_cost) },
];

function pad(text: string, width: number, align: "left" | "right"): string {
	const gap = width - text.length;
	if (gap <= 0) return text;
	return align === "right" ? " ".repeat(gap) + text : text + " ".repeat(gap);
}

/** Format the stats rows as an aligned table, or a friendly note when empty. */
export function formatStatsTable(rows: StatsRow[]): string {
	if (rows.length === 0) return "No runs recorded yet.";

	const cells = rows.map((row) => COLUMNS.map((col) => col.value(row)));
	const widths = COLUMNS.map((col, i) => Math.max(col.header.length, ...cells.map((row) => row[i].length)));

	const headerLine = COLUMNS.map((col, i) => pad(col.header, widths[i], col.align)).join("  ");
	const sepLine = widths.map((w) => "-".repeat(w)).join("  ");
	const bodyLines = cells.map((row) => row.map((cell, i) => pad(cell, widths[i], COLUMNS[i].align)).join("  "));

	return [headerLine, sepLine, ...bodyLines].join("\n");
}
