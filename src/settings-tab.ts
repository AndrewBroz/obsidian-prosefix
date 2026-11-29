// The settings tab. One list of items serves both renderers: Obsidian 1.13+ reads it through
// getSettingDefinitions(), and older versions get the same items from display() with the classic Setting API.
import {
	type App, debounce, PluginSettingTab, requireApiVersion, Setting, type SettingControl, type SettingDefinitionGroup,
	type SettingDefinitionItem,
} from "obsidian";
import type { AcceptedWords } from "./accepted-words";
import type ProsefixPlugin from "./main";
import { MACOS_ONLY } from "./platform";
import { providerFor } from "./prosefix/providers";
import type { SetupCheck } from "./setup-steps";
import {
	CHECK_LABELS, CONVENTION_LABELS, ENGLISH_LABELS, ENGLISH_NAME, MODEL_LABELS, readControl, STYLE_LABELS, validateControl, writeControl, type ControlKey,
} from "./settings";
import { ModelModal } from "./ui/model-setup";
import { checkSetup, renderStatus } from "./ui/setup";

type Item = NonNullable<SettingDefinitionGroup["items"]>[number];
/** Takes the tab so the language model and status sections can reach the plugin and re-render. */
type Section = (tab: ProsefixSettingTab) => SettingDefinitionGroup;
/**
 * A custom row. It takes only the setting, unlike Obsidian's render callback, so display() can call it before 1.13,
 * which has no SettingGroup. It may return a cleanup.
 */
type Render = (setting: Setting) => void | (() => void);

/** An item for a control in the settings. `validate` comes from the key. */
function control(
	key: ControlKey, name: string, desc: string, spec: { type: SettingControl["type"] } & Record<string, unknown>,
): Item {
	return { name, desc, control: { ...spec, key, validate: (v: unknown) => validateControl(key, v) } as SettingControl };
}

const defaults: Section = () => ({
	type: "group",
	heading: "Defaults",
	items: [
		control("english", ENGLISH_NAME, "Which spelling and conventions to follow: US or UK English.", { type: "dropdown", options: ENGLISH_LABELS }),
		control("style", "Style guide", "The rules for punctuation and capitalization. Automatic uses Chicago for US English and Oxford for UK English.", {
			type: "dropdown", options: STYLE_LABELS,
		}),
		control("model", "Language model", "Whether prosefix may ask a language model about hard cases.", {
			type: "dropdown", options: MODEL_LABELS,
		}),
		control("capitals", "Fix capital letters", "Capitalize the first word of a sentence, and names such as Paris or June. When a word could be a name or an ordinary word, the language model decides, or prosefix asks you.", {
			type: "toggle",
		}),
		control("keyboardCharacters", "Keyboard characters", "Write quotes, apostrophes and dashes as typed on a keyboard: \" and ' instead of curly quotes, -- for an en dash and --- for an em dash. Turn this on if your theme or publishing tool converts them.", {
			type: "toggle",
		}),
		control("showRunDialog", "Ask before each run", "Show the options before prosefix runs.", { type: "toggle" }),
		control("showMarks", "Mark changes in notes", "Highlight the changes from a note's latest run in the note. Point at one to see what it was, or to undo it.", {
			type: "toggle",
		}),
	],
});

const advanced: Section = () => ({
	type: "group",
	heading: "Advanced",
	items: [
		control("jobs", "Files at once", "How many notes prosefix works on at the same time. Leave blank for its default.", {
			type: "text", placeholder: "Default",
		}),
		control("timeout", "Seconds per model request", "How long to wait for the language model. Leave blank for the default.", {
			type: "text", placeholder: "Default",
		}),
		control("prosefixPath", "prosefix location", "Full path to prosefix. Leave blank to find it automatically. Stays on this device.", {
			type: "text", placeholder: "/opt/homebrew/bin/prosefix",
		}),
		control("extraPath", "Extra PATH entries", "Folders to search for prosefix and its tools, separated by colons. Stays on this device.", {
			type: "text", placeholder: "/opt/homebrew/bin",
		}),
		control("extraEnv", "Extra environment variables", "One KEY=value per line, passed to prosefix. The language model's key is set when you choose the model. These values stay on this device.", {
			type: "textarea", rows: 4,
		}),
	],
});

const overrides: Section = () => ({
	type: "group",
	heading: "Style guide overrides",
	items: Object.entries(CONVENTION_LABELS).map(([name, c]) =>
		control(`convention:${name}`, c.name, c.desc, { type: "dropdown", options: c.options })),
});

