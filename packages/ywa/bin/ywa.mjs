#!/usr/bin/env node

/**
 * Dev-friendly bin shim for the Ywa CLI.
 *
 * Resolution order is deliberately **source-first**:
 *   1. If `src/cli.ts` + the tsx loader are present (i.e. running inside the monorepo),
 *      register tsx and run the TypeScript source.  This guarantees `npm link` users always
 *      execute the current code — a stale `dist/` can never silently shadow source changes.
 *   2. Otherwise fall back to the compiled `dist/cli.js`.  The published npm package ships
 *      only `bin` + `dist` (no `src`, no tsx), so installed users naturally take this path.
 *
 * Combined with bootstrap() inside cli.ts (which auto-loads .env.local and discovers the pi
 * backend from the monorepo), this makes `ywa run <role> ...` work from any project directory
 * after a one-time `npm link`, always against the latest source.
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcCli = join(pkgDir, "src", "cli.ts");
const distCli = join(pkgDir, "dist", "cli.js");

// tsx is a devDependency of the monorepo root; workspaces hoist it there. Use tsx's own
// programmatic API (register), not node:module register on the loader file — the latter trips
// the deprecated `--loader` path and throws on Node 20.6+.
const monorepoRoot = join(pkgDir, "..", "..");
const tsxApi = join(monorepoRoot, "node_modules", "tsx", "dist", "esm", "api", "index.mjs");

if (existsSync(srcCli) && existsSync(tsxApi)) {
	// Dev / monorepo mode — run the TypeScript source through tsx so changes take effect
	// immediately without a build step.
	const { register } = await import(pathToFileURL(tsxApi).href);
	register();
	await import(pathToFileURL(srcCli).href);
} else if (existsSync(distCli)) {
	// Installed / built mode — run compiled JS directly.
	await import(pathToFileURL(distCli).href);
} else {
	process.stderr.write(
		"ywa: no runnable entry found. Build the package (`npm run build` in packages/ywa) " +
			"or install tsx in the monorepo root (`npm install`).\n",
	);
	process.exit(1);
}
