// Live preview draws a table as a widget of rendered cells, so the marks' decorations (marks.ts) don't reach its
// words. This finds each mark that lies in a table cell, and the same words in the rendered cell, and draws them as CSS
// highlights: they style text without changing Obsidian's DOM. A click on a highlight pins its mark's popover.
import type { Text } from "@codemirror/state";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { Mark } from "./marks";

/** A mark drawn in a table, with the range of its words in the rendered cell. */
interface Placed {
	mark: Mark;
	range: Range;
}

/** The highlight names, styled in styles.css with ::highlight(). */
const NAMES = ["prosefix-change", "prosefix-change-undone", "prosefix-flag"] as const;

function nameOf(mark: Mark): (typeof NAMES)[number] {
	if (mark.kind === "flag") return "prosefix-flag";
	return mark.undone ? "prosefix-change-undone" : "prosefix-change";
}

/** The marks each editor drew, per window. A highlight belongs to the window, so it gathers every editor's. */
const drawn = new Map<Window, Map<EditorView, Placed[]>>();

function redraw(win: Window): void {
	// Window's type leaves out CSS, which every window has; older Electron has no highlights.
	const highlights = (win as Window & typeof globalThis).CSS.highlights as HighlightRegistry | undefined;
	if (!highlights) return;
	const all = [...(drawn.get(win)?.values() ?? [])].flat();
	for (const name of NAMES) {
		const ranges = all.filter((p) => nameOf(p.mark) === name).map((p) => p.range);
		if (ranges.length > 0) highlights.set(name, new Highlight(...ranges));
		else highlights.delete(name);
	}
}

/** The mark drawn in a table under a point, if any. */
export function tableMarkAt(view: EditorView, x: number, y: number): Mark | undefined {
	const win = view.dom.ownerDocument.defaultView;
	const placed = win ? drawn.get(win)?.get(view) ?? [] : [];
	return placed.find((p) => [...p.range.getClientRects()].some((r) => r.left <= x && x <= r.right && r.top <= y && y <= r.bottom))?.mark;
}

/** A cell's text in the note, as offsets into the document. */
interface Cell {
	from: number;
	to: number;
}

/**
 * The cells of the table whose first line holds `pos`, row by row as the widget draws them: the header row, then
 * the body rows. The second line is the delimiter row, which draws nothing. A table runs while its lines hold a pipe.
 */
export function tableCells(doc: Text, pos: number): Cell[][] {
	const rows: Cell[][] = [];
	const first = doc.lineAt(pos).number;
	for (let n = first; n <= doc.lines; n++) {
		const line = doc.line(n);
		if (!line.text.includes("|") || line.text.trim() === "") break;
		if (n !== first + 1) rows.push(cellsOf(line.text, line.from));
	}
	return rows;
}

/** A row's cells, each trimmed: the text between pipes that aren't escaped. Blank text outside the outer pipes isn't a cell. */
function cellsOf(text: string, from: number): Cell[] {
	const cuts = [-1];
	for (let i = 0; i < text.length; i++) if (text[i] === "|" && text[i - 1] !== "\\") cuts.push(i);
	cuts.push(text.length);
	const cells: Cell[] = [];
	for (let i = 0; i + 1 < cuts.length; i++) {
		const start = (cuts[i] ?? 0) + 1;
		const cell = text.slice(start, cuts[i + 1]);
		if ((i === 0 || i + 2 === cuts.length) && cell.trim() === "") continue;
		const left = cell.length - cell.trimStart().length;
		cells.push({ from: from + start + left, to: from + start + cell.trimEnd().length });
	}
	return cells;
}

/** The start of the `k`th time `words` appear in `text`, counting from 0, or -1. */
function nth(text: string, words: string, k: number): number {
	let at = -1;
	for (let i = 0; i <= k; i++) {
		at = text.indexOf(words, at + 1);
		if (at < 0) return -1;
	}
	return at;
}

