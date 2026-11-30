// "Review all": every change a run applied, grouped by note, for reading. Each note, and each change, can be undone
// from here, and clicking a change shows it in the note.
import { type App, Modal } from "obsidian";
import type { ChangeUndo } from "../runs/controller";
import type { AppliedChange, Run } from "../runs/model";
import { renderChanges } from "./change-list";
import { count, noteLabel, scopeLabel } from "./labels";

export class ReviewAllModal extends Modal {
	/** What the last click on a change's Undo said, for the changes that weren't undone. */
	private said = new Map<AppliedChange, string>();

	constructor(
		app: App,
		private run: Run,
		private onUndoNote: (path: string) => Promise<void>,
		/** Undoes the change, or redoes it when it is undone. */
		private onFlipChange: (path: string, change: AppliedChange) => Promise<ChangeUndo>,
		private onShowChange: (path: string, change: AppliedChange) => Promise<void>,
		/** Undoes, or redoes, every change in the run alike to this one (alikeIn). */
		private onFlipAlike: (change: AppliedChange) => Promise<ChangeUndo[]>,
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
			const undone = note.changes.filter((c) => c.undone).length;
			const applied = count(note.changes.length - undone, "change", "changes");
			head.createSpan({ cls: "prosefix-faint", text: undone > 0 ? `${applied}, ${undone.toLocaleString()} undone` : applied });
			if (note.hasSnapshot && note.written !== null) {
				const undo = head.createEl("button", { cls: "prosefix-quiet", text: "Undo this note" });
				undo.addEventListener("click", () => {
					undo.disabled = true;
					void this.onUndoNote(note.path).finally(() => this.render());
				});
			}
			renderChanges(group, this.run, note, {
				flip: (change) => this.onFlipChange(note.path, change),
				flipAlike: (change) => this.onFlipAlike(change),
				show: (change) => {
					this.close();
					void this.onShowChange(note.path, change);
				},
				said: this.said,
				redraw: () => this.render(),
			});
		}
	}
}
