// "Review all": every change a run applied, grouped by note, for reading. Each note, and each change, can be undone
// from here.
import { type App, Modal } from "obsidian";
import type { ChangeUndo } from "../runs/controller";
import type { AppliedChange, Run } from "../runs/model";
import { count, noteLabel, scopeLabel } from "./labels";

/** prosefix marks changes that came from the user's answers with this `decided_by`. */
const BY_USER = "user";

/** Why a change wasn't undone, by what undoing it did. A change that was undone leaves the list. */
const NOT_UNDONE: Partial<Record<ChangeUndo, string>> = {
	moved: "This part of the note has changed since the run, so this change can't be undone on its own. Edit the note by hand instead.",
	busy: "Your answers to this note are still being applied. Try again in a moment.",
	conflict: "The note changed while this was being undone. Try again.",
	missing: "The note was moved or deleted.",
};

export class ReviewAllModal extends Modal {
	/** What the last click on a change's Undo said, for the changes that weren't undone. */
	private said = new Map<AppliedChange, string>();

	constructor(
		app: App,
		private run: Run,
		private onUndoNote: (path: string) => Promise<void>,
		private onUndoChange: (path: string, change: AppliedChange) => Promise<ChangeUndo>,
	) {
		super(app);
	}

	override onOpen(): void {
		this.modalEl.addClass("prosefix-review-modal");
		this.setTitle(`Changes in ${scopeLabel(this.run, this.app.vault.getName())}`);
		this.render();
	}

	override onClose(): void {
		this.contentEl.empty();
	}

	private render(): void {
		const el = this.contentEl;
		el.empty();
		const notes = this.run.notes.filter((n) => n.changes.length > 0);
		if (notes.length === 0) {
			el.createEl("p", { cls: "prosefix-faint", text: "No changes left to review." });
			return;
		}
		for (const note of notes) {
			const group = el.createDiv({ cls: "prosefix-review-note" });
			const head = group.createDiv({ cls: "prosefix-note-head" });
			head.createDiv({ cls: "prosefix-note-name", text: noteLabel(this.run, note.path) });
			head.createSpan({ cls: "prosefix-faint", text: count(note.changes.length, "change", "changes") });
			if (note.hasSnapshot && note.written !== null) {
				const undo = head.createEl("button", { cls: "prosefix-quiet", text: "Undo this note" });
				undo.addEventListener("click", () => {
					undo.disabled = true;
					void this.onUndoNote(note.path).finally(() => this.render());
				});
			}
			const list = group.createEl("ul", { cls: "prosefix-changes" });
			for (const change of note.changes) {
				const row = list.createEl("li");
				const edit = row.createDiv({ cls: "prosefix-change" });
				edit.createSpan({ cls: "prosefix-faint", text: `Line ${change.line}` });
				// A punctuation or one-letter change shows with the words around it, which are the same on both sides.
				const lead = change.lead ?? "";
				const trail = change.trail ?? "";
				edit.createEl("del", { text: `${lead}${change.before}${trail}` });
				edit.createSpan({ cls: "prosefix-faint", text: "→" });
				edit.createEl("ins", { text: `${lead}${change.after}${trail}` });
				// Runs saved before per-change undo don't know where their changes are.
				if (change.place !== undefined && note.written !== null) {
					const undo = edit.createEl("button", {
						cls: "prosefix-quiet prosefix-change-undo", text: "Undo", attr: { "aria-label": "Undo this change" },
					});
					undo.addEventListener("click", () => {
						undo.disabled = true;
						void this.onUndoChange(note.path, change).then((result) => {
							const message = NOT_UNDONE[result];
							if (message) this.said.set(change, message);
						}).finally(() => this.render());
					});
				}
				const why = row.createDiv({ cls: "prosefix-faint" });
				if (change.decided_by === BY_USER) why.createSpan({ cls: "prosefix-tag", text: "Your answer" });
				if (change.reason) why.appendText(change.reason);
				const said = this.said.get(change);
				if (said) row.createDiv({ cls: "prosefix-change-said", text: said });
			}
		}
	}
}
