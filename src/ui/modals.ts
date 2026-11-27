// The panel's small dialogs: writing an answer by hand, undoing notes edited since the run, and choosing a folder.
import { type App, FuzzySuggestModal, Modal, Setting, type TFolder } from "obsidian";

/** "Edit…" on a card: the user's own text for the marked words. */
export class EditChoiceModal extends Modal {
	constructor(app: App, private initial: string, private onSubmit: (text: string) => void) {
		super(app);
	}

	override onOpen(): void {
		this.setTitle("Write it your way");
		this.contentEl.createEl("p", { cls: "prosefix-faint", text: "Your text replaces the marked words." });
		const input = this.contentEl.createEl("input", { type: "text", cls: "prosefix-edit-input", value: this.initial });
		const submit = (): void => {
			if (input.value === "") return;
			this.close();
			this.onSubmit(input.value);
		};
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter" && !event.isComposing) {
				event.preventDefault();
				submit();
			}
		});
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((b) => b.setButtonText("Use this text").setCta().onClick(submit));
		input.select();
	}

	override onClose(): void {
		this.contentEl.empty();
	}
}

/** Lists notes edited since the run, and asks whether to restore them anyway. Closing it skips them. */
export class UndoConflictModal extends Modal {
	private chosen = false;

	constructor(app: App, private paths: string[], private onChoose: (force: boolean) => void) {
		super(app);
	}

	override onOpen(): void {
		const many = this.paths.length > 1;
		this.setTitle(many ? "These notes changed after the run" : "This note changed after the run");
		this.contentEl.createEl("p", {
			text: many
				? "They were edited after prosefix changed them, so they were left alone. Restoring them now also undoes those edits."
				: "It was edited after prosefix changed it, so it was left alone. Restoring it now also undoes those edits.",
		});
		const list = this.contentEl.createEl("ul", { cls: "prosefix-conflicts" });
		for (const path of this.paths) list.createEl("li", { text: path });
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText(many ? "Skip these notes" : "Skip this note").onClick(() => this.close()))
			// mod-warning is setWarning's class. Its replacement, setDestructive, needs Obsidian 1.13.
			.addButton((b) => b.setButtonText("Restore anyway").setClass("mod-warning").onClick(() => {
				this.chosen = true;
				this.close();
				this.onChoose(true);
			}));
	}

	override onClose(): void {
		this.contentEl.empty();
		if (!this.chosen) this.onChoose(false);
	}
}

/** Picks a folder of the vault by name. The root folder shows as the vault's name. */
export class FolderSuggestModal extends FuzzySuggestModal<TFolder> {
	constructor(app: App, private onChoose: (folder: TFolder) => void) {
		super(app);
		this.setPlaceholder("Choose a folder to fix");
	}

	getItems(): TFolder[] {
		return this.app.vault.getAllFolders(true);
	}

	getItemText(folder: TFolder): string {
		return folder.isRoot() ? `${this.app.vault.getName()} (all notes)` : folder.path;
	}

	onChooseItem(folder: TFolder): void {
		this.onChoose(folder);
	}
}
