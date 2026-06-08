/**
 * Best-effort: keep Agentlet's own scratch output (`.agentlet/`: logs + run db) from dirtying
 * the target repo as untracked noise when dogfooding in other repos. This adds `.agentlet/` to
 * the repo's LOCAL `.git/info/exclude` — never the tracked `.gitignore` — so it is reversible and
 * does not pollute the project's committed ignore rules. Resolved via git so it also works in
 * linked worktrees.
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

const ENTRY = ".agentlet/";

/** Ensure `.agentlet/` is in the repo's `.git/info/exclude`. No-op outside a git repo. */
export function ensureAgentletExcluded(cwd: string): void {
	try {
		const raw = execFileSync("git", ["-C", cwd, "rev-parse", "--git-path", "info/exclude"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		if (!raw) return;
		const excludePath = isAbsolute(raw) ? raw : join(cwd, raw);

		let content = "";
		try {
			content = readFileSync(excludePath, "utf8");
		} catch {
			content = "";
		}
		if (content.split(/\r?\n/).some((line) => line.trim() === ENTRY)) return;

		mkdirSync(dirname(excludePath), { recursive: true });
		const prefix = content.length > 0 && !content.endsWith("\n") ? "\n" : "";
		appendFileSync(excludePath, `${prefix}${ENTRY}\n`);
	} catch {
		// Not a git repo, or git unavailable: nothing to exclude.
	}
}
