/**
 * Classifies a run into a {@link FailureReason} from observed facts, never trusting the
 * model to self-report. Returns null when the run is a clean success.
 */

import type { BackendExit } from "../backends/types.ts";
import type { FailureReason, RoleName } from "../types.ts";
import type { Observations } from "./observer.ts";
import type { ScopeViolation } from "./scope.ts";
import type { TimeoutKind } from "./timeout.ts";

export interface ClassifierInput {
	/** Set when the runner killed the backend on idle/hard timeout. */
	timeoutKind: TimeoutKind | null;
	observations: Observations;
	/** Process exit info, or null if the runner killed it. */
	exit: BackendExit | null;
	role: RoleName;
	changedFiles: string[];
	/** Reads that breached the role's scope (denied paths, or fs reads under diff_only). */
	scopeViolations: ScopeViolation[];
	/** Whether the model emitted a parseable JSON object as its final result. */
	modelHintPresent: boolean;
	/** Whether a test command appears to have failed (from tool errors or the model hint). */
	testsFailed: boolean;
}

const OVERFLOW_RE = /context|token limit|too (long|large)|overflow|maximum context/i;
const TIMEOUT_RE = /timed out|timeout/i;
const PERMISSION_RE = /not allowed|permission|blocked|denied|disabled tool|unknown tool/i;

/**
 * Returns the failure reason for a run, or null for success.
 *
 * A `scope_violation` is reported first, ahead of timeout/provider errors: an out-of-bounds worker is
 * the more actionable root cause, and a worker that spends its budget spelunking commonly *also* trips
 * the idle timeout — reporting that as `idle_timeout` would mask the real problem when dogfooding.
 *
 * Idle and hard timeouts are classified separately (`idle_timeout` vs `hard_timeout`) so the parent
 * can distinguish "worker went silent" from "worker ran out of time while actively working" and
 * choose the right remediation (tighter scope vs. bigger budget / task decomposition).
 */
export function classifyFailure(input: ClassifierInput): FailureReason | null {
	const { observations, timeoutKind, exit, role, changedFiles, scopeViolations, modelHintPresent, testsFailed } =
		input;

	if (scopeViolations.length > 0) {
		return "scope_violation";
	}

	if (timeoutKind === "hard") {
		return "hard_timeout";
	}
	if (timeoutKind === "idle") {
		return "idle_timeout";
	}

	if (observations.contextOverflow) {
		return "context_overflow";
	}

	if (observations.providerError) {
		return OVERFLOW_RE.test(observations.providerError) ? "context_overflow" : "provider_error";
	}

	for (const toolError of observations.toolErrors) {
		if (PERMISSION_RE.test(toolError.message)) return "permission_blocked";
		if (TIMEOUT_RE.test(toolError.message)) return "tool_timeout";
	}

	if (testsFailed) {
		return "test_failed";
	}

	// The backend exited non-zero / crashed without a clean agent_end.
	if (!observations.finished && exit !== null && exit.exitCode !== 0) {
		// Zero events means the backend never started producing output at all (e.g. "pi" not on
		// PATH → shell exits 1 immediately). That's a spawn/provider failure, not a missing result.
		if (observations.eventCount === 0) return "provider_error";
		return "missing_final_result";
	}

	if (role === "fixer" && changedFiles.length === 0) {
		return "no_file_changed";
	}

	// A finished run that produced neither a structured result nor any final text.
	if (!modelHintPresent && observations.lastAssistantText.trim().length === 0) {
		return "missing_final_result";
	}

	return null;
}
