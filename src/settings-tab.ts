// The settings tab. One list of items serves both renderers: Obsidian 1.13+ reads it through
// getSettingDefinitions(), and older versions get the same items from display() with the classic Setting API.
import {
	type App, PluginSettingTab, requireApiVersion, Setting, type SettingControl, type SettingDefinitionGroup,
	type SettingDefinitionItem,
} from "obsidian";
import type ProsefixPlugin from "./main";
import { readControl, validateControl, writeControl, type ControlKey } from "./settings";

type Item = NonNullable<SettingDefinitionGroup["items"]>[number];
/** Takes the tab so Task 6's language model and status sections can reach the plugin and re-render. */
type Section = (tab: ProsefixSettingTab) => SettingDefinitionGroup;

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
		control("english", "English", "Which spelling to use.", {
			type: "dropdown", options: { detect: "Match the note", us: "US", uk: "UK" },
		}),
		control("style", "Style guide", "The rules for punctuation and capitalization.", {
			type: "dropdown",
			options: {
				"": "Use the project's setting", ap: "AP", apa: "APA", oxford: "Oxford", guardian: "Guardian", none: "None",
			},
		}),
		control("model", "Language model", "Whether prosefix may ask a language model about hard cases.", {
			type: "dropdown",
			options: { auto: "Use it", cached: "Only answers it gave before", none: "Don't use it" },
		}),
		control("showRunDialog", "Ask before each run", "Show the options before prosefix runs.", { type: "toggle" }),
	],
});

const advanced: Section = () => ({
	type: "group",
	heading: "Advanced",
	items: [
		control("skip", "Skip checks", "Names of checks to leave out, separated by commas. Leave blank to run them all.", {
			type: "text", placeholder: "typos, commas",
		}),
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

/** In display order. The "Language model" and "Status" sections go between the two. */
const SECTIONS: Section[] = [defaults, advanced];

export class ProsefixSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: ProsefixPlugin) {
		super(app, plugin);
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
		for (const section of SECTIONS) {
			const group = section(this);
			if (group.heading) new Setting(containerEl).setName(group.heading).setHeading();
			for (const item of group.items ?? []) if ("control" in item && item.control) this.renderControl(item);
		}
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
