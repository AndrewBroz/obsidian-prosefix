// "Review all": every change a run applied, grouped by note, for reading. Each note can be undone from here.
import { type App, Modal } from "obsidian";
import type { Run } from "../runs/model";
import { count, noteLabel, scopeLabel } from "./labels";

/** prosefix marks changes that came from the user's answers with this `decided_by`. */
const BY_USER = "user";

export class ReviewAllModal extends Modal {
	constructor(app: App, private run: Run, private onUndoNote: (path: string) => Promise<void>) {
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
				edit.createEl("del", { text: change.before });
				edit.createSpan({ cls: "prosefix-faint", text: "→" });
				edit.createEl("ins", { text: change.after });
				const why = row.createDiv({ cls: "prosefix-faint" });
				if (change.decided_by === BY_USER) why.createSpan({ cls: "prosefix-tag", text: "Your answer" });
				if (change.reason) why.appendText(change.reason);
			}
		}
	}
}
