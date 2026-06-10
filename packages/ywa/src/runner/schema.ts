/**
 * Hand-rolled validators for TaskFile input and the model's final-result JSON hint.
 *
 * No external schema library is used on purpose: the shapes are small and fixed, and
 * AGENTS.md treats new dependencies as reviewed code. Keeping this dependency-free
 * avoids supply-chain surface for a trivial gain.
 */

import { isRoleName, type TaskFile } from "../types.ts";

export interface ValidationResult<T> {
	ok: boolean;
	value?: T;
	errors: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** Validate and normalize the parsed contents of a task file. */
export function validateTaskFile(input: unknown): ValidationResult<TaskFile> {
	const errors: string[] = [];

	if (!isPlainObject(input)) {
		return { ok: false, errors: ["task file must be a JSON object"] };
	}

	if (typeof input.task !== "string" || input.task.trim().length === 0) {
		errors.push('"task" is required and must be a non-empty string');
	}

	if (input.role !== undefined && (typeof input.role !== "string" || !isRoleName(input.role))) {
		errors.push('"role" must be one of researcher|tester|reviewer|fixer');
	}

	for (const key of ["cwd", "model", "provider", "test_command"] as const) {
		if (input[key] !== undefined && typeof input[key] !== "string") {
			errors.push(`"${key}" must be a string`);
		}
	}

	if (input.allowed_paths !== undefined && !isStringArray(input.allowed_paths)) {
		errors.push('"allowed_paths" must be an array of strings');
	}

	if (input.diff_only !== undefined && typeof input.diff_only !== "boolean") {
		errors.push('"diff_only" must be a boolean');
	}

	if (input.denied_paths !== undefined && !isStringArray(input.denied_paths)) {
		errors.push('"denied_paths" must be an array of strings');
	}

	if (input.deny_gitignored !== undefined && typeof input.deny_gitignored !== "boolean") {
		errors.push('"deny_gitignored" must be a boolean');
	}

	if (input.timeouts !== undefined) {
		if (!isPlainObject(input.timeouts)) {
			errors.push('"timeouts" must be an object');
		} else {
			for (const key of ["idle_ms", "hard_ms"] as const) {
				const value = input.timeouts[key];
				if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value <= 0)) {
					errors.push(`"timeouts.${key}" must be a positive number`);
				}
			}
		}
	}

	if (errors.length > 0) {
		return { ok: false, errors };
	}

	return { ok: true, value: input as unknown as TaskFile, errors: [] };
}

/**
 * The model's final-result hint. All fields are optional: the runner only uses
 * summary/next_action and role-specific extras, and overrides everything observable.
 */
export interface ModelResultHint {
	summary?: string;
	next_action?: string | null;
	tests?: { ran?: boolean; passed?: boolean | null; details?: string };
	extra?: Record<string, unknown>;
}

const KNOWN_HINT_KEYS = new Set([
	"status",
	"role",
	"summary",
	"changed_files",
	"commands_run",
	"tests",
	"failure_reason",
	"next_action",
]);

/**
 * Loosely validate the model's emitted JSON. Returns a hint even when partially malformed;
 * `ok: false` only when the payload is not an object at all (treated as missing result).
 */
export function validateModelHint(input: unknown): ValidationResult<ModelResultHint> {
	if (!isPlainObject(input)) {
		return { ok: false, errors: ["model result is not a JSON object"] };
	}

	const hint: ModelResultHint = {};
	const errors: string[] = [];

	if (typeof input.summary === "string") {
		hint.summary = input.summary;
	}
	if (input.next_action === null || typeof input.next_action === "string") {
		hint.next_action = input.next_action;
	}
	if (isPlainObject(input.tests)) {
		const tests: ModelResultHint["tests"] = {};
		if (typeof input.tests.ran === "boolean") tests.ran = input.tests.ran;
		if (input.tests.passed === null || typeof input.tests.passed === "boolean") tests.passed = input.tests.passed;
		if (typeof input.tests.details === "string") tests.details = input.tests.details;
		hint.tests = tests;
	}

	// Any keys outside the base contract are kept as role-specific extras (evidence, issues, risk, …).
	const extra: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(input)) {
		if (!KNOWN_HINT_KEYS.has(key)) {
			extra[key] = value;
		}
	}
	if (Object.keys(extra).length > 0) {
		hint.extra = extra;
	}

	return { ok: true, value: hint, errors };
}
