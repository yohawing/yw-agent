/**
 * Synthesizes the final {@link WorkerResult}. Observable fields (status, changed_files,
 * commands_run, failure_reason) come from the runner; summary/next_action and role-specific
 * extras come from the model hint when present.
 */

import type { FailureReason, RoleName, WorkerResult, WorkerStatus, WorkerTests } from "../types.ts";
import type { Observations } from "./observer.ts";
import type { ModelResultHint } from "./schema.ts";
import type { ScopeViolation } from "./scope.ts";
import type { TimeoutKind } from "./timeout.ts";

const TEST_CMD_RE =
	/\b(vitest|jest|playwright|pytest|cargo test|go test|npm (run )?test|pnpm (run )?test|tsc|eslint|biome|prettier)\b/i;

/** True for roles that are expected to run tests. */
function isTestingRole(role: RoleName): boolean {
	return role === "tester" || role === "fixer";
}

/**
 * Derive the tests block from observed commands, tool errors, and the model hint.
 * The model's explicit tests.passed wins; otherwise it is inferred from observed errors.
 */
export function deriveTests(
	role: RoleName,
	observations: Observations,
	hint: ModelResultHint | null,
	testCommand: string | undefined,
): WorkerTests {
	if (!isTestingRole(role)) {
		return { ran: false, passed: null, details: hint?.tests?.details ?? "" };
	}

	const ranCommand = observations.commandsRun.some(
		(cmd) => TEST_CMD_RE.test(cmd) || (testCommand !== undefined && cmd.includes(testCommand)),
	);
	const ran = hint?.tests?.ran ?? ranCommand;

	// passed is only meaningful when tests actually ran; otherwise it stays null even if the
	// model hints a value (a not-run result cannot be a pass or a fail).
	let passed: boolean | null;
	if (!ran) {
		passed = null;
	} else if (hint?.tests?.passed !== undefined) {
		passed = hint.tests.passed;
	} else {
		passed = !observations.toolErrors.some((e) => e.toolName === "bash");
	}

	const details = hint?.tests?.details ?? observations.toolErrors[0]?.message ?? "";
	return { ran, passed, details };
}

/** Map a failure reason to the high-level status a parent agent branches on. */
export function statusForFailure(reason: FailureReason | null): WorkerStatus {
	switch (reason) {
		case null:
			return "ok";
		case "no_file_changed":
			return "no_change";
		case "permission_blocked":
		case "scope_violation":
			return "blocked";
		case "idle_timeout":
		case "hard_timeout":
		case "tool_timeout":
			return "timeout";
		default:
			return "failed";
	}
}

function fallbackSummary(
	reason: FailureReason | null,
	timeoutKind: TimeoutKind | null,
	observations: Observations,
): string {
	if (timeoutKind === "hard") return "Worker exceeded its hard time limit and was terminated.";
	if (timeoutKind === "idle") return "Worker went idle past the limit and was terminated.";
	switch (reason) {
		case null:
			return "Completed.";
		case "no_file_changed":
			return "Completed without changing any files.";
		case "scope_violation":
			return "Worker read files outside its allowed scope.";
		case "missing_final_result":
			return "Worker ended without producing a final result.";
		case "provider_error":
			return observations.eventCount === 0
				? "Backend failed to start (command not found or spawn error)."
				: "Backend provider returned an error.";
		case "context_overflow":
			return "Run exceeded the model context window.";
		case "test_failed":
			return "Tests failed.";
		default:
			return `Run failed: ${reason}.`;
	}
}

function fallbackNextAction(reason: FailureReason | null): string | null {
	if (reason === "idle_timeout") {
		return "Continue with a narrower follow-up task using extra.partial_progress; treat this as a silent-worker watchdog, not a terminal failure.";
	}
	return null;
}

function truncate(text: string, max: number): string {
	const trimmed = text.trim();
	return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)}…`;
}

/**
 * Snapshot of what the worker was doing when it timed out.  Surfaced as
 * `extra.partial_progress` so the parent can see intermediate results instead
 * of just "timed out."
 */
export interface PartialProgress {
	/** Read-family tool calls observed (tool + path). */
	reads: Array<{ tool: string; path: string | null }>;
	/** Files the worker edited/wrote before timeout. */
	edited_paths: string[];
	/** Tool errors encountered during the run. */
	errors: Array<{ tool: string; message: string }>;
	/** Last text the LLM produced (truncated). */
	last_assistant_text: string;
}

function buildPartialProgress(observations: Observations): PartialProgress {
	return {
		reads: observations.readOps.map((op) => ({ tool: op.tool, path: op.path })),
		edited_paths: [...observations.editedPaths],
		errors: observations.toolErrors.map((e) => ({ tool: e.toolName, message: truncate(e.message, 500) })),
		last_assistant_text: truncate(observations.lastAssistantText, 2000),
	};
}

export interface BuildResultInput {
	role: RoleName;
	failureReason: FailureReason | null;
	timeoutKind: TimeoutKind | null;
	observations: Observations;
	changedFiles: string[];
	tests: WorkerTests;
	hint: ModelResultHint | null;
	/** Scope breaches observed in the run, surfaced under `extra.scope_violations` for diagnosis. */
	scopeViolations: ScopeViolation[];
}

export function buildResult(input: BuildResultInput): WorkerResult {
	const { role, failureReason, timeoutKind, observations, changedFiles, tests, hint, scopeViolations } = input;

	const summary =
		hint?.summary ??
		(observations.lastAssistantText.trim().length > 0
			? truncate(observations.lastAssistantText, 1000)
			: fallbackSummary(failureReason, timeoutKind, observations));

	const result: WorkerResult = {
		status: statusForFailure(failureReason),
		role,
		summary,
		changed_files: changedFiles,
		commands_run: observations.commandsRun,
		tests,
		failure_reason: failureReason,
		next_action: hint?.next_action ?? fallbackNextAction(failureReason),
	};

	if (observations.usage.total_tokens > 0) {
		result.usage = observations.usage;
	}

	if (hint?.extra && Object.keys(hint.extra).length > 0) {
		result.extra = hint.extra;
	}

	// Surface scope breaches alongside any model-provided extras so the parent can see exactly which
	// paths the worker touched out of bounds, not just the scope_violation reason code.
	if (scopeViolations.length > 0) {
		result.extra = { ...result.extra, scope_violations: scopeViolations };
	}

	// On timeout, attach a structured snapshot of everything the worker did before it was killed.
	// The parent gets reads, edits, errors, and the last LLM text — enough to decide what to retry
	// or how to decompose the task, rather than just seeing "timed out."
	if (timeoutKind !== null) {
		result.extra = { ...result.extra, partial_progress: buildPartialProgress(observations) };
	}

	return result;
}
