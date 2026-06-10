/**
 * Extracts the model's final-result JSON from its last assistant message. Roles are
 * instructed to end with a fenced ```json block; we also accept a trailing bare JSON
 * object as a fallback. Returns null when nothing parseable is found.
 */

function tryParse(candidate: string): unknown | null {
	try {
		return JSON.parse(candidate);
	} catch {
		return null;
	}
}

/** Find the JSON object spanning the last top-level `{` ... matching `}` in the text. */
function extractTrailingObject(text: string): unknown | null {
	const end = text.lastIndexOf("}");
	if (end === -1) return null;
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let i = end; i >= 0; i--) {
		const ch = text[i];
		if (escaped) {
			escaped = false;
			continue;
		}
		if (ch === "\\") {
			escaped = true;
			continue;
		}
		if (ch === '"') {
			inString = !inString;
			continue;
		}
		if (inString) continue;
		if (ch === "}") depth++;
		else if (ch === "{") {
			depth--;
			if (depth === 0) {
				return tryParse(text.slice(i, end + 1));
			}
		}
	}
	return null;
}

export function extractFinalJson(text: string): unknown | null {
	const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
	let match: RegExpExecArray | null;
	let lastFenced: string | null = null;
	// biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration
	while ((match = fenceRe.exec(text)) !== null) {
		lastFenced = match[1];
	}
	if (lastFenced !== null) {
		const parsed = tryParse(lastFenced.trim());
		if (parsed !== null) return parsed;
	}
	return extractTrailingObject(text);
}
