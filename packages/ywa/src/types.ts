/**
 * Core Ywa types: the structured worker contract returned to a parent agent.
 *
 * See CONCEPT.md. The runner always returns a {@link WorkerResult}, regardless of
 * whether the backend LLM cooperated. Observable fields (changed_files, commands_run,
 * status, failure_reason) are synthesized by the runner; summary/next_action are taken
 * from the model's final JSON as hints.
 */

export type RoleName = "researcher" | "tester" | "reviewer" | "fixer";

export const ROLE_NAMES: readonly RoleName[] = ["researcher", "tester", "reviewer", "fixer"];

export function isRoleName(value: string): value is RoleName {
	return (ROLE_NAMES as readonly string[]).includes(value);
}

/** High-level outcome a parent agent can branch on. */
export type WorkerStatus = "ok" | "failed" | "timeout" | "blocked" | "no_change";

/**
 * Failure taxonomy from CONCEPT.md. `null` means no failure (status ok/no_change).
 */
export type FailureReason =
	| "missing_final_result"
	| "schema_validation_error"
	| "idle_timeout"
	| "hard_timeout"
	| "tool_timeout"
	| "no_file_changed"
	| "test_failed"
	| "permission_blocked"
	| "scope_violation"
	| "provider_error"
	| "context_overflow";

export interface WorkerTests {
	ran: boolean;
	passed: boolean | null;
	details: string;
}

/** Normalized token accounting for a run, summed across the backend's LLM calls. */
export interface WorkerUsage {
	input_tokens: number;
	output_tokens: number;
	cached_input_tokens: number;
	reasoning_output_tokens: number;
	total_tokens: number;
	/** USD cost when the backend reports it (pi/metered); null for subscription backends (codex). */
	cost_usd: number | null;
}

/** The machine-readable result the runner returns for every worker run. */
export interface WorkerResult {
	status: WorkerStatus;
	role: RoleName;
	summary: string;
	changed_files: string[];
	commands_run: string[];
	tests: WorkerTests;
	failure_reason: FailureReason | null;
	next_action: string | null;
	/** Token usage for the run, when the backend reported any. */
	usage?: WorkerUsage;
	/** Role-specific extensions taken from the model's final JSON hint (e.g. evidence, issues, risk). */
	extra?: Record<string, unknown>;
}

export interface TaskTimeouts {
	idle_ms: number;
	hard_ms: number;
}

/** Shape of a `.ai/ywa/tasks/*.json` file (all fields except `task` optional). */
export interface TaskFile {
	role?: RoleName;
	task: string;
	cwd?: string;
	model?: string;
	provider?: string;
	test_command?: string;
	allowed_paths?: string[];
	/**
	 * When true, the worker must judge from the diff/files in the task body alone; reading,
	 * grepping, or finding files on disk outside `allowed_paths` is a scope violation. Overrides
	 * the role policy default.
	 */
	diff_only?: boolean;
	/** Path globs the worker must never read. Unioned with the role policy's defaults. */
	denied_paths?: string[];
	/** When true, reads of paths git ignores (.gitignore et al.) are scope violations. Overrides the policy. */
	deny_gitignored?: boolean;
	timeouts?: Partial<TaskTimeouts>;
}

/** Normalized task after merging a {@link TaskFile} with the role policy and CLI overrides. */
export interface ResolvedTask {
	role: RoleName;
	task: string;
	cwd: string;
	model?: string;
	provider?: string;
	testCommand?: string;
	allowedPaths: string[];
	/** Enforce diff-only review: reads outside `allowedPaths` are scope violations. */
	diffOnly: boolean;
	/** Path globs the worker must never read (always enforced, regardless of `diffOnly`). */
	deniedPaths: string[];
	/** When true, reads of git-ignored paths are scope violations (mechanical complement to deniedPaths). */
	denyGitignored: boolean;
	tools: string[];
	timeouts: TaskTimeouts;
}

/** A role policy loaded from `src/policies/<role>.json`. */
export interface RolePolicy {
	role: RoleName;
	tools: string[];
	timeouts: TaskTimeouts;
	/** Default backend provider for this role, used when task/CLI do not specify one. */
	provider?: string;
	/** Default backend model for this role, used when task/CLI do not specify one. */
	model?: string;
	/** Default diff-only enforcement for this role (task file may override). */
	diffOnly?: boolean;
	/** Path globs this role must never read (task file denied_paths are unioned on top). */
	deniedPaths?: string[];
	/** Default git-ignore denial for this role (task file may override). */
	denyGitignored?: boolean;
}
