/**
 * Loads task files and role policies, and resolves them into a single ResolvedTask the
 * runner can execute. Role policy supplies tool allowlist and default timeouts; the task
 * file and CLI overrides layer on top.
 */

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	isRoleName,
	type ResolvedTask,
	type RoleName,
	type RolePolicy,
	type TaskFile,
	type TaskTimeouts,
} from "../types.ts";
import { validateTaskFile } from "./schema.ts";

/** Resolve a bundled asset (roles/policies/schemas) relative to this module. */
export function assetPath(relative: string): string {
	return fileURLToPath(new URL(`../${relative}`, import.meta.url));
}

export function rolePromptPath(role: RoleName): string {
	return assetPath(`roles/${role}.md`);
}

export interface TaskOverrides {
	role?: RoleName;
	cwd?: string;
	model?: string;
	provider?: string;
}

export function loadTaskFile(path: string): TaskFile {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		throw new Error(`Failed to read task file ${path}: ${error instanceof Error ? error.message : String(error)}`);
	}
	const result = validateTaskFile(parsed);
	if (!result.ok || !result.value) {
		throw new Error(`Invalid task file ${path}:\n  - ${result.errors.join("\n  - ")}`);
	}
	return result.value;
}

export function loadPolicy(role: RoleName): RolePolicy {
	const path = assetPath(`policies/${role}.json`);
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		throw new Error(
			`Failed to read policy for role ${role}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (typeof parsed !== "object" || parsed === null) {
		throw new Error(`Invalid policy for role ${role}: not an object`);
	}
	const record = parsed as Record<string, unknown>;
	const tools = record.tools;
	const timeouts = record.timeouts;
	if (!Array.isArray(tools) || tools.some((t) => typeof t !== "string")) {
		throw new Error(`Invalid policy for role ${role}: "tools" must be an array of strings`);
	}
	if (
		typeof timeouts !== "object" ||
		timeouts === null ||
		typeof (timeouts as TaskTimeouts).idle_ms !== "number" ||
		typeof (timeouts as TaskTimeouts).hard_ms !== "number"
	) {
		throw new Error(`Invalid policy for role ${role}: "timeouts.idle_ms"/"timeouts.hard_ms" required`);
	}
	if (record.provider !== undefined && typeof record.provider !== "string") {
		throw new Error(`Invalid policy for role ${role}: "provider" must be a string`);
	}
	if (record.model !== undefined && typeof record.model !== "string") {
		throw new Error(`Invalid policy for role ${role}: "model" must be a string`);
	}
	if (record.diff_only !== undefined && typeof record.diff_only !== "boolean") {
		throw new Error(`Invalid policy for role ${role}: "diff_only" must be a boolean`);
	}
	if (
		record.denied_paths !== undefined &&
		(!Array.isArray(record.denied_paths) || record.denied_paths.some((p) => typeof p !== "string"))
	) {
		throw new Error(`Invalid policy for role ${role}: "denied_paths" must be an array of strings`);
	}
	if (record.deny_gitignored !== undefined && typeof record.deny_gitignored !== "boolean") {
		throw new Error(`Invalid policy for role ${role}: "deny_gitignored" must be a boolean`);
	}
	return {
		role,
		tools: tools as string[],
		timeouts: timeouts as TaskTimeouts,
		provider: record.provider as string | undefined,
		model: record.model as string | undefined,
		diffOnly: record.diff_only as boolean | undefined,
		deniedPaths: record.denied_paths as string[] | undefined,
		denyGitignored: record.deny_gitignored as boolean | undefined,
	};
}

/** Read-family tools stripped from the allowlist under strict diff_only (no allowed_paths). */
const READ_TOOLS = new Set(["read", "grep", "find", "ls"]);

// Glob-style patterns for vitest config files (checked via simple name prefix + extension).
const VITEST_CONFIG_NAMES = ["vitest.config", "vitest.workspace"];
const CONFIG_EXTENSIONS = [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"];

/**
 * Auto-detect the project's test command from well-known config files in `cwd`.
 * Returns a command string suitable for bash, or undefined when nothing is detected.
 *
 * Detection order (first match wins):
 * 1. vitest config file → `npx vitest --run`
 * 2. package.json with a `test` script → `npm test`
 * 3. Cargo.toml → `cargo test`
 * 4. pyproject.toml / pytest.ini / setup.cfg → `pytest`
 */
export function detectTestCommand(cwd: string): string | undefined {
	// 1. vitest config (most specific for JS/TS projects)
	for (const base of VITEST_CONFIG_NAMES) {
		for (const ext of CONFIG_EXTENSIONS) {
			if (existsSync(join(cwd, `${base}${ext}`))) return "npx vitest --run";
		}
	}

	// 2. package.json scripts.test
	try {
		const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
		if (typeof pkg?.scripts?.test === "string") return "npm test";
	} catch {
		// no package.json or unparseable — fall through
	}

	// 3. Cargo.toml (Rust)
	if (existsSync(join(cwd, "Cargo.toml"))) return "cargo test";

	// 4. Python (pytest)
	if (
		existsSync(join(cwd, "pyproject.toml")) ||
		existsSync(join(cwd, "pytest.ini")) ||
		existsSync(join(cwd, "setup.cfg"))
	) {
		return "pytest";
	}

	return undefined;
}

/** Merge a task file + CLI overrides + role policy into the executable ResolvedTask. */
export function resolveTask(taskFile: TaskFile, overrides: TaskOverrides): ResolvedTask {
	const role = overrides.role ?? taskFile.role;
	if (!role || !isRoleName(role)) {
		throw new Error("role is required (set it in the task file, or pass it on the command line)");
	}

	const policy = loadPolicy(role);
	const baseCwd = overrides.cwd ?? taskFile.cwd ?? process.cwd();
	const cwd = isAbsolute(baseCwd) ? baseCwd : resolve(process.cwd(), baseCwd);

	const timeouts: TaskTimeouts = {
		idle_ms: taskFile.timeouts?.idle_ms ?? policy.timeouts.idle_ms,
		hard_ms: taskFile.timeouts?.hard_ms ?? policy.timeouts.hard_ms,
	};

	// Denied paths are unioned (policy defaults + task additions): a task can tighten scope but not
	// silently open up a path the role policy forbids by default.
	const deniedPaths = [...new Set([...(policy.deniedPaths ?? []), ...(taskFile.denied_paths ?? [])])];

	const diffOnly = taskFile.diff_only ?? policy.diffOnly ?? false;
	const allowedPaths = taskFile.allowed_paths ?? [];

	// When diff_only is on and no allowed_paths are granted, the worker has no legitimate reason
	// to touch the filesystem — strip read-family tools so the model can't spelunk even if it
	// tries. This is mechanical enforcement ("enforce, don't ask") that eliminates the most
	// common scope_violation pattern observed in dogfooding.
	let tools = policy.tools;
	if (diffOnly && allowedPaths.length === 0) {
		tools = tools.filter((t) => !READ_TOOLS.has(t));
	}

	return {
		role,
		task: taskFile.task,
		cwd,
		model: overrides.model ?? taskFile.model ?? policy.model,
		provider: overrides.provider ?? taskFile.provider ?? policy.provider,
		testCommand: taskFile.test_command ?? detectTestCommand(cwd),
		allowedPaths,
		diffOnly,
		deniedPaths,
		denyGitignored: taskFile.deny_gitignored ?? policy.denyGitignored ?? false,
		tools,
		timeouts,
	};
}
