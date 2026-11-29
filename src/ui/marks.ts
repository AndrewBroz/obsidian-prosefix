// Marks the changes and flags of a note's newest run in its editor, in live preview and source mode. Hovering a
// change's mark shows what the text was and why it changed, with buttons to undo the change or hide marks. A flag's
// mark looks different, since nothing there was changed: hovering it shows what prosefix flagged, with a button to
// dismiss it. A click on a mark keeps its popover open until a click elsewhere or Escape. The marks follow edits, and
// a mark goes away when the user edits its text. Reading view has no marks.
import { StateEffect, StateField, Transaction, type Extension } from "@codemirror/state";
import {
	closeHoverTooltips, Decoration, type DecorationSet, EditorView, hoverTooltip, showTooltip, type Tooltip,
	ViewPlugin, WidgetType,
} from "@codemirror/view";
import type { AppliedChange, Flag } from "../runs/model";
import { alikeButton, changeText, FLAG_HINT, FLAG_TAG, HIDE_NOTE_MARKS } from "./labels";
import { tableMarkAt, tableMarks } from "./table-marks";

/** A change to mark, from `from` to `to` in the editor. A deletion has `from` equal to `to`. */
export interface ChangeMark {
	kind: "change";
	from: number;
	to: number;
	runId: string;
	path: string;
	change: AppliedChange;
	/** The change's state when the mark was made. The change object changes in place, so it is kept here. */
	undone: boolean;
}

/** A flag to mark over the words it is about. `index` is its place in the note's `notes`. */
export interface FlagMark {
	kind: "flag";
	from: number;
	to: number;
	runId: string;
	path: string;
	index: number;
	flag: Flag;
}

export type Mark = ChangeMark | FlagMark;

/** What the marks' buttons do. The plugin supplies them. */
export interface MarkActions {
	undo(mark: ChangeMark): void;
	redo(mark: ChangeMark): void;
	/** How many changes in the run are alike to the mark's (alikeIn), the mark's own among them. */
	alike(mark: ChangeMark): number;
	/** Undoes, or redoes, every change alike to the mark's. */
	flipAlike(mark: ChangeMark): void;
	dismiss(mark: FlagMark): void;
	hide(mark: Mark): void;
	hideAll(mark: Mark): void;
}

/** What a mark is about: its change or its flag. Both change in place, so a refresh's new mark has the same one. */
function subject(mark: Mark): AppliedChange | Flag {
	return mark.kind === "change" ? mark.change : mark.flag;
}

/** Replaces the editor's marks. */
export const setMarks = StateEffect.define<Mark[]>();

/** Where a deletion was: the text is gone, so a thin bar stands in for it. */
class DeletionWidget extends WidgetType {
	override eq(): boolean {
		return true;
	}

	toDOM(): HTMLElement {
		return createSpan({ cls: "prosefix-change-mark-deleted" });
	}
}

/** The question mark after a flag's words: nothing was changed there, but something may need a look. */
class FlagBadge extends WidgetType {
	override eq(): boolean {
		return true;
	}

	toDOM(): HTMLElement {
		return createSpan({ cls: "prosefix-flag-badge", text: "?", attr: { "aria-label": FLAG_TAG } });
	}
}

const markDecoration = Decoration.mark({ class: "prosefix-change-mark" });
/** An undone change's text: the original words, marked faintly so the change can be found and redone. */
const undoneDecoration = Decoration.mark({ class: "prosefix-change-mark prosefix-change-mark-undone" });
const deletionDecoration = Decoration.widget({ widget: new DeletionWidget(), side: 1 });
const flagDecoration = Decoration.mark({ class: "prosefix-flag-mark" });
const badgeDecoration = Decoration.widget({ widget: new FlagBadge(), side: 1 });

function decorations(marks: Mark[]): DecorationSet {
	return Decoration.set(marks.flatMap((m) => {
		if (m.kind === "flag") return [flagDecoration.range(m.from, m.to), badgeDecoration.range(m.to)];
		if (m.from === m.to) return [deletionDecoration.range(m.from)];
		return [(m.undone ? undoneDecoration : markDecoration).range(m.from, m.to)];
	}), true);
}

/**
 * The marks after an edit: each moves with the text, and one whose text the edit touched is dropped. Typing right
 * before or after a mark leaves it; typing where a deletion was drops that one. An edit that changes only spaces, tabs
 * and hyphens is padding: Obsidian pads a table's columns and its delimiter row whenever a cell is edited, rewriting the
 * whole table. A mark in it keeps its place among the other characters, if its own text is unchanged.
 */
