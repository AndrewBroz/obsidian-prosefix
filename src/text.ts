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
 * Where an answered question's words are after a re-run, as UTF-16 offsets into its output. `start` and `end` are
 * the question's offsets in the re-run's input, and `changes` the re-run's changes, with offsets into that input.
 * A change before the place moves it; a change that overlaps it, or is inserted at it, becomes part of it. This
 * follows prosefix's own _answered_place (engine.py), which settles questions at the same place.
 */
export function answeredPlace(
	start: number, end: number, changes: Array<{ start: number; end: number; after: string }>,
): { start: number; end: number } {
	let lo = start;
	let hi = end;
	let before = 0;
	let within = 0;
	for (const c of changes) {
		const grow = c.after.length - (c.end - c.start);
		if (c.start < start && c.end <= start) before += grow;
		else if (c.start < end || c.start === start) {
			lo = Math.min(lo, c.start);
			hi = Math.max(hi, c.end);
			within += grow;
		}
	}
	return { start: lo + before, end: hi + before + within };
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

// Line endings in an editor. Obsidian's editor ends every line with "\n", whatever the file uses. These are the
// only places that rule lives.

/**
 * Whether a note open in an editor still holds the text prosefix read. The editor's text must hash to
 * `expectedSha`, or be the file's text with the editor's line endings.
 *
 * Obsidian's editor ends every line with "\n", whatever the file uses. A folder run reads a CRLF note from disk, so
 * its hash is of the CRLF text, which the editor never holds. When the editor shows exactly the file with "\n" line
 * endings (no unsaved edits), it holds what prosefix read. The plugin still writes only prosefix's output, and the
 * editor turns its line breaks into "\n" as it does for any text. Obsidian saves the note with "\n" after any
 * edit, so this is the line ending the note ends up with anyway.
 */
export function editorHolds(editorText: string, expectedSha: string, fileText: string | null): boolean {
	if (sha256(editorText) === expectedSha) return true;
	return fileText !== null && sha256(fileText) === expectedSha && editorLineEnds(fileText) === editorText;
}

/** The text with the line breaks an editor gives it: "\r\n" and a lone "\r" become "\n", as CodeMirror splits lines. */
export function editorLineEnds(text: string): string {
	return text.replace(/\r\n?/g, "\n");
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

/**
 * The offset in `file` of editor position `position`: the inverse of editorOffset. Each "\r\n" in the file before it
 * is one position in an editor and two characters in the file.
 */
export function fileOffset(file: string, position: number): number {
	let i = 0;
	for (let pos = 0; pos < position && i < file.length; pos++) i += file.startsWith("\r\n", i) ? 2 : 1;
	return i;
}
