/**
 * Orchestrates a single worker run: snapshot git, spawn the backend, monitor the event
 * stream with idle/hard timeouts, then synthesize a structured WorkerResult. Always returns
 * a result; backend/spawn failures are folded into the contract rather than thrown.
 */

import { isAbsolute, relative, sep } from "node:path";
import type { Backend } from "../backends/types.ts";
import type { ResolvedTask, WorkerResult } from "../types.ts";
import { computeChangedFiles, snapshotGit } from "./diff.ts";
import { extractFinalJson } from "./extract-json.ts";
import { classifyFailure } from "./failure-classifier.ts";
import { nullLogger, type RunLogger } from "./logger.ts";
import { createObservations, observe } from "./observer.ts";
import { buildResult, deriveTests } from "./result-builder.ts";
import { type ModelResultHint, validateModelHint } from "./schema.ts";
import { rolePromptPath } from "./task.ts";
import { createTimeoutController, type TimeoutKind } from "./timeout.ts";

const KILL_GRACE_MS = 3000;
/** Extra wait after SIGKILL before the runner stops waiting on a wedged child and emits anyway. */
const ABORT_GRACE_MS = 500;

/**
 * The log directory as a forward-slash path relative to cwd (matching git porcelain output),
 * or null when logging is disabled or the directory lives outside cwd.
 */
function logDirRelativeTo(cwd: string, logDir: string): string | null {
	if (!logDir) return null;
	const rel = relative(cwd, logDir);
	if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
	return rel.split(sep).join("/");
}

export interface RunWorkerOptions {
	task: ResolvedTask;
	backend: Backend;
	logger?: RunLogger;
}

function buildTaskPrompt(task: ResolvedTask): string {
	const lines = [task.task];
	if (task.testCommand) {
		lines.push(`\nTest command to use: ${task.testCommand}`);
	}
	if (task.allowedPaths.length > 0) {
		lines.push(`\nOnly edit files within these paths: ${task.allowedPaths.join(", ")}`);
	}
	return lines.join("\n");
}

export async function runWorker(options: RunWorkerOptions): Promise<WorkerResult> {
	const { task, backend } = options;
	const logger: RunLogger = options.logger ?? nullLogger();

	const before = snapshotGit(task.cwd);
	const observations = createObservations();
	let timeoutKind: TimeoutKind | null = null;
	let spawnError: string | null = null;

	const proc = backend.spawn({
		cwd: task.cwd,
		task: buildTaskPrompt(task),
		rolePromptPath: rolePromptPath(task.role),
		tools: task.tools,
		model: task.model,
		provider: task.provider,
	});

	let graceTimer: NodeJS.Timeout | undefined;
	let abortTimer: NodeJS.Timeout | undefined;
	// Resolves when a timeout-triggered kill fails to end the event stream within the grace
	// window (e.g. an orphaned grandchild keeps stdout open on Windows .cmd shims). It lets the
	// runner stop waiting and still emit a `status: timeout` result instead of hanging forever.
	let releaseAbort: (() => void) | undefined;
	const aborted = new Promise<void>((resolve) => {
		releaseAbort = resolve;
	});

	const timeout = createTimeoutController(task.timeouts.idle_ms, task.timeouts.hard_ms, (kind) => {
		timeoutKind = kind;
		proc.kill("SIGTERM");
		graceTimer = setTimeout(() => proc.kill("SIGKILL"), KILL_GRACE_MS);
		graceTimer.unref?.();
		abortTimer = setTimeout(() => releaseAbort?.(), KILL_GRACE_MS + ABORT_GRACE_MS);
		abortTimer.unref?.();
	});

	const stderrPump = (async () => {
		try {
			for await (const line of proc.stderr) {
				logger.stderr(line);
			}
		} catch {
			// stderr stream errors are non-fatal
		}
	})();

	const consume = (async () => {
		try {
			for await (const event of proc.events) {
				timeout.reset();
				logger.event(event);
				observe(observations, event);
			}
		} catch (error) {
			spawnError = error instanceof Error ? error.message : String(error);
		} finally {
			timeout.clear();
		}
	})();

	// Proceed as soon as the stream drains on its own, or the abort fires after a timeout kill.
	await Promise.race([consume, aborted]);

	let exit = null as Awaited<ReturnType<typeof proc.wait>> | null;
	if (timeoutKind === null) {
		// Normal completion: the stream ended on its own, so neither wait() nor stderr can hang.
		try {
			exit = await proc.wait();
		} catch (error) {
			spawnError = spawnError ?? (error instanceof Error ? error.message : String(error));
		}
		await stderrPump;
	} else {
		// Timed out: never block on wait()/stderr; a wedged child may keep them open indefinitely.
		void proc.wait().catch(() => {});
	}
	if (graceTimer) clearTimeout(graceTimer);
	if (abortTimer) clearTimeout(abortTimer);

	if (spawnError && !observations.providerError) {
		observations.providerError = spawnError;
	}

	const after = snapshotGit(task.cwd);
	// Union git-detected changes with the worker's own edit/write tool calls. git status alone
	// misses content edits to files that were already untracked/dirty before the run (their
	// porcelain status is unchanged), so the observed edit paths are an essential second signal.
	const gitChanged = before && after ? computeChangedFiles(before, after) : [];
	const merged = new Set<string>([...gitChanged, ...observations.editedPaths]);
	// Drop the run's own log directory: it lives under cwd by default, so git would otherwise
	// report events.jsonl/result.json as worker changes.
	const logRel = logDirRelativeTo(task.cwd, logger.dir);
	const changedFiles = [...merged]
		.filter((path) => !logRel || (path !== logRel && !path.startsWith(`${logRel}/`)))
		.sort();

	const rawHint = extractFinalJson(observations.lastAssistantText);
	let hint: ModelResultHint | null = null;
	let modelHintPresent = false;
	if (rawHint !== null) {
		const validated = validateModelHint(rawHint);
		if (validated.ok && validated.value) {
			hint = validated.value;
			modelHintPresent = true;
		}
	}

	const tests = deriveTests(task.role, observations, hint, task.testCommand);

	const failureReason = classifyFailure({
		timeoutKind,
		observations,
		exit: timeoutKind ? null : exit,
		role: task.role,
		changedFiles,
		modelHintPresent,
		testsFailed: tests.ran === true && tests.passed === false,
	});

	const result = buildResult({
		role: task.role,
		failureReason,
		timeoutKind,
		observations,
		changedFiles,
		tests,
		hint,
	});

	logger.result(result);
	await logger.close();
	return result;
}