export function mapMarks<T extends { from: number; to: number }>(marks: T[], tr: Transaction): T[] {
	const spacing: Array<{ fromA: number; toA: number; fromB: number; before: string; after: string }> = [];
	const edits: Array<{ fromA: number; toA: number }> = [];
	tr.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
		const before = tr.startState.doc.sliceString(fromA, toA);
		const after = inserted.toString();
		if (unpadded(before) === unpadded(after)) spacing.push({ fromA, toA, fromB, before, after });
		else edits.push({ fromA, toA });
	});
	const map = (pos: number, start: boolean): number => {
		const c = spacing.find((s) => s.fromA <= pos && pos <= s.toA);
		return c ? c.fromB + sameSpot(c.before, c.after, pos - c.fromA, start) : tr.changes.mapPos(pos, start ? 1 : -1);
	};
	return marks.flatMap((m) => {
		const touched = edits.some(({ fromA, toA }) =>
			m.from === m.to ? fromA <= m.from && m.from <= toA : fromA < m.to && m.from < toA);
		if (touched) return [];
		const from = map(m.from, true);
		const to = Math.max(from, map(m.to, false));
		// Spaces or hyphens typed inside a mark's words change them.
		if (tr.newDoc.sliceString(from, to) !== tr.startState.doc.sliceString(m.from, m.to)) return [];
		return [{ ...m, from, to }];
	});
}

/** Padding: what Obsidian adds when it lines up a table's columns. */
const PADDING = /[ \t-]/;

function unpadded(text: string): string {
	return text.replace(new RegExp(PADDING, "g"), "");
}

/**
 * Where `offset` in `before` is in `after`, which differs from it only in padding: past the same number of other
 * characters. A mark's start goes past the padding that follows, so it stays on its first word; its end stays right
 * after its last.
 */
function sameSpot(before: string, after: string, offset: number, start: boolean): number {
	let words = unpadded(before.slice(0, offset)).length;
	let i = 0;
	for (; i < after.length && words > 0; i++) if (!PADDING.test(after[i] ?? "")) words--;
	if (start) while (i < after.length && PADDING.test(after[i] ?? "")) i++;
	return i;
}

/** Whether two lists mark the same changes and flags in the same places and states. */
function sameMarks(a: Mark[], b: Mark[]): boolean {
	return a.length === b.length && a.every((m, i) => {
		const n = b[i];
		return n !== undefined && m.from === n.from && m.to === n.to && subject(m) === subject(n) &&
			(m.kind === "change" && n.kind === "change" ? m.undone === n.undone : m.kind === n.kind);
	});
}

export const marksField = StateField.define<{ marks: Mark[]; deco: DecorationSet }>({
	create: () => ({ marks: [], deco: Decoration.none }),
	update(value, tr) {
		for (const effect of tr.effects) {
			if (!effect.is(setMarks)) continue;
			// The same marks again keep their elements, so a refresh doesn't end a hover over one.
			if (sameMarks(effect.value, value.marks)) return value;
			return { marks: effect.value, deco: decorations(effect.value) };
		}
		if (!tr.docChanged || value.marks.length === 0) return value;
		const marks = mapMarks(value.marks, tr);
		return { marks, deco: decorations(marks) };
	},
	provide: (field) => EditorView.decorations.from(field, (value) => value.deco),
});

function tooltipDom(mark: Mark, actions: MarkActions): HTMLElement {
	const dom = createDiv({ cls: "prosefix-mark-tooltip" });
	const buttons = (): HTMLElement => dom.createDiv({ cls: "prosefix-mark-actions" });
	const button = (row: HTMLElement, text: string, act: () => void): void => {
		row.createEl("button", { cls: "prosefix-quiet", text }).addEventListener("click", act);
	};
	if (mark.kind === "flag") {
		const what = dom.createDiv();
		what.createSpan({ cls: "prosefix-tag prosefix-flag-tag", text: FLAG_TAG });
		what.appendText(mark.flag.message);
		dom.createDiv({ cls: "prosefix-faint", text: FLAG_HINT });
		const row = buttons();
		button(row, "Dismiss", () => actions.dismiss(mark));
		button(row, "Hide", () => actions.hide(mark));
		button(row, HIDE_NOTE_MARKS, () => actions.hideAll(mark));
		return dom;
	}
	const edit = dom.createDiv({ cls: "prosefix-change" });
	const { before, after } = changeText(mark.change);
	edit.createEl("del", { text: before });
	edit.createSpan({ cls: "prosefix-faint", text: "→" });
	edit.createEl("ins", { text: after });
	const why = dom.createDiv({ cls: "prosefix-faint" });
	if (mark.change.undone) why.createSpan({ cls: "prosefix-tag", text: "Undone" });
	if (mark.change.reason) why.appendText(mark.change.reason);
	const row = buttons();
	if (mark.change.undone) button(row, "Redo", () => actions.redo(mark));
	else button(row, "Undo", () => actions.undo(mark));
	const alike = actions.alike(mark);
	if (alike > 1) button(row, alikeButton(mark.change, alike), () => actions.flipAlike(mark));
	button(row, "Hide", () => actions.hide(mark));
	button(row, HIDE_NOTE_MARKS, () => actions.hideAll(mark));
	return dom;
}

