/**
 * Read-scope enforcement for read-only roles.
 *
 * The runner cannot deny a tool call mid-stream — backends are one-shot subprocesses with no
 * interactive approval hook — so scope is enforced after the fact. Every observed read/grep/find/ls
 * operation is checked against the role's denied paths and, under `diff_only`, against the paths the
 * parent explicitly allowed. Any breach is surfaced as a `scope_violation` failure so the parent (and
 * dogfooding) can see that the worker went out of bounds, instead of the symptom (a silent timeout).
 */

import { spawnSync } from "node:child_process";
import { isAbsolute, relative } from "node:path";
import type { ReadOp } from "./observer.ts";

export interface ScopeRules {
	/** When true, the worker must judge from the task body alone; fs reads outside allowedPaths are violations. */
	diffOnly: boolean;
	/** Reads within these path prefixes are permitted even under diff_only (the parent's explicit permission). */
	allowedPaths: string[];
	/** Path globs that are always out of scope to read, regardless of diff_only. */
	deniedPaths: string[];
	/**
	 * Forward-slash paths (relative to cwd) that git reports as ignored, precomputed by
	 * {@link gitIgnoredPaths}. Reads of these are violations regardless of diff_only. Empty when
	 * git-ignore denial is disabled or the cwd is not a git repo.
	 */
	ignoredPaths: Set<string>;
}

export interface ScopeViolation {
	tool: string;
	/** The path the worker accessed (relative to cwd), or "(cwd)" for a pathless whole-repo read. */
	path: string;
	reason: "denied_path" | "ignored_path" | "outside_diff";
}

/** Normalize a worker-supplied path to a forward-slash path relative to cwd. */
function toRelative(cwd: string, p: string): string {
	const rel = isAbsolute(p) ? relative(cwd, p) : p;
	return rel.replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * Ask git which of the given read paths are ignored (.gitignore, .git/info/exclude, global excludes,
 * nested .gitignore). This is the mechanical complement to {@link ScopeRules.deniedPaths}: instead of
 * hand-listing build/output dirs, the repo's own ignore rules decide what is out of scope. Returns a
 * Set of normalized (forward-slash, cwd-relative) paths. Non-git repos / git errors yield an empty Set
 * (the explicit denied_paths still apply). Note: git does not report `.git` itself as ignored, so that
 * always-special directory must stay in denied_paths.
 */
export function gitIgnoredPaths(cwd: string, rawPaths: string[]): Set<string> {
	const candidates = [...new Set(rawPaths.map((p) => toRelative(cwd, p)))].filter(
		(p) => p.length > 0 && !p.startsWith("../"),
	);
	if (candidates.length === 0) return new Set();
	try {
		// `check-ignore --stdin` echoes back exactly the input paths that are ignored, one per line.
		const res = spawnSync("git", ["-C", cwd, "check-ignore", "--stdin"], {
			input: candidates.join("\n"),
			encoding: "utf8",
			stdio: ["pipe", "pipe", "ignore"],
		});
		// status 0 = some ignored, 1 = none ignored (both normal); 128 = not a git repo / error.
		if (res.error || (res.status !== 0 && res.status !== 1) || typeof res.stdout !== "string") {
			return new Set();
		}
		return new Set(
			res.stdout
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter(Boolean),
		);
	} catch {
		return new Set();
	}
}

/** Compile a single-segment glob (supporting `*`) into an anchored RegExp. */
function globToRegExp(glob: string): RegExp {
	const body = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
	return new RegExp(`^${body}$`);
}

/** True when any segment of relPath matches any denied glob (e.g. `.git`, `.claude*`, `target`). */
function matchesDenied(relPath: string, deniedGlobs: RegExp[]): boolean {
	const segments = relPath.split("/").filter(Boolean);
	return segments.some((segment) => deniedGlobs.some((re) => re.test(segment)));
}

/** True when relPath is the same as, or nested under, one of the allowed prefixes. */
function withinAllowed(relPath: string, allowedPaths: string[]): boolean {
	return allowedPaths.some((raw) => {
		const allowed = raw.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
		if (allowed === "" || allowed === ".") return true;
		return relPath === allowed || relPath.startsWith(`${allowed}/`);
	});
}

/**
 * Returns every scope breach observed in the run. A denied-path or git-ignored read is always a
 * breach; under `diff_only`, any read outside the allowed paths (including pathless whole-repo greps)
 * is a breach too.
 */
export function detectScopeViolations(reads: ReadOp[], rules: ScopeRules, cwd: string): ScopeViolation[] {
	const deniedGlobs = rules.deniedPaths.map(globToRegExp);
	const violations: ScopeViolation[] = [];

	for (const op of reads) {
		// A pathless read (e.g. `grep` with no root) scans the whole tree, which only diff_only forbids.
		if (op.path === null) {
			if (rules.diffOnly && !withinAllowed("", rules.allowedPaths)) {
				violations.push({ tool: op.tool, path: "(cwd)", reason: "outside_diff" });
			}
			continue;
		}

		const relPath = toRelative(cwd, op.path);
		if (deniedGlobs.length > 0 && matchesDenied(relPath, deniedGlobs)) {
			violations.push({ tool: op.tool, path: relPath, reason: "denied_path" });
			continue;
		}
		if (rules.ignoredPaths.has(relPath)) {
			violations.push({ tool: op.tool, path: relPath, reason: "ignored_path" });
			continue;
		}
		if (rules.diffOnly && !withinAllowed(relPath, rules.allowedPaths)) {
			violations.push({ tool: op.tool, path: relPath, reason: "outside_diff" });
		}
	}

	return violations;
}