const checks: Section = () => ({
	type: "group",
	heading: "Checks to include",
	items: Object.entries(CHECK_LABELS).map(([tier, label]) => control(`check:${tier}`, label, "", { type: "toggle" })),
});

/** How long typing in the accepted words pauses before the file is written. */
const SAVE_MS = 500;

/**
 * The vault's accept file in a text box, one entry per line. It is read when the row is drawn. It is written once
 * typing pauses, and at once when the box loses focus.
 */
const acceptedWords: Section = (tab) => {
	const box: Render = (setting) => {
		const error = setting.descEl.createDiv({ cls: "mod-warning" });
		const fail = (e: unknown): void => {
			error.setText(e instanceof Error ? e.message : String(e));
		};
		setting.addTextArea((t) => {
			t.setPlaceholder("Zettelkasten").setDisabled(true);
			t.inputEl.rows = 8;
			t.inputEl.addClass("prosefix-accepted-words");
			let saved = "";
			const save = debounce(() => {
				const text = t.getValue();
				if (text === saved || t.inputEl.disabled) return;
				saved = text;
				error.setText("");
				void tab.words.write(text).catch(fail);
			}, SAVE_MS, true);
			void tab.words.read().then((text) => {
				saved = text;
				t.setValue(text).setDisabled(false);
			}, fail);
			t.onChange(() => save());
			t.inputEl.addEventListener("blur", () => save.run());
		});
	};
	return {
		type: "group",
		heading: "Accepted words",
		items: [{
			name: "Words to leave as they are",
			desc: "One per line. prosefix never changes or flags these words. They are kept in the file that accept_file names in the vault's prosefix settings, so the prosefix command reads them too.",
			render: box,
		}],
	};
};

/** The current model, as "model with Provider", or the URL for an unknown provider. */
function describeModel(check: SetupCheck): string {
	const endpoint = check.doctor?.endpoint;
	if (!endpoint?.found) return check.doctor ? "None chosen." : "Unknown until prosefix runs. See Status below.";
	const provider = providerFor(endpoint.url);
	const where = provider && provider.id !== "other" ? provider.name : endpoint.url;
	return `${endpoint.model ?? "Unknown model"} with ${where}.`;
}

/** A section's only row on other platforms, where it runs nothing. */
function macosOnly(heading: string, name: string): SettingDefinitionGroup {
	const say: Render = (setting) => {
		setting.setDesc(MACOS_ONLY);
	};
	return { type: "group", heading, items: [{ name, render: say }] };
}

const languageModel: Section = (tab) => {
	if (!tab.supported) return macosOnly("Language model", "Current model");
	const current: Render = (setting) => tab.watch((check) => {
		setting.setDesc(check ? describeModel(check) : "Checking…");
	});
	return {
		type: "group",
		heading: "Language model",
		items: [
			{ name: "Current model", render: current },
			{ name: "Change model", desc: "Choose a provider and a model.", action: () => tab.changeModel() },
		],
	};
};

const status: Section = (tab) => {
	if (!tab.supported) return macosOnly("Status", "prosefix and its tools");
	const list: Render = (setting) => {
		setting.addButton((b) => b.setButtonText("Check again").onClick(() => tab.refresh()));
		return tab.watch((check) => {
			if (check) renderStatus(setting.descEl, check);
			else setting.descEl.setText("Checking…");
		});
	};
	return { type: "group", heading: "Status", items: [{ name: "prosefix and its tools", render: list }] };
};

/** In display order. */
const SECTIONS: Section[] = [defaults, overrides, languageModel, status, checks, acceptedWords, advanced];

export class ProsefixSettingTab extends PluginSettingTab {
	/** True from a Change model click until its modal closes. */
	private changingModel = false;
	/** One setup check serves every row while the tab is open. */
	private check: Promise<SetupCheck> | null = null;
	private watchers = new Set<(check: SetupCheck | null) => void>();

	constructor(app: App, private plugin: ProsefixPlugin) {
		super(app, plugin);
	}

	/** The vault's accept file. */
	get words(): AcceptedWords {
		return this.plugin.acceptedWords;
	}

	/** Off macOS the sections that run prosefix say so instead. */
	get supported(): boolean {
		return this.plugin.supported;
	}

	/** Shows the check in a row now and after each refresh. Returns the cleanup that stops it. */
	watch(fill: (check: SetupCheck | null) => void): () => void {
		this.watchers.add(fill);
		this.fill(fill);
		return () => {
			this.watchers.delete(fill);
		};
	}

	/** Checks the setup again and refills every watching row. */
	refresh(): void {
		this.check = null;
		for (const fill of this.watchers) this.fill(fill);
	}

