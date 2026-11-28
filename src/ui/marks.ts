// Marks the changes of a note's newest run in its editor, in live preview and source mode. Hovering a mark shows
// what the text was and why it changed, with buttons to undo the change or hide marks. The marks follow edits, and a
// mark goes away when the user edits its text. Reading view has no marks.
import { StateEffect, StateField, type Extension, type Transaction } from "@codemirror/state";
import {
	Decoration, type DecorationSet, EditorView, hoverTooltip, type Tooltip, WidgetType,
} from "@codemirror/view";
import type { AppliedChange } from "../runs/model";
import { changeText } from "./labels";

/** A change to mark, from `from` to `to` in the editor. A deletion has `from` equal to `to`. */
export interface ChangeMark {
	from: number;
	to: number;
	runId: string;
	path: string;
	change: AppliedChange;
}

/** What the marks' buttons do. The plugin supplies them. */
export interface MarkActions {
	undo(mark: ChangeMark): void;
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
const deletionDecoration = Decoration.widget({ widget: new DeletionWidget(), side: 1 });

function decorations(marks: ChangeMark[]): DecorationSet {
	return Decoration.set(marks.map((m) =>
		m.from === m.to ? deletionDecoration.range(m.from) : markDecoration.range(m.from, m.to)), true);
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

export const marksField = StateField.define<{ marks: ChangeMark[]; deco: DecorationSet }>({
	create: () => ({ marks: [], deco: Decoration.none }),
	update(value, tr) {
		for (const effect of tr.effects) {
			if (effect.is(setMarks)) return { marks: effect.value, deco: decorations(effect.value) };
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
	if (mark.change.reason) dom.createDiv({ cls: "prosefix-faint", text: mark.change.reason });
	const buttons = dom.createDiv({ cls: "prosefix-mark-actions" });
	const button = (text: string, act: (m: ChangeMark) => void): void => {
		buttons.createEl("button", { cls: "prosefix-quiet", text }).addEventListener("click", () => act(mark));
	};
	button("Undo", (m) => actions.undo(m));
	button("Hide", (m) => actions.hide(m));
	button("Hide all in this note", (m) => actions.hideAll(m));
	return dom;
}

/** The marks, with a tooltip on hover. */
export function changeMarks(actions: MarkActions): Extension {
	return [
		marksField,
		hoverTooltip((view, pos): Tooltip | null => {
			const mark = view.state.field(marksField).marks.find((m) => m.from <= pos && pos <= m.to);
			if (!mark) return null;
			return { pos: mark.from, end: mark.to, above: true, create: () => ({ dom: tooltipDom(mark, actions) }) };
		}, { hideOnChange: true }),
	];
}
