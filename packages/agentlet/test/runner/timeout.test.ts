import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTimeoutController, type TimeoutKind } from "../../src/runner/timeout.ts";

describe("createTimeoutController", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("fires idle after the idle window with no resets", () => {
		const fired: TimeoutKind[] = [];
		createTimeoutController(1000, 10000, (k) => fired.push(k));
		vi.advanceTimersByTime(1000);
		expect(fired).toEqual(["idle"]);
	});

	it("reset postpones the idle timeout", () => {
		const fired: TimeoutKind[] = [];
		const t = createTimeoutController(1000, 10000, (k) => fired.push(k));
		vi.advanceTimersByTime(900);
		t.reset();
		vi.advanceTimersByTime(900);
		expect(fired).toEqual([]);
		vi.advanceTimersByTime(100);
		expect(fired).toEqual(["idle"]);
	});

	it("fires hard even when reset keeps idle alive", () => {
		const fired: TimeoutKind[] = [];
		const t = createTimeoutController(1000, 2500, (k) => fired.push(k));
		for (let i = 0; i < 5; i++) {
			vi.advanceTimersByTime(500);
			t.reset();
		}
		expect(fired).toEqual(["hard"]);
	});

	it("fires at most once", () => {
		const fired: TimeoutKind[] = [];
		createTimeoutController(1000, 2000, (k) => fired.push(k));
		vi.advanceTimersByTime(5000);
		expect(fired).toEqual(["idle"]);
	});

	it("clear prevents any firing", () => {
		const fired: TimeoutKind[] = [];
		const t = createTimeoutController(1000, 2000, (k) => fired.push(k));
		t.clear();
		vi.advanceTimersByTime(5000);
		expect(fired).toEqual([]);
	});
});
