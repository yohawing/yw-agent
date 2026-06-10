/**
 * Idle + hard timeout tracking for a worker run.
 *
 * - idle: reset on every backend event; fires when the backend goes silent too long.
 * - hard: absolute wall-clock cap on the whole run.
 *
 * The first timer to fire wins and triggers `onTimeout`; both are then cleared.
 */

export type TimeoutKind = "idle" | "hard";

export interface TimeoutController {
	/** Reset the idle timer. Call on every observed event. */
	reset(): void;
	/** Clear both timers (call when the run completes normally). */
	clear(): void;
}

export function createTimeoutController(
	idleMs: number,
	hardMs: number,
	onTimeout: (kind: TimeoutKind) => void,
): TimeoutController {
	let fired = false;
	let idleTimer: NodeJS.Timeout | undefined;
	let hardTimer: NodeJS.Timeout | undefined;

	const fire = (kind: TimeoutKind): void => {
		if (fired) return;
		fired = true;
		clearAll();
		onTimeout(kind);
	};

	const clearAll = (): void => {
		if (idleTimer) clearTimeout(idleTimer);
		if (hardTimer) clearTimeout(hardTimer);
		idleTimer = undefined;
		hardTimer = undefined;
	};

	hardTimer = setTimeout(() => fire("hard"), hardMs);
	idleTimer = setTimeout(() => fire("idle"), idleMs);

	return {
		reset(): void {
			if (fired) return;
			if (idleTimer) clearTimeout(idleTimer);
			idleTimer = setTimeout(() => fire("idle"), idleMs);
		},
		clear(): void {
			fired = true;
			clearAll();
		},
	};
}