	private fill(fill: (check: SetupCheck | null) => void): void {
		fill(null);
		const check = (this.check ??= checkSetup(this.plugin));
		// A refresh while this check runs makes its result stale.
		void check.then((result) => {
			if (this.check === check && this.watchers.has(fill)) fill(result);
		});
	}

	/**
	 * Opens Change model once the setup check is in. A second click while the check runs or the modal is open does
	 * nothing, so two quick clicks don't open two modals.
	 */
	changeModel(): void {
		if (this.changingModel) return;
		this.changingModel = true;
		void (this.check ??= checkSetup(this.plugin)).then((check) => {
			const endpoint = check.doctor?.endpoint;
			const current = { url: endpoint?.url ?? null, model: endpoint?.model ?? null };
			this.plugin.openModal(new ModelModal(this.app, this.plugin, current, () => this.refresh(), () => {
				this.changingModel = false;
			}));
		});
	}

	override hide(): void {
		this.check = null;
		this.watchers.clear();
		super.hide();
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return SECTIONS.map((section) => section(this));
	}

	getControlValue(key: string): unknown {
		return readControl(this.plugin.settings, this.plugin.local, key as ControlKey);
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		writeControl(this.plugin.settings, this.plugin.local, key as ControlKey, value);
		if (key in this.plugin.local) this.plugin.saveLocal();
		else await this.plugin.saveSettings();
	}

	/** Before Obsidian 1.13, which ignores getSettingDefinitions(). */
	override display(): void {
		if (requireApiVersion("1.13.0")) return;
		const { containerEl } = this;
		containerEl.empty();
		this.watchers.clear();
		for (const section of SECTIONS) {
			const group = section(this);
			if (group.heading) new Setting(containerEl).setName(group.heading).setHeading();
			for (const item of group.items ?? []) {
				if ("control" in item && item.control) this.renderControl(item);
				else if ("render" in item && item.render) this.renderCustom(item.name, item.desc, item.render as Render);
				else if ("action" in item && item.action) this.renderAction(item.name, item.desc, item.action);
			}
		}
	}

	private renderCustom(name: string, desc: string | DocumentFragment | undefined, render: Render): void {
		// The rows' cleanups only stop their watching, which display() and hide() clear for all rows.
		const setting = new Setting(this.containerEl).setName(name);
		if (desc) setting.setDesc(desc);
		render(setting);
	}

	private renderAction(name: string, desc: string | DocumentFragment | undefined, action: (el: HTMLElement, index: number) => void): void {
		const setting = new Setting(this.containerEl).setName(name);
		if (desc) setting.setDesc(desc);
		setting.addButton((b) => b.setButtonText(name).onClick(() => action(b.buttonEl, 0)));
	}

	private renderControl(item: Item & { control: SettingControl }): void {
		const { control } = item;
		const setting = new Setting(this.containerEl).setName(item.name);
		if (item.desc) setting.setDesc(item.desc);
		const key = control.key as ControlKey;
		const current = this.getControlValue(key);
		// Text is checked on blur, so a half-typed value gets no complaint. A valid value is saved as it is typed.
		const error = setting.descEl.createDiv({ cls: "mod-warning" });
		const check = async (value: unknown): Promise<boolean> => {
			const problem = await control.validate?.(value as never);
			error.setText(problem ?? "");
			return !problem;
		};
		const save = async (value: unknown): Promise<void> => {
			if (control.type === "text" || control.type === "textarea") {
				if (validateControl(key, value) === undefined) await this.setControlValue(key, value);
			} else await this.setControlValue(key, value);
		};
		const onBlur = (el: HTMLElement): void => {
			el.addEventListener("blur", () => {
				const value = (el as HTMLInputElement | HTMLTextAreaElement).value;
				void check(value).then((ok) => (ok ? this.setControlValue(key, value) : undefined));
			});
		};
		if (control.type === "toggle") {
			setting.addToggle((t) => t.setValue(current === true).onChange(save));
		} else if (control.type === "dropdown") {
			setting.addDropdown((d) => d.addOptions(control.options).setValue(String(current)).onChange(save));
		} else if (control.type === "textarea") {
			setting.addTextArea((t) => {
				t.setValue(String(current)).onChange(save);
				t.inputEl.rows = control.rows ?? 4;
				onBlur(t.inputEl);
			});
		} else if (control.type === "text") {
			setting.addText((t) => {
				t.setPlaceholder(control.placeholder ?? "").setValue(String(current)).onChange(save);
				onBlur(t.inputEl);
			});
		}
	}
}
