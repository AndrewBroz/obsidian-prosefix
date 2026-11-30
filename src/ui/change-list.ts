// A note's applied changes as a list, for Review all and for the note's Changes in the panel. Clicking a change shows
// it in the note. Each change can be undone or redone, alone or with every change like it in the run.
import type { ChangeUndo } from "../runs/controller";
import { alikeIn, type AppliedChange, type NoteState, type Run } from "../runs/model";
import { alikeButton, alikeSaid, changeText, NOT_KEPT, NOT_UNDONE } from "./labels";

/** prosefix marks changes that came from the user's answers with this `decided_by`. */
const BY_USER = "user";

export interface ChangeListActions {
	/** Undoes the change, or redoes it when it is undone. */
	flip: (change: AppliedChange) => Promise<ChangeUndo>;
	/** Undoes, or redoes, every change in the run alike to this one (alikeIn). */
	flipAlike: (change: AppliedChange) => Promise<ChangeUndo[]>;
	show: (change: AppliedChange) => void;
	/** What the last click on a change's buttons said, kept across redraws. */
	said: Map<AppliedChange, string>;
	/** Draws the list again once a flip has finished. */
	redraw: () => void;
}

/** Undo and Redo buttons sit inside a row whose click shows the change, so their own clicks and keys stop there. */
function inner(button: HTMLButtonElement, act: () => void): void {
	button.addEventListener("keydown", (event) => event.stopPropagation());
	button.addEventListener("click", (event) => {
		event.stopPropagation();
		button.disabled = true;
		act();
	});
}

export function renderChanges(parent: HTMLElement, run: Run, note: NoteState, actions: ChangeListActions): void {
	const list = parent.createEl("ul", { cls: "prosefix-changes" });
	for (const change of note.changes) {
		const row = list.createEl("li", { cls: change.undone ? "prosefix-change-undone" : "" });
		const edit = row.createDiv({
			cls: "prosefix-change prosefix-change-show",
			attr: { role: "button", tabindex: "0", "aria-label": "Show this change in the note" },
		});
		edit.addEventListener("click", () => actions.show(change));
		edit.addEventListener("keydown", (event) => {
			if (event.key !== "Enter" && event.key !== " ") return;
			event.preventDefault();
			actions.show(change);
		});
		edit.createSpan({ cls: "prosefix-faint", text: `Line ${change.line}` });
		const { before, after } = changeText(change);
		edit.createEl("del", { text: before });
		edit.createSpan({ cls: "prosefix-faint", text: "→" });
		edit.createEl("ins", { text: after });
		// Runs saved before per-change undo don't know where their changes are.
		if (change.place !== undefined && note.written !== null) {
			const redo = change.undone ?? false;
			inner(edit.createEl("button", {
				cls: "prosefix-quiet prosefix-change-undo", text: redo ? "Redo" : "Undo",
				attr: { "aria-label": redo ? "Make this change again" : "Undo this change" },
			}), () => {
				actions.said.delete(change);
				void actions.flip(change).then((result) => {
					const message = NOT_UNDONE[result];
					if (message) actions.said.set(change, message);
				}).finally(actions.redraw);
			});
			const alike = alikeIn(run, change).length;
			if (alike > 1) {
				inner(edit.createEl("button", {
					cls: "prosefix-quiet prosefix-change-undo", text: alikeButton(change, alike),
					attr: { "aria-label": `${redo ? "Make" : "Undo"} every change like this one in the run` },
				}), () => {
					actions.said.delete(change);
					void actions.flipAlike(change).then((results) => {
						actions.said.set(change, alikeSaid(!redo, results));
					}).finally(actions.redraw);
				});
			}
		}
		const why = row.createDiv({ cls: "prosefix-faint" });
		if (change.undone) why.createSpan({ cls: "prosefix-tag", text: "Undone" });
		if (change.decided_by === BY_USER) why.createSpan({ cls: "prosefix-tag", text: "Your answer" });
		if (change.reason) why.appendText(change.reason);
		if (change.undone && !change.keep) row.createDiv({ cls: "prosefix-change-said", text: NOT_KEPT });
		const said = actions.said.get(change);
		if (said) row.createDiv({ cls: "prosefix-change-said", text: said });
	}
}
