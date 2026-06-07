/**
 * Classifies a run into a {@link FailureReason} from observed facts, never trusting the
 * model to self-report. Returns null when the run is a clean success.
 */

import type { BackendExit } from "../backends/types.ts";
import type { FailureReason, RoleName } from "../types.ts";
import type { Observations } from "./observer.ts";
import type { TimeoutKind } from "./timeout.ts";

export interface ClassifierInput {
	/** Set when the runner killed the backend on idle/hard timeout. */
	timeoutKind: TimeoutKind | null;
	observations: Observations;
	/** Process exit info, or null if the runner killed it. */
	exit: BackendExit | null;
	role: RoleName;
	changedFiles: string[];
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
 * Both runner-level timeouts map to `idle_timeout` (the taxonomy has no generic run-cap
 * reason); the idle-vs-hard distinction is carried in the result summary instead.
 */
export function classifyFailure(input: ClassifierInput): FailureReason | null {
	const { observations, timeoutKind, exit, role, changedFiles, modelHintPresent, testsFailed } = input;

	if (timeoutKind !== null) {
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
