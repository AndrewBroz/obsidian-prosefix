// "Review all": every change a run applied, grouped by note, for reading. Each note, and each change, can be undone
// from here, and clicking a change shows it in the note.
import { type App, Modal } from "obsidian";
import type { ChangeUndo } from "../runs/controller";
import { alikeIn, type AppliedChange, type Run } from "../runs/model";
import { alikeButton, alikeSaid, changeText, count, NOT_KEPT, NOT_UNDONE, noteLabel, scopeLabel } from "./labels";

/** prosefix marks changes that came from the user's answers with this `decided_by`. */
const BY_USER = "user";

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
			const list = group.createEl("ul", { cls: "prosefix-changes" });
			for (const change of note.changes) {
				const row = list.createEl("li", { cls: change.undone ? "prosefix-change-undone" : "" });
				// Clicking the change shows it in the note.
				const edit = row.createDiv({
					cls: "prosefix-change prosefix-change-show",
					attr: { role: "button", tabindex: "0", "aria-label": "Show this change in the note" },
				});
				const show = (): void => {
					this.close();
					void this.onShowChange(note.path, change);
				};
				edit.addEventListener("click", show);
				edit.addEventListener("keydown", (event) => {
					if (event.key !== "Enter" && event.key !== " ") return;
					event.preventDefault();
					show();
				});
				edit.createSpan({ cls: "prosefix-faint", text: `Line ${change.line}` });
				const { before, after } = changeText(change);
				edit.createEl("del", { text: before });
				edit.createSpan({ cls: "prosefix-faint", text: "→" });
				edit.createEl("ins", { text: after });
				// Runs saved before per-change undo don't know where their changes are.
				if (change.place !== undefined && note.written !== null) {
					const redo = change.undone ?? false;
					const undo = edit.createEl("button", {
						cls: "prosefix-quiet prosefix-change-undo", text: redo ? "Redo" : "Undo",
						attr: { "aria-label": redo ? "Make this change again" : "Undo this change" },
					});
					// The button is inside the row, whose click shows the change.
					undo.addEventListener("keydown", (event) => event.stopPropagation());
					undo.addEventListener("click", (event) => {
						event.stopPropagation();
						undo.disabled = true;
						this.said.delete(change);
						void this.onFlipChange(note.path, change).then((result) => {
							const message = NOT_UNDONE[result];
							if (message) this.said.set(change, message);
						}).finally(() => this.render());
					});
					const alike = alikeIn(this.run, change).length;
					if (alike > 1) {
						const all = edit.createEl("button", {
							cls: "prosefix-quiet prosefix-change-undo", text: alikeButton(change, alike),
							attr: { "aria-label": `${redo ? "Make" : "Undo"} every change like this one in the run` },
						});
						all.addEventListener("keydown", (event) => event.stopPropagation());
						all.addEventListener("click", (event) => {
							event.stopPropagation();
							all.disabled = true;
							this.said.delete(change);
							void this.onFlipAlike(change).then((results) => {
								this.said.set(change, alikeSaid(!redo, results));
							}).finally(() => this.render());
						});
					}
				}
				const why = row.createDiv({ cls: "prosefix-faint" });
				if (change.undone) why.createSpan({ cls: "prosefix-tag", text: "Undone" });
				if (change.decided_by === BY_USER) why.createSpan({ cls: "prosefix-tag", text: "Your answer" });
				if (change.reason) why.appendText(change.reason);
				if (change.undone && !change.keep) row.createDiv({ cls: "prosefix-change-said", text: NOT_KEPT });
				const said = this.said.get(change);
				if (said) row.createDiv({ cls: "prosefix-change-said", text: said });
			}
		}
	}
}
