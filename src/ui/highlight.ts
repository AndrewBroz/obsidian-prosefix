// Marks a question's words in the note's editor. The mark goes away with the next edit to the note.
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import type { MarkdownView } from "obsidian";

/** A range to mark, or null to clear the mark. */
export const setHighlight = StateEffect.define<{ from: number; to: number } | null>();

const mark = Decoration.mark({ class: "prosefix-highlight" });

export const highlightField = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(value, tr) {
		for (const effect of tr.effects) {
			if (effect.is(setHighlight)) {
				const range = effect.value;
				return range && range.to > range.from ? Decoration.set([mark.range(range.from, range.to)]) : Decoration.none;
			}
		}
		return tr.docChanged ? Decoration.none : value;
	},
	provide: (field) => EditorView.decorations.from(field),
});

/** The CodeMirror view behind an Obsidian editor. Obsidian exposes it as `editor.cm` without typing it. */
export function editorView(view: MarkdownView): EditorView {
	return (view.editor as unknown as { cm: EditorView }).cm;
}

/** Marks `from`–`to` (UTF-16 offsets, which are CodeMirror positions) and scrolls it to the middle of the view. */
export function highlightRange(view: MarkdownView, from: number, to: number): void {
	editorView(view).dispatch({
		effects: [setHighlight.of({ from, to }), EditorView.scrollIntoView(from, { y: "center" })],
	});
}
