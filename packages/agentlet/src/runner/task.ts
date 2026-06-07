/**
 * Loads task files and role policies, and resolves them into a single ResolvedTask the
 * runner can execute. Role policy supplies tool allowlist and default timeouts; the task
 * file and CLI overrides layer on top.
 */

import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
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
	return {
		role,
		tools: tools as string[],
		timeouts: timeouts as TaskTimeouts,
		provider: record.provider as string | undefined,
		model: record.model as string | undefined,
	};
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

	return {
		role,
		task: taskFile.task,
		cwd,
		model: overrides.model ?? taskFile.model ?? policy.model,
		provider: overrides.provider ?? taskFile.provider ?? policy.provider,
		testCommand: taskFile.test_command,
		allowedPaths: taskFile.allowed_paths ?? [],
		tools: policy.tools,
		timeouts,
	};
}
