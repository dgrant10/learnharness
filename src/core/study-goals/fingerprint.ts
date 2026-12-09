/**
 * Problem fingerprints (pure, browser-safe, no crypto import).
 * A posed statement is normalized, then hashed, so the same problem posed
 * again under a new tool-call id can be recognized.
 */

/** NFKC, lowercase, markdown/LaTeX wrapper characters removed, whitespace collapsed.
 *  Operators, digits and words are kept: "x+1" and "x-1" stay different problems. */
export function normalizeStatement(statement: string): string {
	return statement
		.normalize("NFKC")
		.toLowerCase()
		.replace(/\\[()[\]]/g, " ")
		.replace(/[$*_`#>]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** Two seeded 53-bit string hashes (cyrb53), joined: 32 hex chars. */
function cyrb53(text: string, seed: number): string {
	let h1 = 0xdeadbeef ^ seed;
	let h2 = 0x41c6ce57 ^ seed;
	for (let i = 0; i < text.length; i++) {
		const ch = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

/** Fingerprint of a posed statement, or undefined when there is no usable text. */
export function problemFingerprint(statement: unknown): string | undefined {
	if (typeof statement !== "string") return undefined;
	const normalized = normalizeStatement(statement);
	if (!normalized) return undefined;
	return `${cyrb53(normalized, 0)}${cyrb53(normalized, 0x9e3779b9)}`;
}
