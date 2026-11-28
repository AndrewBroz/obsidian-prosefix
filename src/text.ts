// Text helpers. All offsets are UTF-16 code units, which are JS string indexes.
import { createHash } from "node:crypto";

/** The hex SHA-256 of the text's UTF-8 bytes. */
export function sha256(text: string): string {
	return createHash("sha256").update(text, "utf8").digest("hex");
}

function isHigh(code: number): boolean {
	return code >= 0xd800 && code <= 0xdbff;
}

function isLow(code: number): boolean {
	return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * The smallest single edit that turns `before` into `after`, with offsets into `before`.
 * It returns null when the texts are equal. The edit never starts or ends inside a surrogate pair.
 */
export function minimalEdit(before: string, after: string): { from: number; to: number; text: string } | null {
	if (before === after) return null;
	const limit = Math.min(before.length, after.length);
	let prefix = 0;
	while (prefix < limit && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix++;
	if (prefix > 0 && isHigh(before.charCodeAt(prefix - 1))) prefix--;

	let suffix = 0;
	while (
		suffix < limit - prefix &&
		before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)
	) {
		suffix++;
	}
	if (suffix > 0 && isLow(before.charCodeAt(before.length - suffix))) suffix--;

	return { from: prefix, to: before.length - suffix, text: after.slice(prefix, after.length - suffix) };
}

/**
 * The editor position of offset `offset` in `text`. An editor holds each "\r\n" as one "\n", so every "\r\n"
 * before the offset moves it back by one. Offsets into text without "\r\n" stay as they are.
 */
export function editorOffset(text: string, offset: number): number {
	let crlf = 0;
	for (let i = text.indexOf("\r\n"); i >= 0 && i + 1 < offset; i = text.indexOf("\r\n", i + 2)) crlf++;
	return offset - crlf;
}

/** The last `n` characters of `s`, not starting inside a surrogate pair. */
function tail(s: string, n: number): string {
	if (n <= 0) return "";
	let from = Math.max(0, s.length - n);
	if (from > 0 && isLow(s.charCodeAt(from))) from++;
	return s.slice(from);
}

/** The first `n` characters of `s`, not ending inside a surrogate pair. */
function head(s: string, n: number): string {
	if (n <= 0) return "";
	let to = Math.min(s.length, n);
	if (to < s.length && isHigh(s.charCodeAt(to - 1))) to--;
	return s.slice(0, to);
}

/**
 * The sentence around a span, split into the text before it, the span and the text after it.
 * Sentences end at `.`, `!`, `?` or a newline. Context longer than `max` characters in all is cut with `…`.
 * The default of 160 is about four lines of a card in a 300px sidebar: most sentences fit, and a long one doesn't
 * push the answers out of sight.
 */
export function questionContext(
	text: string,
	start: number,
	end: number,
	max = 160,
): { before: string; span: string; after: string } {
	let from = start;
	while (from > 0 && !/[.!?\n]/.test(text.charAt(from - 1))) from--;
	let to = end;
	while (to < text.length && !/[.!?\n]/.test(text.charAt(to))) to++;
	if (to < text.length && text.charAt(to) !== "\n") to++;

	let before = text.slice(from, start).trimStart();
	const span = text.slice(start, end);
	let after = text.slice(end, to);

	const budget = Math.max(0, max - span.length);
	const beforeBudget = Math.min(before.length, Math.max(Math.floor(budget / 2), budget - after.length));
	const afterBudget = Math.min(after.length, budget - beforeBudget);
	// A cut side spends one character of its share on the ellipsis.
	if (before.length > beforeBudget) before = `…${tail(before, beforeBudget - 1)}`;
	if (after.length > afterBudget) after = `${head(after, afterBudget - 1)}…`;
	return { before, span, after };
}
