/** Public library API for embedding Ywa's runner. */

export { adaptCodexLine, buildCodexArgs, codexBackend, codexModel, codexSandboxArgs } from "./backends/codex.ts";
export { buildPiArgs, piBackend } from "./backends/pi.ts";
export { BACKEND_NAMES, BACKENDS, getBackend } from "./backends/registry.ts";
export type { Backend, BackendProcess, BackendSpawnOptions, RawEvent } from "./backends/types.ts";
export { autoConfigurePi, bootstrap, findMonorepoRoot, loadEnvFile } from "./bootstrap.ts";
export { createLogger, nullLogger, type RunLogger } from "./runner/logger.ts";
export type { ReadOp } from "./runner/observer.ts";
export {
	createProgressReporter,
	describeEvent,
	type ProgressOptions,
	type ProgressReporter,
	type ProgressStep,
} from "./runner/progress.ts";
export type { PartialProgress } from "./runner/result-builder.ts";
export { type RunWorkerOptions, runWorker } from "./runner/run.ts";
export { detectScopeViolations, type ScopeRules, type ScopeViolation } from "./runner/scope.ts";
export {
	detectTestCommand,
	loadPolicy,
	loadTaskFile,
	resolveTask,
	rolePromptPath,
	type TaskOverrides,
} from "./runner/task.ts";
export * from "./types.ts";
