// Asks for a run's options before prosefix starts. It opens with the defaults from settings; the advanced options
// stay in settings. With "Don't show this again", the choices become the defaults (rememberRunChoices).
import { type App, Modal, Setting } from "obsidian";
import type { English, ModelUse, RunOptions, StyleGuide } from "../prosefix/args";
import { ENGLISH_LABELS, ENGLISH_NAME, MODEL_LABELS, runOptions, STYLE_LABELS, type Settings } from "../settings";
import { fileName } from "./labels";

export class RunDialog extends Modal {
	private options: RunOptions;
	private dontAskAgain = false;
	private ran = false;

	constructor(
		app: App,
		private target: { path: string; isFolder: boolean },
		defaults: Settings,
		private onRun: (options: RunOptions, dontAskAgain: boolean) => void,
		private onCancel: () => void = () => {},
	) {
		super(app);
		this.options = runOptions(defaults);
	}

	override onOpen(): void {
		const { path, isFolder } = this.target;
		const name = !isFolder ? fileName(path) : path === "/" ? `${this.app.vault.getName()}/` : `${path}/`;
		this.setTitle(`Fix ${name}`);
		const el = this.contentEl;
		new Setting(el).setName(ENGLISH_NAME).addDropdown((d) => d
			.addOptions(ENGLISH_LABELS)
			.setValue(this.options.english)
			.onChange((v) => (this.options.english = v as English)));
		new Setting(el).setName("Style guide").addDropdown((d) => d
			.addOptions(STYLE_LABELS)
			.setValue(this.options.style)
			.onChange((v) => (this.options.style = v as StyleGuide)));
		new Setting(el).setName("Language model").addDropdown((d) => d
			.addOptions(MODEL_LABELS)
			.setValue(this.options.model)
			.onChange((v) => (this.options.model = v as ModelUse)));
		new Setting(el)
			.setName("Don't show this again")
			.setDesc("These choices become the defaults in settings, and later runs use them without asking. Turn on \"Ask before each run\" there to see this again.")
			.addToggle((t) => t.setValue(false).onChange((v) => (this.dontAskAgain = v)));
		new Setting(el)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((b) => b.setButtonText("Run").setCta().onClick(() => this.run()));
		this.scope.register([], "Enter", (event) => {
			// Enter on a focused button presses that button.
			if ((event.target as Element | null)?.closest("button")) return;
			event.preventDefault();
			this.run();
		});
	}

	/** Brings the dialog forward for a second run request: focus goes to its first control. */
	focusFirst(): void {
		this.contentEl.querySelector<HTMLElement>("select, button")?.focus();
	}

	private run(): void {
		this.ran = true;
		this.close();
		this.onRun(this.options, this.dontAskAgain);
	}

	override onClose(): void {
		this.contentEl.empty();
		if (!this.ran) this.onCancel();
	}
}
