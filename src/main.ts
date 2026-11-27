import { homedir } from "node:os";
import { delimiter } from "node:path";
import { Notice, normalizePath, Platform, Plugin, type WorkspaceLeaf } from "obsidian";
import { MACOS_ONLY } from "./platform";
import { Prosefix, ProsefixError } from "./prosefix/cli";
import { buildEnv, findExecutable, MAC_DIRS, parseEnvLines, searchPath } from "./prosefix/locate";
import { ObsidianNoteIO } from "./runs/obsidian-io";
import { RunController } from "./runs/controller";
import { RunStore } from "./runs/store";
import {
	DEFAULT_SETTINGS, loadLocal, mergeSettings, runOptions, saveLocal, type LocalSettings, type Settings,
} from "./settings";
import { ProsefixSettingTab } from "./settings-tab";
import { highlightField } from "./ui/highlight";
import { ProsefixView, VIEW_TYPE } from "./ui/panel";

export { VIEW_TYPE };

export default class ProsefixPlugin extends Plugin {
	settings: Settings = { ...DEFAULT_SETTINGS, skip: [] };
	local: LocalSettings = { prosefixPath: "", extraPath: "", extraEnv: "" };
	/** Only macOS is supported for now. */
	supported = Platform.isMacOS;
	controller!: RunController;

	override async onload(): Promise<void> {
		this.settings = mergeSettings(await this.loadData());
		this.local = loadLocal(this.app);
		this.addSettingTab(new ProsefixSettingTab(this.app, this));

		const dir = normalizePath(`${this.app.vault.configDir}/plugins/${this.manifest.id}/runs`);
		this.controller = new RunController({
			io: new ObsidianNoteIO(this.app),
			store: new RunStore(this.app.vault.adapter, dir),
			prosefix: () => this.prosefix(),
		});
		// The panel says so itself on other platforms, so it is registered everywhere.
		this.registerView(VIEW_TYPE, (leaf) => new ProsefixView(leaf, this));
		this.registerEditorExtension(highlightField);
		if (!this.supported) {
			new Notice(MACOS_ONLY);
			return;
		}
		await this.controller.load();
	}

	override onunload(): void {
		this.controller.destroy();
	}

	/** For commands: true when they may run. Elsewhere it shows why they can't. */
	guard(): boolean {
		if (!this.supported) new Notice(MACOS_ONLY);
		return this.supported;
	}

	saveSettings(): Promise<void> {
		return this.saveData(this.settings);
	}

	saveLocal(): void {
		saveLocal(this.app, this.local);
	}

	/** The folders searched for prosefix and its tools. */
	private extraPath(): string[] {
		return this.local.extraPath.split(delimiter).map((p) => p.trim()).filter(Boolean);
	}

	env(): NodeJS.ProcessEnv {
		return buildEnv(process.env, this.extraPath(), parseEnvLines(this.local.extraEnv), homedir());
	}

	/** Looks every time: setup polls this, so a missing prosefix must not be remembered. */
	async prosefix(): Promise<Prosefix> {
		const env = this.env();
		const exe = await findExecutable(
			"prosefix", searchPath(process.env, this.extraPath(), homedir()), this.local.prosefixPath || undefined,
		);
		if (!exe && this.local.prosefixPath) {
			throw new ProsefixError("bad-location", "Nothing at the prosefix location set under Advanced.", this.local.prosefixPath);
		}
		if (!exe) throw new ProsefixError("not-found", "prosefix was not found.");
		return new Prosefix(exe, env);
	}

	async findBrew(): Promise<string | null> {
		return findExecutable("brew", MAC_DIRS);
	}

	/** Shows the panel, opening it in the right sidebar if needed. */
	async activateView(): Promise<WorkspaceLeaf | null> {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0] ?? null;
		if (!leaf) {
			leaf = workspace.getRightLeaf(false);
			await leaf?.setViewState({ type: VIEW_TYPE, active: true });
		}
		if (leaf) await workspace.revealLeaf(leaf);
		return leaf;
	}

	/** Task 8 asks for the run's options here when `showRunDialog` is on. */
	async fix(target: { path: string; isFolder: boolean }): Promise<void> {
		if (!this.guard()) return;
		const run = this.controller.start(target, runOptions(this.settings));
		await this.activateView();
		await run;
	}
}
