// Where each change is in a note, so one change can be undone or redone on its own. A change's `place` is the span of
// its text in the note as the plugin last wrote it (shown: `after`, or `before` once undone); the run store keeps
// that text. Each write the plugin makes
// moves the places with it. When the note holds other text, a place is carried across the difference only where the
// text around it is the same; a change inside the edited part has no place there, and is never reverted.
// All offsets are UTF-16 code units.
import type { Change } from "../prosefix/contract";
import { editorLineEnds, editorOffset, fileOffset, minimalEdit } from "../text";
import type { AppliedChange, Span } from "./model";

/**
 * The changes of one file line that are in its output. prosefix also lists the changes a merged change supersedes
 * (those its `depends_on` names). They overlap the merged change and aren't applied, as in adjudicate's apply_changes.
 */
export function appliedOnly<T extends Change>(changes: T[]): T[] {
	const superseded = new Set(changes.flatMap((c) => c.depends_on));
	return changes.filter((c) => !superseded.has(c.id));
}

/**
 * Where the span of `from` is in `to`, or null when the difference between them touches it. The texts may differ
 * in line endings too ("\r\n" against "\n", as an editor holds a note), which move a span but never touch it.
 * The texts are lined up line by line (alignedRegions). Within the region that holds the span, the difference is the
 * one edit between that region's common start and common end (minimalEdit), so a span is carried only across text
 * that is the same on both sides of it. An empty span (a deletion's place) touches an edit that starts or ends at
 * it, because either side could be its place; at the edge of two regions it must be clear in both. A region that
 * differs only in padding, as when Obsidian lines up a table's columns, carries a span by the characters around it,
 * if its text is the same.
 */
export function carry(from: string, to: string, span: Span): Span | null {
	const a = editorLineEnds(from);
	const b = editorLineEnds(to);
	const start = editorOffset(from, span.start);
	const end = editorOffset(from, span.end);
	let found: Span | null = null;
	for (const r of alignedRegions(a, b)) {
		if (start < r.a.start || end > r.a.end) continue;
		const edit = minimalEdit(a.slice(r.a.start, r.a.end), b.slice(r.b.start, r.b.end));
		let grow = r.b.start - r.a.start;
		if (edit) {
			const from = r.a.start + edit.from;
			const to = r.a.start + edit.to;
			if (start === end ? from <= start && start <= to : from < end && start < to) {
				const ra = a.slice(r.a.start, r.a.end);
				const rb = b.slice(r.b.start, r.b.end);
				if (start === end || unpadded(ra) !== unpadded(rb)) return null;
				const moved = {
					start: r.b.start + sameSpot(ra, rb, start - r.a.start, true),
					end: r.b.start + sameSpot(ra, rb, end - r.a.start, false),
				};
				if (b.slice(moved.start, moved.end) !== a.slice(start, end)) return null;
				found ??= moved;
				continue;
			}
			if (to <= start) grow += edit.text.length - (edit.to - edit.from);
		}
		found ??= { start: start + grow, end: end + grow };
	}
	return found && { start: fileOffset(to, found.start), end: fileOffset(to, found.end) };
}

/** Padding: what Obsidian adds when it lines up a table's columns. */
const PADDING = /[ \t-]/;

export function unpadded(text: string): string {
	return text.replace(new RegExp(PADDING, "g"), "");
}

/**
 * Where `offset` in `before` is in `after`, which differs from it only in padding: past the same number of other
 * characters. A mark's start goes past the padding that follows, so it stays on its first word; its end stays right
 * after its last.
 */
export function sameSpot(before: string, after: string, offset: number, start: boolean): number {
	let words = unpadded(before.slice(0, offset)).length;
	let i = 0;
	for (; i < after.length && words > 0; i++) if (!PADDING.test(after[i] ?? "")) words--;
	if (start) while (i < after.length && PADDING.test(after[i] ?? "")) i++;
	return i;
}

/**
 * How big a difference alignedRegions lines up line by line, in lines of one text times lines of the other: a
 * thousand changed lines on each side, a table of a million numbers. A bigger one is a single region, so a change in
 * it is found only when the edits are all on one side of it.
 */
const ALIGN_CELLS = 1_000_000;

