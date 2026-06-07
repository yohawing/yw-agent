/**
 * Persists a run's raw event stream, stderr, and final result under a log directory, so a
 * human can inspect what a worker did after the fact. Logging never affects the result.
 */

import { createWriteStream, mkdirSync, type WriteStream, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RawEvent } from "../backends/types.ts";
import type { WorkerResult } from "../types.ts";

export interface RunLogger {
	event(event: RawEvent): void;
	stderr(line: string): void;
	result(result: WorkerResult): void;
	close(): Promise<void>;
	readonly dir: string;
}

/** A no-op logger used when logging is disabled. */
export function nullLogger(): RunLogger {
	return {
		dir: "",
		event() {},
		stderr() {},
		result() {},
		close() {
			return Promise.resolve();
		},
	};
}

export function createLogger(dir: string): RunLogger {
	mkdirSync(dir, { recursive: true });
	const events: WriteStream = createWriteStream(join(dir, "events.jsonl"), { flags: "a" });
	const stderrStream: WriteStream = createWriteStream(join(dir, "stderr.log"), { flags: "a" });

	return {
		dir,
		event(event: RawEvent): void {
			events.write(`${JSON.stringify(event)}\n`);
		},
		stderr(line: string): void {
			stderrStream.write(`${line}\n`);
		},
		result(result: WorkerResult): void {
			// Written synchronously so it is durable before the CLI calls process.exit().
			writeFileSync(join(dir, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
		},
		close(): Promise<void> {
			return new Promise<void>((resolveClose) => {
				let pending = 2;
				const done = () => {
					pending -= 1;
					if (pending === 0) resolveClose();
				};
				events.end(done);
				stderrStream.end(done);
			});
		},
	};
}
