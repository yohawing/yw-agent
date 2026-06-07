/**
 * Detects which files a worker changed, by comparing `git status` before and after the run.
 *
 * This is read-only: it never stages, stashes, or resets. When the cwd is not a git repo
 * (or git is unavailable), snapshot() returns null and the caller falls back to the paths
 * observed from edit/write tool calls.
 */

import { execFileSync } from "node:child_process";

/** Map of repo-relative path -> porcelain status code (e.g. " M", "??", "A "). */
export type GitSnapshot = Map<string, string>;

function parsePorcelain(output: string): GitSnapshot {
	const snapshot: GitSnapshot = new Map();
	for (const line of output.split("\n")) {
		if (line.length < 4) continue;
		const status = line.slice(0, 2);
		let pathPart = line.slice(3);
		// Renames/copies are reported as "old -> new"; track the destination path.
		const arrow = pathPart.indexOf(" -> ");
		if (arrow !== -1) {
			pathPart = pathPart.slice(arrow + 4);
		}
		const path = unquoteGitPath(pathPart.trim());
		if (path.length > 0) snapshot.set(path, status);
	}
	return snapshot;
}

// git quotes paths with special characters in double quotes with C-style escapes.
function unquoteGitPath(path: string): string {
	if (!path.startsWith('"') || !path.endsWith('"')) return path;
	return path
		.slice(1, -1)
		.replace(/\\([\\"])/g, "$1")
		.replace(/\\n/g, "\n")
		.replace(/\\t/g, "\t");
}

/** Capture the current git status, or null if cwd is not a usable git repo. */
export function snapshotGit(cwd: string): GitSnapshot | null {
	try {
		const output = execFileSync("git", ["-C", cwd, "status", "--porcelain=v1", "-uall"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		});
		return parsePorcelain(output);
	} catch {
		return null;
	}
}

/** Paths whose status appeared or changed between two snapshots, sorted. */
export function computeChangedFiles(before: GitSnapshot, after: GitSnapshot): string[] {
	const changed = new Set<string>();
	for (const [path, status] of after) {
		if (before.get(path) !== status) changed.add(path);
	}
	// A path present before but gone after (e.g. discarded) also counts as a change.
	for (const path of before.keys()) {
		if (!after.has(path)) changed.add(path);
	}
	return [...changed].sort();
}
