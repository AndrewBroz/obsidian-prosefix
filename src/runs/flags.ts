// Where a run's flags are in a note. A flag is a review item with no options: prosefix raised it and changed nothing.
// prosefix gives each flag's line, and its span when it reports one. A flag keeps the words it covers, with the
// editor's line endings, and the text just before them. It is found again by those words: where the same text is
// before them, nearest where they were. All offsets are UTF-16 code units, into text with the editor's line endings.
import type { ReviewItem } from "../prosefix/contract";
import { editorLineEnds, editorOffset } from "../text";
import type { Flag, Span } from "./model";

/** How much text before a flag's words it keeps, to tell apart the same words in two places. */
const LEAD = 30;

/** A line's list, task, quote and heading markers, which come before its words. */
const LINE_MARKUP = /^(?:\s*(?:[-*+]\s+(?:\[.\]\s+)?|\d+[.)]\s+|>\s?|#{1,6}\s+))*\s*/;

/** The flag, with its place in `output` (the text prosefix flagged) and the words there. */
export function placeFlag(output: string, item: ReviewItem): Flag {
	const text = editorLineEnds(output);
	const span = item.start !== undefined && item.end !== undefined
		? { start: editorOffset(output, item.start), end: editorOffset(output, item.end) }
		: lineWords(text, item.line);
	if (!span || span.start >= span.end) return { ...item };
	return { ...item, ...placeIn(text, span) };
}

/** A flag's place in `text`, with the words there and the text before them. */
function placeIn(text: string, place: Span): { place: Span; quote: string; lead: string } {
	return { place, quote: text.slice(place.start, place.end), lead: text.slice(Math.max(0, place.start - LEAD), place.start) };
}

/** The words of line `line` (from 1): the line without its markers and the spaces around them. */
export function lineWords(text: string, line: number): Span | null {
	let start = 0;
	for (let i = 1; i < line; i++) {
		const next = text.indexOf("\n", start);
		if (next < 0) return null;
		start = next + 1;
	}
	const stop = text.indexOf("\n", start);
	const body = text.slice(start, stop < 0 ? text.length : stop);
	const lead = LINE_MARKUP.exec(body)?.[0].length ?? 0;
	const words = body.slice(lead).trimEnd();
	return words === "" ? null : { start: start + lead, end: start + lead + words.length };
}

/**
 * Where the flag's words are in `text`: of the places with the same text before them, the one nearest where they
 * were; without such a place, the nearest of all. Null when the words aren't there.
 */
export function findFlag(text: string, flag: Flag): Span | null {
	const { quote, place, lead = "" } = flag;
	if (!quote || !place) return null;
	let best = -1;
	let bestLed = false;
	for (let i = text.indexOf(quote); i >= 0; i = text.indexOf(quote, i + 1)) {
		const led = text.slice(Math.max(0, i - lead.length), i) === lead;
		const nearer = best < 0 || Math.abs(i - place.start) < Math.abs(best - place.start);
		if ((led && !bestLed) || (led === bestLed && nearer)) [best, bestLed] = [i, led];
	}
	return best < 0 ? null : { start: best, end: best + quote.length };
}

/**
 * Moves the flag across one change the plugin made to the note: `at` in `before` became `length` characters in
 * `after`. A change inside the flag's words changes them too. A flag the change only overlaps stays as it was, and
 * isn't found in `after`. The flag changes in place, so what holds it keeps it.
 */
export function moveFlag(flag: Flag, before: string, after: string, at: Span, length: number): void {
	const here = findFlag(before, flag);
	if (!here) return;
	const grow = length - (at.end - at.start);
	let place: Span;
	if (at.end <= here.start) place = { start: here.start + grow, end: here.end + grow };
	else if (at.start >= here.end) place = here;
	else if (here.start <= at.start && at.end <= here.end) place = { start: here.start, end: here.end + grow };
	else return;
	Object.assign(flag, placeIn(after, place));
}
