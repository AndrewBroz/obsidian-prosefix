// Asks for a run's options before prosefix starts. It opens with the defaults from settings. More options, closed at
// first, holds the per-run choices from the settings' advanced section, and a link to all the settings. With "Don't
// show this again", the choices become the defaults (rememberRunChoices). "Match the note" names the variety prosefix
// finds in the notes, and "Automatic" the guide it will use. prosefix is asked when the dialog opens and each time
// the English variety changes.
import { type App, type DropdownComponent, Modal, Setting } from "obsidian";
import type { English, ModelUse, RunOptions, StyleGuide } from "../prosefix/args";
import type { SettingsReport } from "../prosefix/contract";
import {
	automaticLabel, CHECK_LABELS, CONVENTION_LABELS, ENGLISH_LABELS, ENGLISH_NAME, matchLabel, MODEL_LABELS, runOptions, STYLE_LABELS,
	type Settings,
} from "../settings";
import { fileName } from "./labels";

export class RunDialog extends Modal {
	private options: RunOptions;
	private dontAskAgain = false;
	private ran = false;
	/** The style guide list, whose "Automatic" entry is renamed once prosefix says which guide that is. */
	private styles: DropdownComponent | null = null;
	/** The English variety list, whose "Match the note" entry is renamed once prosefix says which variety the notes are in. */
	private varieties: DropdownComponent | null = null;
	/** Counts the questions to prosefix, so an answer to an older one is dropped. */
	private asked = 0;

	constructor(
		app: App,
		private target: { path: string; isFolder: boolean },
		defaults: Settings,
		private onRun: (options: RunOptions, dontAskAgain: boolean) => void,
		private onCancel: () => void = () => {},
		/** The settings prosefix would use on the notes with these options. Null keeps the plain words. */
		private describe: (options: RunOptions) => Promise<SettingsReport | null> = () => Promise.resolve(null),
		/** Opens the plugin's settings, for the options the dialog doesn't show. */
		private openSettings: () => void = () => {},
	) {
		super(app);
		this.options = runOptions(defaults);
	}

	override onOpen(): void {
		const { path, isFolder } = this.target;
		const name = !isFolder ? fileName(path) : path === "/" ? `${this.app.vault.getName()}/` : `${path}/`;
		this.setTitle(`Fix ${name}`);
		const el = this.contentEl;
		new Setting(el).setName(ENGLISH_NAME).addDropdown((d) => {
			d.addOptions(ENGLISH_LABELS)
				.setValue(this.options.english)
				.onChange((v) => {
					this.options.english = v as English;
					void this.nameAutomatic();
				});
			this.varieties = d;
		});
		new Setting(el).setName("Style guide").addDropdown((d) => {
			d.addOptions(STYLE_LABELS)
				.setValue(this.options.style)
				.onChange((v) => (this.options.style = v as StyleGuide));
			this.styles = d;
		});
		new Setting(el).setName("Language model").addDropdown((d) => d
			.addOptions(MODEL_LABELS)
			.setValue(this.options.model)
			.onChange((v) => (this.options.model = v as ModelUse)));
		this.moreOptions(el);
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

	/** The settings' advanced choices that apply to one run, in a section closed at first. */
	private moreOptions(el: HTMLElement): void {
		const details = el.createEl("details", { cls: "prosefix-more-options" });
		details.createEl("summary", { text: "More options" });
		const options = this.options;
		new Setting(details)
			.setName("Fix capital letters")
			.setDesc("Capitalize the first word of a sentence, and names such as Paris or June.")
			.addToggle((t) => t.setValue(!options.skip.includes("capitals")).onChange((on) => {
				options.skip = on ? options.skip.filter((tier) => tier !== "capitals") : [...options.skip, "capitals"];
			}));
		new Setting(details)
			.setName("Keyboard characters")
			.setDesc("Write quotes, apostrophes and dashes as typed: \" and ', -- and ---.")
			.addToggle((t) => t.setValue(options.keyboardCharacters).onChange((on) => (options.keyboardCharacters = on)));
		for (const [name, c] of Object.entries(CONVENTION_LABELS)) {
			new Setting(details).setName(c.name).setDesc(c.desc).addDropdown((d) => d
				.addOptions(c.options)
				.setValue(options.conventions[name] ?? "")
				.onChange((value) => {
					const { [name]: _, ...rest } = options.conventions;
					options.conventions = value === "" ? rest : { ...rest, [name]: value };
				}));
		}
		// One checkbox per check, in the order prosefix runs them, all on unless skipped.
		new Setting(details).setName("Checks to include").setHeading();
		const list = details.createDiv({ cls: "prosefix-checks" });
		for (const [tier, label] of Object.entries(CHECK_LABELS)) {
			const row = list.createEl("label", { cls: "prosefix-check-option" });
			const box = row.createEl("input", { type: "checkbox" });
			box.checked = !options.skip.includes(tier);
			box.addEventListener("change", () => {
				options.skip = box.checked ? options.skip.filter((t) => t !== tier) : [...options.skip, tier];
			});
			row.appendText(label);
		}
		new Setting(details)
			.setName("All settings")
			.setDesc("Files at once, the model's timeout, where prosefix is, and the defaults.")
			.addButton((b) => b.setButtonText("Open settings").onClick(() => {
				this.close();
				this.openSettings();
			}));
	}

	/**
	 * Asks prosefix which variety "Match the note" finds and which guide "Automatic" means for the notes now, and names
	 * them. Until then they keep their words. With a variety chosen, the notes' own is asked separately.
	 */
	private async nameAutomatic(): Promise<void> {
		const asked = ++this.asked;
		const options = { ...this.options };
		const report = await this.describe(options).catch(() => null);
		if (asked !== this.asked) return;
		rename(this.styles, "", (report && automaticLabel(report)) ?? STYLE_LABELS[""]);
		const found = options.english === "detect" ? report : await this.describe({ ...options, english: "detect" }).catch(() => null);
		if (asked !== this.asked) return;
		rename(this.varieties, "detect", (found && matchLabel(found)) ?? ENGLISH_LABELS.detect);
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

/** Renames a dropdown's entry. Setting the value again makes Obsidian fit the list's width to the new words. */
function rename(dropdown: DropdownComponent | null, value: string, text: string): void {
	const option = dropdown?.selectEl.querySelector<HTMLOptionElement>(`option[value="${value}"]`);
	if (!dropdown || !option) return;
	option.text = text;
	dropdown.setValue(dropdown.getValue());
}
