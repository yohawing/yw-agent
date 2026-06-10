/** Backend lookup by name. Add new backends here. */

import { codexBackend } from "./codex.ts";
import { piBackend } from "./pi.ts";
import type { Backend } from "./types.ts";

export const BACKENDS: Record<string, Backend> = {
	pi: piBackend,
	codex: codexBackend,
};

export const BACKEND_NAMES: readonly string[] = Object.keys(BACKENDS);

export function getBackend(name: string): Backend | undefined {
	return BACKENDS[name];
}