/**
 * The range of a mark's words in a rendered cell. The words are found by how many times they come before the mark in
 * the cell's text, since the rendered cell drops the Markdown around them.
 */
function rangeIn(cell: Element, source: string, offset: number, words: string): Range | null {
	let before = 0;
	for (let at = source.indexOf(words); at >= 0 && at < offset; at = source.indexOf(words, at + 1)) before++;
	const doc = cell.ownerDocument;
	const nodes: globalThis.Text[] = [];
	const walker = doc.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as globalThis.Text);
	const start = nth(nodes.map((n) => n.data).join(""), words, before);
	if (start < 0) return null;
	const range = doc.createRange();
	let seen = 0;
	let started = false;
	for (const node of nodes) {
		const end = seen + node.data.length;
		if (!started && start < end) {
			range.setStart(node, start - seen);
			started = true;
		}
		if (started && start + words.length <= end) {
			range.setEnd(node, start + words.length - seen);
			return range;
		}
		seen = end;
	}
	return null;
}

/** The marks that lie in the editor's rendered tables, with their ranges. */
function place(view: EditorView, marks: Mark[]): Placed[] {
	const words = marks.filter((m) => m.from < m.to);
	if (words.length === 0) return [];
	const doc = view.state.doc;
	const placed: Placed[] = [];
	for (const widget of view.contentDOM.querySelectorAll(".cm-table-widget")) {
		let start: number;
		try {
			start = view.posAtDOM(widget);
		} catch {
			continue;
		}
		const rows = widget.querySelectorAll("tr");
		tableCells(doc, start).forEach((cells, i) => {
			const wrappers = rows[i]?.querySelectorAll(":scope > th > .table-cell-wrapper, :scope > td > .table-cell-wrapper");
			cells.forEach((cell, j) => {
				const wrapper = wrappers?.[j];
				if (!wrapper) return;
				const source = doc.sliceString(cell.from, cell.to);
				for (const mark of words) {
					if (mark.from < cell.from || mark.to > cell.to) continue;
					const range = rangeIn(wrapper, source, mark.from - cell.from, doc.sliceString(mark.from, mark.to));
					if (range) placed.push({ mark, range });
				}
			});
		});
	}
	return placed;
}

/** Draws the marks of `marksOf(state)` in the editor's tables, again whenever they, the note or the tables change. */
export function tableMarks(marksOf: (view: EditorView) => Mark[]): ViewPlugin<object> {
	return ViewPlugin.fromClass(class {
		private win: Window | null;
		private observer: MutationObserver;
		private frame = 0;

		constructor(private view: EditorView) {
			this.win = view.dom.ownerDocument.defaultView;
			// Obsidian redraws a table's cells after an edit, and when a cell's editor closes, without a CodeMirror update.
			this.observer = new MutationObserver(() => this.schedule());
			this.observer.observe(view.contentDOM, { childList: true, subtree: true, characterData: true });
			this.schedule();
		}

		update(update: ViewUpdate): void {
			if (update.docChanged || update.viewportChanged || update.transactions.length > 0) this.schedule();
		}

		private schedule(): void {
			if (!this.win || this.frame) return;
			this.frame = this.win.requestAnimationFrame(() => {
				this.frame = 0;
				this.draw();
			});
		}

		private draw(): void {
			if (!this.win) return;
			const placed = place(this.view, marksOf(this.view));
			const views = drawn.get(this.win) ?? new Map<EditorView, Placed[]>();
			const before = views.get(this.view) ?? [];
			if (placed.length === 0 && before.length === 0) return;
			views.set(this.view, placed);
			drawn.set(this.win, views);
			redraw(this.win);
		}

		destroy(): void {
			this.observer.disconnect();
			if (!this.win) return;
			if (this.frame) this.win.cancelAnimationFrame(this.frame);
			drawn.get(this.win)?.delete(this.view);
			redraw(this.win);
		}
	});
}
