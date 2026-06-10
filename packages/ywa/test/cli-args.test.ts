import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli-args.ts";

describe("parseArgs: positional order independence", () => {
	it("parses role-before-options and options-before-role identically", () => {
		const a = parseArgs(["reviewer", "--backend", "codex"]);
		const b = parseArgs(["--backend", "codex", "reviewer"]);
		expect(a.role).toBe("reviewer");
		expect(a.backend).toBe("codex");
		expect(b.role).toBe("reviewer");
		expect(b.backend).toBe("codex");
		expect(a).toEqual(b);
	});

	it("collects the task text from positionals regardless of where options sit", () => {
		const parsed = parseArgs(["--backend", "codex", "researcher", "find", "the", "bug", "--pretty"]);
		expect(parsed.role).toBe("researcher");
		expect(parsed.backend).toBe("codex");
		expect(parsed.taskText).toBe("find the bug");
		expect(parsed.pretty).toBe(true);
	});

	it("consumes the value of value-taking flags (not as a positional)", () => {
		const parsed = parseArgs(["--model", "deepseek/deepseek-v4-flash", "reviewer"]);
		expect(parsed.model).toBe("deepseek/deepseek-v4-flash");
		expect(parsed.role).toBe("reviewer");
		expect(parsed.taskText).toBeUndefined();
	});
});

describe("parseArgs: help", () => {
	it("sets help when -h/--help appears in any position", () => {
		expect(parseArgs(["--help"]).help).toBe(true);
		expect(parseArgs(["-h"]).help).toBe(true);
		expect(parseArgs(["reviewer", "--help"]).help).toBe(true);
	});
});

describe("parseArgs: unknown options fail fast", () => {
	it("captures the first unrecognized option instead of folding it into task text", () => {
		const parsed = parseArgs(["reviewer", "--bakcend", "codex"]);
		expect(parsed.unknownOption).toBe("--bakcend");
		// The bad token must not leak into the task text.
		expect(parsed.taskText ?? "").not.toContain("--bakcend");
	});

	it("does not flag a lone '-' or normal task words", () => {
		expect(parseArgs(["researcher", "what", "is", "-", "this"]).unknownOption).toBeUndefined();
	});

	it("leaves unknownOption undefined for a clean invocation", () => {
		expect(parseArgs(["fixer", "fix it", "--no-log"]).unknownOption).toBeUndefined();
	});
});

describe("parseArgs: quiet", () => {
	it("defaults quiet to false (progress on)", () => {
		expect(parseArgs(["researcher", "look"]).quiet).toBe(false);
	});

	it("sets quiet when --quiet is passed", () => {
		expect(parseArgs(["researcher", "look", "--quiet"]).quiet).toBe(true);
	});
});
