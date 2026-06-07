import { describe, expect, it } from "vitest";
import { extractFinalJson } from "../../src/runner/extract-json.ts";

describe("extractFinalJson", () => {
	it("extracts a fenced json block", () => {
		const text = 'Here is the result.\n\n```json\n{"summary": "done", "next_action": null}\n```';
		expect(extractFinalJson(text)).toEqual({ summary: "done", next_action: null });
	});

	it("uses the last fenced block when several exist", () => {
		const text = '```json\n{"a": 1}\n```\nmore\n```json\n{"a": 2}\n```';
		expect(extractFinalJson(text)).toEqual({ a: 2 });
	});

	it("falls back to a trailing bare object", () => {
		const text = 'prose first\n{"summary": "x", "nested": {"k": "v"}}';
		expect(extractFinalJson(text)).toEqual({ summary: "x", nested: { k: "v" } });
	});

	it("ignores braces inside strings", () => {
		const text = 'text {"msg": "a } b", "ok": true}';
		expect(extractFinalJson(text)).toEqual({ msg: "a } b", ok: true });
	});

	it("returns null when there is no json", () => {
		expect(extractFinalJson("just some prose")).toBeNull();
	});
});
