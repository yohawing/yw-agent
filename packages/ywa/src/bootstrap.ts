/**
 * Self-bootstrapping for the Ywa CLI: loads `.env.local` and auto-discovers the pi
 * backend from the monorepo so that no external wrapper script is needed.
 *
 * Call {@link bootstrap} once at CLI startup, before any command runs.  It is safe to
 * call in any context (standalone install, global link, monorepo dev) — when the
 * monorepo layout is not found it silently does nothing.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Walk up from `startDir` looking for a `package.json` that contains a `workspaces`
 * array — the conventional marker for an npm/pnpm monorepo root.  Returns the
 * directory path, or `null` when the filesystem root is reached without a match.
 */
export function findMonorepoRoot(startDir: string): string | null {
	let dir = startDir;
	for (let i = 0; i < 10; i++) {
		const pkgPath = join(dir, "package.json");
		if (existsSync(pkgPath)) {
			try {
				const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
				if (Array.isArray(pkg.workspaces)) return dir;
			} catch {
				// Unparseable package.json — keep walking.
			}
		}
		const parent = dirname(dir);
		if (parent === dir) break; // filesystem root
		dir = parent;
	}
	return null;
}

/**
 * Parse a `.env`-style file (KEY=VALUE lines, `#` comments) and set variables into
 * `process.env`.  Existing environment variables are **never overridden** — the file
 * acts as a fallback source, same semantics as the old `ywa-test.ps1` wrapper.
 */
export function loadEnvFile(filePath: string): void {
	if (!existsSync(filePath)) return;
	let content: string;
	try {
		content = readFileSync(filePath, "utf8");
	} catch {
		return; // Unreadable — silently skip.
	}
	for (const raw of content.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		const idx = line.indexOf("=");
		if (idx < 1) continue;
		const name = line.substring(0, idx).trim();
		let value = line.substring(idx + 1).trim();
		// Strip surrounding quotes (single or double).
		if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
			value = value.substring(1, value.length - 1);
		}
		if (name && process.env[name] === undefined) {
			process.env[name] = value;
		}
	}
}

/**
 * When `YWA_PI_BIN` is not already set, check whether the pi CLI source lives in the
 * monorepo and, if so, configure the env vars so the pi backend spawns via tsx from
 * source — exactly what `ywa-test.ps1` used to do, but without the wrapper.
 */
export function autoConfigurePi(monorepoRoot: string): void {
	if (process.env.YWA_PI_BIN) return; // Explicitly configured — don't touch.

	const piCli = join(monorepoRoot, "packages", "coding-agent", "src", "cli.ts");
	const tsxLoader = join(monorepoRoot, "node_modules", "tsx", "dist", "loader.mjs");

	if (!existsSync(piCli) || !existsSync(tsxLoader)) return;

	// `--import <loader>` needs a file URL, not a filesystem path.
	const tsxLoaderUrl = pathToFileURL(tsxLoader).href;

	process.env.YWA_PI_BIN = "node";
	process.env.YWA_PI_PREFIX_ARGS = JSON.stringify(["--import", tsxLoaderUrl, piCli]);
	process.env.TSX_TSCONFIG_PATH ??= join(monorepoRoot, "tsconfig.json");
}

/**
 * Bootstrap the CLI environment.  Idempotent and safe to call from any context:
 *
 * 1. Find the monorepo root (walk up from this module's own directory).
 * 2. Load `<root>/.env.local` — API keys the pi backend needs.
 * 3. Auto-discover the pi CLI from source so `YWA_PI_BIN` doesn't need to be set.
 *
 * When no monorepo root is found (e.g. standalone `npm install -g @yohawing/ywa`),
 * all three steps are silently skipped and the user is expected to have `pi` on PATH
 * or `YWA_PI_BIN` set.
 */
export function bootstrap(): void {
	const thisDir = dirname(fileURLToPath(import.meta.url));
	const monorepoRoot = findMonorepoRoot(thisDir);
	if (!monorepoRoot) return;

	loadEnvFile(join(monorepoRoot, ".env.local"));
	autoConfigurePi(monorepoRoot);
}
