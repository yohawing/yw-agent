/**
 * Backend abstraction. A backend launches an underlying agent (pi today; codex/claude
 * later) as a subprocess and exposes its event stream, so the runner can stay identical
 * across backends and always return the same {@link import("../types.ts").WorkerResult}.
 */

/**
 * One parsed line from the backend's JSON event stream. The runner only narrows on
 * `type` and a few known fields, so the rest stays untyped on purpose (the stream is a
 * superset like pi's AgentSessionEvent and may carry fields we ignore).
 */
export type RawEvent = { type: string } & Record<string, unknown>;

export interface BackendSpawnOptions {
	/** Working directory for the worker process. */
	cwd: string;
	/** The task instruction sent as the prompt. */
	task: string;
	/** Absolute path to the role system-prompt file (appended to the backend's system prompt). */
	rolePromptPath: string;
	/** Tool allowlist derived from the role policy. */
	tools: string[];
	model?: string;
	provider?: string;
}

export interface BackendExit {
	exitCode: number | null;
	signal: NodeJS.Signals | null;
}

export interface BackendProcess {
	/** Parsed JSON event lines from stdout. Completes when the process exits. */
	events: AsyncIterable<RawEvent>;
	/** Raw stderr text chunks (for logging and provider-error detection). */
	stderr: AsyncIterable<string>;
	/** Send a termination signal to the process tree. */
	kill(signal?: NodeJS.Signals): void;
	/** Resolves once the process has exited. */
	wait(): Promise<BackendExit>;
}

export interface Backend {
	name: string;
	spawn(options: BackendSpawnOptions): BackendProcess;
	/**
	 * The model the backend will actually use for a requested model. Backends may override the
	 * request (e.g. codex ignores OpenRouter-style ids), so this is what gets recorded for
	 * profiling. Defaults to the requested model when omitted.
	 */
	effectiveModel?(requested: string | undefined): string | null;
}
