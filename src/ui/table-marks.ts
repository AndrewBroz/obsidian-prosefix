// Live preview draws a table as a widget of rendered cells, so the marks' decorations (marks.ts) don't reach its
// words. This finds each mark that lies in a table cell, and the same words in the rendered cell, and draws them as CSS
// highlights: they style text without changing Obsidian's DOM. CodeMirror can't place a popover inside a widget, so
// a table's marks have their own: shown while the pointer is over a mark, and kept open by a click on it, which
// doesn't open the cell's editor. A click elsewhere, Escape or scrolling closes it.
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

/**
 * Draws the marks of `marksOf(view)` in the editor's tables, again whenever they, the note or the tables change.
 * `popover` builds a mark's popover; it calls `close` to close it.
 */
export function tableMarks(
	marksOf: (view: EditorView) => Mark[],
	popover: (mark: Mark, close: () => void) => HTMLElement,
): ViewPlugin<object> {
	return ViewPlugin.fromClass(class {
		private win: Window | null;
		private doc: Document;
		private observer: MutationObserver;
		private frame = 0;
		/** The open popover, its mark, and whether a click keeps it open. */
		private open: { el: HTMLElement; mark: Mark; pinned: boolean } | null = null;
		/** A hover popover closes a moment after the pointer leaves its mark, so the pointer can reach it. */
		private leaving = 0;

		constructor(private view: EditorView) {
			this.doc = view.dom.ownerDocument;
			this.win = this.doc.defaultView;
			// Obsidian redraws a table's cells after an edit, and when a cell's editor closes, without a CodeMirror update.
			this.observer = new MutationObserver(() => this.schedule());
			this.observer.observe(view.contentDOM, { childList: true, subtree: true, characterData: true });
			// The window's capture phase comes before the table's own handlers, which open the cell's editor on a press.
			this.win?.addEventListener("pointerdown", this.press, true);
			this.win?.addEventListener("mousedown", this.swallow, true);
			this.win?.addEventListener("click", this.swallow, true);
			this.doc.addEventListener("keydown", this.keydown, true);
			this.doc.addEventListener("scroll", this.close, true);
			view.dom.addEventListener("mousemove", this.mousemove);
			view.dom.addEventListener("mouseleave", this.mousemove);
			this.schedule();
		}

		update(update: ViewUpdate): void {
			if (update.docChanged || update.viewportChanged || update.transactions.length > 0) this.schedule();
		}

		/** True from a press on a mark until its click, whose mouse events the table mustn't see. */
		private pressed = false;

		private press = (event: PointerEvent): void => {
			this.pressed = false;
			const target = event.target as Node | null;
			const element = target?.instanceOf(Element) ? target : target?.parentElement;
			if (element?.closest(".prosefix-table-popover")) return;
			const mark = event.button === 0 ? tableMarkAt(this.view, event.clientX, event.clientY) : undefined;
			if (!mark) {
				this.close();
				return;
			}
			this.pressed = true;
			event.preventDefault();
			event.stopPropagation();
			this.show(mark, true);
		};

		private swallow = (event: MouseEvent): void => {
			if (!this.pressed) return;
			event.preventDefault();
			event.stopPropagation();
			if (event.type === "click") this.pressed = false;
		};

		private mousemove = (event: MouseEvent): void => {
			if (this.open?.pinned) return;
			const mark = event.type === "mousemove" ? tableMarkAt(this.view, event.clientX, event.clientY) : undefined;
			if (mark) this.show(mark, false);
			else if (this.open && !this.leaving) this.leaving = this.win?.setTimeout(this.close, 300) ?? 0;
		};

		private stay = (): void => {
			this.win?.clearTimeout(this.leaving);
			this.leaving = 0;
		};

		private keydown = (event: KeyboardEvent): void => {
			if (event.key === "Escape" && this.open) this.close();
		};

		private show(mark: Mark, pinned: boolean): void {
			this.stay();
			if (this.open?.mark === mark) {
				this.open.pinned ||= pinned;
				return;
			}
			this.close();
			const range = (this.win && drawn.get(this.win)?.get(this.view)?.find((p) => p.mark === mark))?.range;
			if (!range) return;
			const el = this.doc.body.createDiv({ cls: "prosefix-table-popover" });
			el.appendChild(popover(mark, this.close));
			// Hovering the popover itself keeps it, so its buttons can be reached.
			el.addEventListener("mouseenter", this.stay);
			el.addEventListener("mouseleave", () => {
				if (!this.open?.pinned) this.close();
			});
			const rect = range.getBoundingClientRect();
			const height = el.offsetHeight;
			const below = rect.bottom + 4 + height <= (this.win?.innerHeight ?? Infinity);
			el.style.setProperty("left", `${Math.round(rect.left)}px`);
			el.style.setProperty("top", `${Math.round(below ? rect.bottom + 4 : rect.top - 4 - height)}px`);
			this.open = { el, mark, pinned };
		}

		private close = (): void => {
			this.stay();
			this.open?.el.remove();
			this.open = null;
		};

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
			// A popover whose mark is no longer drawn has nothing to point at.
			if (this.open && !placed.some((p) => p.mark === this.open?.mark)) this.close();
			const views = drawn.get(this.win) ?? new Map<EditorView, Placed[]>();
			const before = views.get(this.view) ?? [];
			if (placed.length === 0 && before.length === 0) return;
			views.set(this.view, placed);
			drawn.set(this.win, views);
			redraw(this.win);
		}

		destroy(): void {
			this.observer.disconnect();
			this.win?.removeEventListener("pointerdown", this.press, true);
			this.win?.removeEventListener("mousedown", this.swallow, true);
			this.win?.removeEventListener("click", this.swallow, true);
			this.doc.removeEventListener("keydown", this.keydown, true);
			this.doc.removeEventListener("scroll", this.close, true);
			this.close();
			if (!this.win) return;
			if (this.frame) this.win.cancelAnimationFrame(this.frame);
			drawn.get(this.win)?.delete(this.view);
			redraw(this.win);
		}
	});
}
