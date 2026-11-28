// Asks for a run's options before prosefix starts. It opens with the defaults from settings; the advanced options
// stay in settings. With "Don't show this again", the choices become the defaults (rememberRunChoices). "Automatic"
// names the guide prosefix will use, asked when the dialog opens and each time the English variety changes.
import { type App, Modal, Setting } from "obsidian";
import type { English, ModelUse, RunOptions, StyleGuide } from "../prosefix/args";
import { ENGLISH_LABELS, ENGLISH_NAME, MODEL_LABELS, runOptions, STYLE_LABELS, type Settings } from "../settings";
import { fileName } from "./labels";

export class RunDialog extends Modal {
	private options: RunOptions;
	private dontAskAgain = false;
	private ran = false;
	/** The style guide list's "Automatic" entry, renamed once prosefix says which guide that is. */
	private automatic: HTMLOptionElement | null = null;
	/** Counts the questions to prosefix, so an answer to an older one is dropped. */
	private asked = 0;

	constructor(
		app: App,
		private target: { path: string; isFolder: boolean },
		defaults: Settings,
		private onRun: (options: RunOptions, dontAskAgain: boolean) => void,
		private onCancel: () => void = () => {},
		/** The words for "Automatic" with these options, from prosefix. Null keeps the plain words. */
		private automaticLabel: (options: RunOptions) => Promise<string | null> = () => Promise.resolve(null),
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
			.onChange((v) => {
				this.options.english = v as English;
				void this.nameAutomatic();
			}));
		new Setting(el).setName("Style guide").addDropdown((d) => {
			d.addOptions(STYLE_LABELS)
				.setValue(this.options.style)
				.onChange((v) => (this.options.style = v as StyleGuide));
			this.automatic = d.selectEl.querySelector<HTMLOptionElement>('option[value=""]');
		});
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
		void this.nameAutomatic();
	}

	/** Asks prosefix which guide "Automatic" means for the notes now, and names it. Until then it keeps its words. */
	private async nameAutomatic(): Promise<void> {
		const asked = ++this.asked;
		const label = await this.automaticLabel({ ...this.options }).catch(() => null);
		if (asked !== this.asked || !this.automatic) return;
		this.automatic.text = label ?? STYLE_LABELS[""];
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
