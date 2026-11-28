// Marks the changes of a note's newest run in its editor, in live preview and source mode. Hovering a mark shows
// what the text was and why it changed, with buttons to undo the change or hide marks. A click on a mark keeps that
// popover open until a click elsewhere or Escape. The marks follow edits, and a mark goes away when the user edits
// its text. Reading view has no marks.
import { StateEffect, StateField, Transaction, type Extension } from "@codemirror/state";
import {
	closeHoverTooltips, Decoration, type DecorationSet, EditorView, hoverTooltip, showTooltip, type Tooltip,
	ViewPlugin, WidgetType,
} from "@codemirror/view";
import type { AppliedChange } from "../runs/model";
import { changeText, HIDE_NOTE_MARKS } from "./labels";

/** A change to mark, from `from` to `to` in the editor. A deletion has `from` equal to `to`. */
export interface ChangeMark {
	from: number;
	to: number;
	runId: string;
	path: string;
	change: AppliedChange;
	/** The change's state when the mark was made. The change object changes in place, so it is kept here. */
	undone: boolean;
}

/** What the marks' buttons do. The plugin supplies them. */
export interface MarkActions {
	undo(mark: ChangeMark): void;
	redo(mark: ChangeMark): void;
	hide(mark: ChangeMark): void;
	hideAll(mark: ChangeMark): void;
}

/** Replaces the editor's marks. */
export const setMarks = StateEffect.define<ChangeMark[]>();

/** Where a deletion was: the text is gone, so a thin bar stands in for it. */
class DeletionWidget extends WidgetType {
	override eq(): boolean {
		return true;
	}

	toDOM(): HTMLElement {
		return createSpan({ cls: "prosefix-change-mark-deleted" });
	}
}

const markDecoration = Decoration.mark({ class: "prosefix-change-mark" });
/** An undone change's text: the original words, marked faintly so the change can be found and redone. */
const undoneDecoration = Decoration.mark({ class: "prosefix-change-mark prosefix-change-mark-undone" });
const deletionDecoration = Decoration.widget({ widget: new DeletionWidget(), side: 1 });

function decorations(marks: ChangeMark[]): DecorationSet {
	return Decoration.set(marks.map((m) => {
		if (m.from === m.to) return deletionDecoration.range(m.from);
		return (m.undone ? undoneDecoration : markDecoration).range(m.from, m.to);
	}), true);
}

/**
 * The marks after an edit: each moves with the text, and one whose text the edit touched is dropped. Typing right
 * before or after a mark leaves it; typing where a deletion was drops that one.
 */
export function mapMarks(marks: ChangeMark[], tr: Transaction): ChangeMark[] {
	return marks.flatMap((m) => {
		let touched = false;
		tr.changes.iterChangedRanges((fromA, toA) => {
			if (m.from === m.to ? fromA <= m.from && m.from <= toA : fromA < m.to && m.from < toA) touched = true;
		});
		if (touched) return [];
		const from = tr.changes.mapPos(m.from, 1);
		return [{ ...m, from, to: Math.max(from, tr.changes.mapPos(m.to, -1)) }];
	});
}

/** Whether two lists mark the same changes in the same places and states. */
function sameMarks(a: ChangeMark[], b: ChangeMark[]): boolean {
	return a.length === b.length && a.every((m, i) => {
		const n = b[i];
		return n !== undefined && m.from === n.from && m.to === n.to && m.change === n.change && m.undone === n.undone;
	});
}

export const marksField = StateField.define<{ marks: ChangeMark[]; deco: DecorationSet }>({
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

function tooltipDom(mark: ChangeMark, actions: MarkActions): HTMLElement {
	const dom = createDiv({ cls: "prosefix-mark-tooltip" });
	const edit = dom.createDiv({ cls: "prosefix-change" });
	const { before, after } = changeText(mark.change);
	edit.createEl("del", { text: before });
	edit.createSpan({ cls: "prosefix-faint", text: "→" });
	edit.createEl("ins", { text: after });
	const why = dom.createDiv({ cls: "prosefix-faint" });
	if (mark.change.undone) why.createSpan({ cls: "prosefix-tag", text: "Undone" });
	if (mark.change.reason) why.appendText(mark.change.reason);
	const buttons = dom.createDiv({ cls: "prosefix-mark-actions" });
	const button = (text: string, act: (m: ChangeMark) => void): void => {
		buttons.createEl("button", { cls: "prosefix-quiet", text }).addEventListener("click", () => act(mark));
	};
	if (mark.change.undone) button("Redo", (m) => actions.redo(m));
	else button("Undo", (m) => actions.undo(m));
	button("Hide", (m) => actions.hide(m));
	button(HIDE_NOTE_MARKS, (m) => actions.hideAll(m));
	return dom;
}

/** The mark at a position in the editor, if any. */
function markAt(marks: ChangeMark[], pos: number): ChangeMark | undefined {
	return marks.find((m) => m.from <= pos && pos <= m.to);
}

/** Pins a change's popover open, or closes the pinned one with null. */
export const pinMark = StateEffect.define<AppliedChange | null>();

/**
 * The change whose popover a click pinned open. The change, not its mark, is kept. Undo and Redo rewrite the note,
 * which drops the mark until the next refresh marks the change again, and the popover comes back with it. It closes
 * when the change is hidden, or when the user edits the note while the change has no mark.
 */
export const pinnedField = StateField.define<AppliedChange | null>({
	create: () => null,
	update(value, tr) {
		for (const effect of tr.effects) if (effect.is(pinMark)) value = effect.value;
		if (!value) return value;
		if (value.hidden) return null;
		const marked = tr.state.field(marksField).marks.some((m) => m.change === value);
		// The plugin's own writes carry no user event; typing and pasting do.
		return marked || tr.annotation(Transaction.userEvent) === undefined ? value : null;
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
		const pos = view.contentDOM.contains(target) ? view.posAtCoords({ x: event.clientX, y: event.clientY }) : null;
		const mark = pos === null ? undefined : markAt(view.state.field(marksField).marks, pos);
		if (mark && event.button === 0) view.dispatch({ effects: [pinMark.of(mark.change), closeHoverTooltips] });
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
	const tooltip = (mark: ChangeMark): Tooltip => ({
		pos: mark.from, end: mark.to, above: true, create: () => ({ dom: tooltipDom(mark, actions) }),
	});
	return [
		marksField,
		pinnedField,
		showTooltip.compute([marksField, pinnedField], (state) => {
			const change = state.field(pinnedField);
			const mark = change && state.field(marksField).marks.find((m) => m.change === change);
			return mark ? tooltip(mark) : null;
		}),
		hoverTooltip((view, pos): Tooltip | null => {
			const mark = markAt(view.state.field(marksField).marks, pos);
			// A pinned mark already shows its popover.
			if (!mark || mark.change === view.state.field(pinnedField)) return null;
			return tooltip(mark);
		}, { hideOnChange: true }),
		pinOnClick,
	];
}
