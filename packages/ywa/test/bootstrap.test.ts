import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { autoConfigurePi, findMonorepoRoot, loadEnvFile } from "../src/bootstrap.ts";

describe("findMonorepoRoot", () => {
	let tmp: string;

	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), "ywa-bootstrap-"));
	});

	afterEach(() => {
		rmSync(tmp, { recursive: true, force: true });
	});

	it("returns null for a directory with no workspaces package.json", () => {
		writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "leaf" }));
		expect(findMonorepoRoot(tmp)).toBeNull();
	});

	it("finds the root when starting inside a nested package", () => {
		// <tmp>/package.json with workspaces
		writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "mono", workspaces: ["packages/*"] }));
		// <tmp>/packages/foo/src/
		const nested = join(tmp, "packages", "foo", "src");
		mkdirSync(nested, { recursive: true });
		writeFileSync(join(tmp, "packages", "foo", "package.json"), JSON.stringify({ name: "foo" }));

		expect(findMonorepoRoot(nested)).toBe(tmp);
	});

	it("returns the first workspaces root encountered (not a parent above it)", () => {
		// Both levels have workspaces — the innermost wins.
		const inner = join(tmp, "inner");
		mkdirSync(inner);
		writeFileSync(join(tmp, "package.json"), JSON.stringify({ workspaces: ["inner"] }));
		writeFileSync(join(inner, "package.json"), JSON.stringify({ workspaces: ["packages/*"] }));
		const deep = join(inner, "packages", "a");
		mkdirSync(deep, { recursive: true });

		expect(findMonorepoRoot(deep)).toBe(inner);
	});
});

describe("loadEnvFile", () => {
	let tmp: string;
	const savedEnv: Record<string, string | undefined> = {};

	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), "ywa-env-"));
		// Save keys we'll touch so they can be restored.
		for (const key of ["YWA_TEST_A", "YWA_TEST_B", "YWA_TEST_C", "YWA_TEST_EXISTING"]) {
			savedEnv[key] = process.env[key];
			delete process.env[key];
		}
	});

	afterEach(() => {
		for (const [key, value] of Object.entries(savedEnv)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		rmSync(tmp, { recursive: true, force: true });
	});

	it("parses KEY=VALUE lines and sets them in process.env", () => {
		writeFileSync(join(tmp, ".env"), "YWA_TEST_A=hello\nYWA_TEST_B=\"world\"\nYWA_TEST_C='quoted'");
		loadEnvFile(join(tmp, ".env"));
		expect(process.env.YWA_TEST_A).toBe("hello");
		expect(process.env.YWA_TEST_B).toBe("world");
		expect(process.env.YWA_TEST_C).toBe("quoted");
	});

	it("skips comments and blank lines", () => {
		writeFileSync(join(tmp, ".env"), "# comment\n\n  \nYWA_TEST_A=ok\n# another");
		loadEnvFile(join(tmp, ".env"));
		expect(process.env.YWA_TEST_A).toBe("ok");
	});

	it("does not override existing environment variables", () => {
		process.env.YWA_TEST_EXISTING = "keep";
		writeFileSync(join(tmp, ".env"), "YWA_TEST_EXISTING=overwritten");
		loadEnvFile(join(tmp, ".env"));
		expect(process.env.YWA_TEST_EXISTING).toBe("keep");
	});

	it("silently does nothing when the file does not exist", () => {
		expect(() => loadEnvFile(join(tmp, "nope"))).not.toThrow();
	});
});

describe("autoConfigurePi", () => {
	let tmp: string;
	const savedEnv: Record<string, string | undefined> = {};

	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), "ywa-pi-"));
		for (const key of ["YWA_PI_BIN", "YWA_PI_PREFIX_ARGS", "TSX_TSCONFIG_PATH"]) {
			savedEnv[key] = process.env[key];
			delete process.env[key];
		}
	});

	afterEach(() => {
		for (const [key, value] of Object.entries(savedEnv)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		rmSync(tmp, { recursive: true, force: true });
	});

	function setupMonorepo(): void {
		const piDir = join(tmp, "packages", "coding-agent", "src");
		const tsxDir = join(tmp, "node_modules", "tsx", "dist");
		mkdirSync(piDir, { recursive: true });
		mkdirSync(tsxDir, { recursive: true });
		writeFileSync(join(piDir, "cli.ts"), "// pi cli");
		writeFileSync(join(tsxDir, "loader.mjs"), "// tsx loader");
		writeFileSync(join(tmp, "tsconfig.json"), "{}");
	}

	it("sets YWA_PI_BIN and YWA_PI_PREFIX_ARGS from monorepo source", () => {
		setupMonorepo();
		autoConfigurePi(tmp);

		expect(process.env.YWA_PI_BIN).toBe("node");

		const prefixArgs = JSON.parse(process.env.YWA_PI_PREFIX_ARGS!);
		expect(prefixArgs).toHaveLength(3);
		expect(prefixArgs[0]).toBe("--import");
		// The loader path should be a file URL.
		expect(prefixArgs[1]).toMatch(/^file:\/\//);
		expect(prefixArgs[1]).toContain("loader.mjs");
		// The pi CLI path should be an absolute filesystem path.
		expect(prefixArgs[2]).toContain(join("packages", "coding-agent", "src", "cli.ts"));

		expect(process.env.TSX_TSCONFIG_PATH).toContain("tsconfig.json");
	});

	it("does nothing when YWA_PI_BIN is already set", () => {
		setupMonorepo();
		process.env.YWA_PI_BIN = "custom-pi";
		autoConfigurePi(tmp);

		expect(process.env.YWA_PI_BIN).toBe("custom-pi");
		expect(process.env.YWA_PI_PREFIX_ARGS).toBeUndefined();
	});

	it("does nothing when pi source is not found", () => {
		// Empty monorepo — no packages/coding-agent/src/cli.ts
		autoConfigurePi(tmp);
		expect(process.env.YWA_PI_BIN).toBeUndefined();
	});

	it("does not override an existing TSX_TSCONFIG_PATH", () => {
		setupMonorepo();
		process.env.TSX_TSCONFIG_PATH = "/custom/tsconfig.json";
		autoConfigurePi(tmp);

		expect(process.env.TSX_TSCONFIG_PATH).toBe("/custom/tsconfig.json");
	});
});