/** The lines of a text with their "\n". */
function splitLines(text: string): string[] {
	return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/**
 * Two texts cut into matching regions, in order: runs of lines both have (the longest common subsequence of lines),
 * and between them the lines that differ. Offsets are into each text.
 */
function alignedRegions(a: string, b: string): Array<{ a: Span; b: Span }> {
	const la = splitLines(a);
	const lb = splitLines(b);
	let head = 0;
	while (head < la.length && head < lb.length && la[head] === lb[head]) head++;
	let tail = 0;
	while (tail < la.length - head && tail < lb.length - head && la[la.length - 1 - tail] === lb[lb.length - 1 - tail]) tail++;
	const midA = la.slice(head, la.length - tail);
	const midB = lb.slice(head, lb.length - tail);
	// Pairs of equal lines, as indexes into the whole texts' lines.
	const pairs: Array<[number, number]> = [];
	for (let i = 0; i < head; i++) pairs.push([i, i]);
	if (midA.length * midB.length <= ALIGN_CELLS) {
		// lcs[i][j]: the longest common subsequence of midA from i and midB from j.
		const lcs = Array.from({ length: midA.length + 1 }, () => new Array<number>(midB.length + 1).fill(0));
		for (let i = midA.length - 1; i >= 0; i--) {
			for (let j = midB.length - 1; j >= 0; j--) {
				lcs[i]![j] = midA[i] === midB[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
			}
		}
		for (let i = 0, j = 0; i < midA.length && j < midB.length;) {
			if (midA[i] === midB[j]) pairs.push([head + i++, head + j++]);
			else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) i++;
			else j++;
		}
	}
	for (let k = tail; k > 0; k--) pairs.push([la.length - k, lb.length - k]);

	const startsA = lineStarts(la);
	const startsB = lineStarts(lb);
	const regions: Array<{ a: Span; b: Span }> = [];
	const add = (ai: number, aj: number, bi: number, bj: number): void => {
		regions.push({
			a: { start: startsA[ai] ?? 0, end: startsA[aj] ?? 0 }, b: { start: startsB[bi] ?? 0, end: startsB[bj] ?? 0 },
		});
	};
	let i = 0;
	let j = 0;
	for (const [pi, pj] of pairs) {
		if (pi > i || pj > j) add(i, pi, j, pj);
		add(pi, pi + 1, pj, pj + 1);
		i = pi + 1;
		j = pj + 1;
	}
	if (i < la.length || j < lb.length) add(i, la.length, j, lb.length);
	return regions;
}

/** Where each line starts, and one more entry for the end of the text. */
function lineStarts(lines: string[]): number[] {
	const starts = [0];
	for (const line of lines) starts.push((starts[starts.length - 1] ?? 0) + line.length);
	return starts;
}

/**
 * Where each change's `after` text is in `output`, from one file line whose changes have offsets into its input.
 * The changes don't overlap (appliedOnly), so each moves by what the changes before it added. A place whose text
 * isn't the change's `after` is null: the plugin then never reverts that change on its own.
 */
export function outputPlaces(changes: Change[], output: string): Array<Span | null> {
	const order = changes.map((_, i) => i).sort((a, b) => {
		const ca = changes[a];
		const cb = changes[b];
		return !ca || !cb ? 0 : ca.start - cb.start || ca.end - cb.end;
	});
	const places: Array<Span | null> = changes.map(() => null);
	let grow = 0;
	let last = 0;
	for (const i of order) {
		const c = changes[i];
		if (!c) continue;
		const start = c.start + grow;
		const place = { start, end: start + c.after.length };
		if (c.start >= last && output.slice(place.start, place.end) === c.after) places[i] = place;
		grow += c.after.length - (c.end - c.start);
		last = c.end;
	}
	return places;
}

/**
 * Where a span of a re-run's input is in its output, or null when one of the re-run's changes overlaps it. `changes`
 * have offsets into that input, as a file line's do.
 */
export function throughChanges(span: Span, changes: Change[]): Span | null {
	let grow = 0;
	for (const c of changes) {
		if (c.start < span.end && span.start < c.end) return null;
		// A change ending where the span starts, or inserted there, adds its text before the span.
		if (c.end <= span.start) grow += c.after.length - (c.end - c.start);
	}
	return { start: span.start + grow, end: span.end + grow };
}

/** Where `span` is once the text at `at` is replaced with `length` characters, or null when the two overlap. */
export function shiftPast(span: Span, at: Span, length: number): Span | null {
	if (span.start >= at.end) {
		const grow = length - (at.end - at.start);
		return { start: span.start + grow, end: span.end + grow };
	}
	if (span.end <= at.start) return span;
	return null;
}

const LETTER = /[\p{L}\p{N}]/u;

/** Characters around a change that may show as its context. Long words are cut: a row stays one line or two. */
const CONTEXT_MAX = 20;

/**
 * The text on each side of `span` that shows a short change among its words: the word it touches,
 * or else the next word past the spaces if it has letters or digits. It never crosses a line break.
 */
export function surroundings(text: string, span: Span): { lead: string; trail: string } {
	const word = /[^\s]/;
	const space = /[^\S\r\n]/;
	let from = span.start;
	while (from > 0 && word.test(text.charAt(from - 1))) from--;
	if (from === span.start) {
		while (from > 0 && space.test(text.charAt(from - 1))) from--;
		while (from > 0 && word.test(text.charAt(from - 1))) from--;
		// A word past the spaces counts only when it has letters or digits: a lone dash says nothing more.
		if (!LETTER.test(text.slice(from, span.start))) from = span.start;
	}
	let to = span.end;
	while (to < text.length && word.test(text.charAt(to))) to++;
	if (to === span.end) {
		while (to < text.length && space.test(text.charAt(to))) to++;
		while (to < text.length && word.test(text.charAt(to))) to++;
		if (!LETTER.test(text.slice(span.end, to))) to = span.end;
	}
	from = Math.max(from, span.start - CONTEXT_MAX);
	to = Math.min(to, span.end + CONTEXT_MAX);
	// Never start or end inside a surrogate pair.
	if (/[\uDC00-\uDFFF]/.test(text.charAt(from))) from++;
	if (/[\uD800-\uDBFF]/.test(text.charAt(to - 1))) to--;
	return { lead: text.slice(from, span.start), trail: text.slice(span.end, to) };
}

/**
 * A change that says little on its own: one with no letters or digits, such as a quote mark, a dash, a comma or a
 * space, or one of a single character on each side, such as "i" to "I". A struck-through character is hard to read.
 */
function readsAlone(change: Change): boolean {
	return !LETTER.test(change.before + change.after) || (change.before.length <= 1 && change.after.length <= 1);
}

/**
 * Sets each change's place in `text`, and for a change that says little alone (readsAlone) the words around it there. A change
 * whose place is null keeps the words it last had.
 */
export function setPlaces(changes: AppliedChange[], places: Array<Span | null | undefined>, text: string): void {
	changes.forEach((change, i) => {
		const place = places[i];
		if (place === undefined) return;
		change.place = place;
		if (place && readsAlone(change)) Object.assign(change, surroundings(text, place));
	});
}

/** The text a change puts in the note in its state: `after` while applied, `before` once undone. */
export function shown(change: AppliedChange): string {
	return change.undone ? change.before : change.after;
}

/** Whether the note holds the change's text (shown) at `span`. Line endings don't count, as in an editor. */
export function holds(text: string, span: Span, change: AppliedChange): boolean {
	return editorLineEnds(text.slice(span.start, span.end)) === editorLineEnds(shown(change));
}

/**
 * Undoes `changes[index]` in `current`, the note's text now, or redoes it when it is undone. Places point into
 * `written`, the note as the plugin last wrote it. Returns the new text, the span the flip replaced in `current`, and
 * where every change is in the new text: the flipped one, and the others (null for one that can't be found there).
 * Returns null when the change itself can't be found: an edit since touches it.
 */
export function flipOne(
	written: string, current: string, changes: AppliedChange[], index: number,
): { text: string; at: Span; places: Array<Span | null | undefined> } | null {
	const change = changes[index];
	const place = change?.place ? carry(written, current, change.place) : null;
	if (!change || !place || !holds(current, place, change)) return null;
	const replacement = change.undone ? change.after : change.before;
	const text = current.slice(0, place.start) + replacement + current.slice(place.end);
	const places = changes.map((c, i) => {
		if (i === index) return { start: place.start, end: place.start + replacement.length };
		if (!c.place) return c.place;
		const here = carry(written, current, c.place);
		return here && holds(current, here, c) ? shiftPast(here, place, replacement.length) : null;
	});
	return { text, at: place, places };
}