/** The mark at a position in the editor, if any. A change's mark wins over a flag's around it. */
function markAt(marks: Mark[], pos: number): Mark | undefined {
	const at = (m: Mark): boolean => m.from <= pos && pos <= m.to;
	return marks.find((m) => m.kind === "change" && at(m)) ?? marks.find(at);
}

/** Pins a mark's popover open, by its change or flag, or closes the pinned one with null. */
export const pinMark = StateEffect.define<AppliedChange | Flag | null>();

/**
 * The change or flag whose popover a click pinned open. It is kept, not its mark. Undo and Redo rewrite the note,
 * which drops a change's mark until the next refresh marks the change again, and the popover comes back with it. It
 * closes when its mark is hidden, when the user edits the note while it has no mark, and for a flag, when a refresh
 * leaves it out, as after Dismiss.
 */
export const pinnedField = StateField.define<AppliedChange | Flag | null>({
	create: () => null,
	update(value, tr) {
		for (const effect of tr.effects) if (effect.is(pinMark)) value = effect.value;
		if (!value) return value;
		if (value.hidden) return null;
		if (tr.state.field(marksField).marks.some((m) => subject(m) === value)) return value;
		// The plugin's own writes carry no user event; typing and pasting do.
		if (tr.annotation(Transaction.userEvent) !== undefined) return null;
		const isFlag = !("after" in value);
		return isFlag && tr.effects.some((e) => e.is(setMarks)) ? null : value;
	},
});

/** Pins a mark's popover on a click on the mark, and closes it on a click anywhere else or Escape. */
const pinOnClick = ViewPlugin.fromClass(class {
	private doc: Document;

	constructor(private view: EditorView) {
		this.doc = view.dom.ownerDocument;
		// The capture phase sees clicks that other handlers stop, so any click outside closes the popover.
		this.doc.addEventListener("mousedown", this.mousedown, true);
		this.doc.addEventListener("keydown", this.keydown, true);
	}

	private mousedown = (event: MouseEvent): void => {
		// Mouse events target nodes.
		const target = event.target as Node | null;
		if (!target) return;
		const element = target.instanceOf(Element) ? target : target.parentElement;
		// The popover's own buttons work as usual.
		if (element?.closest(".prosefix-mark-tooltip")) return;
		const view = this.view;
		const pinned = view.state.field(pinnedField);
		// A table's marks have their own popover (table-marks.ts).
		if (element?.closest(".prosefix-table-popover") || tableMarkAt(view, event.clientX, event.clientY)) {
			if (pinned) view.dispatch({ effects: pinMark.of(null) });
			return;
		}
		const pos = view.contentDOM.contains(target) ? view.posAtCoords({ x: event.clientX, y: event.clientY }) : null;
		const mark = pos === null ? undefined : markAt(view.state.field(marksField).marks, pos);
		if (mark && event.button === 0) view.dispatch({ effects: [pinMark.of(subject(mark)), closeHoverTooltips] });
		else if (pinned) view.dispatch({ effects: pinMark.of(null) });
	};

	private keydown = (event: KeyboardEvent): void => {
		if (event.key === "Escape" && this.view.state.field(pinnedField)) this.view.dispatch({ effects: pinMark.of(null) });
	};

	destroy(): void {
		this.doc.removeEventListener("mousedown", this.mousedown, true);
		this.doc.removeEventListener("keydown", this.keydown, true);
	}
});

/** The marks, with a popover on hover, and one pinned by a click. */
export function changeMarks(actions: MarkActions): Extension {
	const tooltip = (mark: Mark): Tooltip => ({
		pos: mark.from, end: mark.to, above: true, create: () => ({ dom: tooltipDom(mark, actions) }),
	});
	return [
		marksField,
		pinnedField,
		showTooltip.compute([marksField, pinnedField], (state) => {
			const pinned = state.field(pinnedField);
			const mark = pinned && state.field(marksField).marks.find((m) => subject(m) === pinned);
			return mark ? tooltip(mark) : null;
		}),
		hoverTooltip((view, pos): Tooltip | null => {
			const mark = markAt(view.state.field(marksField).marks, pos);
			// A pinned mark already shows its popover.
			if (!mark || subject(mark) === view.state.field(pinnedField)) return null;
			return tooltip(mark);
		}, { hideOnChange: true }),
		pinOnClick,
		tableMarks((view) => view.state.field(marksField).marks, (mark, close) => {
			const dom = tooltipDom(mark, actions);
			// A button's action rewrites the note, which redraws the marks: the popover's mark may be gone.
			dom.addEventListener("click", (event) => {
				if ((event.target as Element | null)?.closest("button")) close();
			});
			return dom;
		}),
	];
}
