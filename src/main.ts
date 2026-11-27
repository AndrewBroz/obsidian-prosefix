import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter } from "node:path";
import { Notice, normalizePath, Platform, Plugin, TFile, TFolder, type WorkspaceLeaf } from "obsidian";
import { MACOS_ONLY } from "./platform";
import { Prosefix, ProsefixError } from "./prosefix/cli";
import type { RunOptions } from "./prosefix/args";
import {
	buildEnv, findExecutable, MAC_DIRS, MIN_VERSION, parseEnvLines, searchPath, versionAtLeast,
} from "./prosefix/locate";
import { VersionCache } from "./prosefix/version-cache";
import { ObsidianNoteIO } from "./runs/obsidian-io";
import { RunController } from "./runs/controller";
import { openQuestions, type Run } from "./runs/model";
import { RunStore } from "./runs/store";
import {
	DEFAULT_SETTINGS, loadLocal, mergeSettings, runOptions, saveLocal, type LocalSettings, type Settings,
} from "./settings";
import { ProsefixSettingTab } from "./settings-tab";
import { count } from "./ui/card";
import { errorDetails } from "./ui/errors";
import { highlightField } from "./ui/highlight";
import { FolderSuggestModal } from "./ui/modals";
import { LAZY_LABEL, ProsefixView, VIEW_TYPE } from "./ui/panel";
import { RunDialog } from "./ui/run-dialog";

export { VIEW_TYPE };

export default class ProsefixPlugin extends Plugin {
	settings: Settings = { ...DEFAULT_SETTINGS, skip: [] };
	local: LocalSettings = { prosefixPath: "", extraPath: "", extraEnv: "" };
	/** Only macOS is supported for now. */
	supported = Platform.isMacOS;
	controller!: RunController;
	private versions = new VersionCache(async (path) => (await stat(path)).mtimeMs);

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
		this.addEntryPoints();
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

	/**
	 * Finds prosefix and its version, whatever the version is. The version is null, with the reason, when
	 * `--version` failed. Looks every time: setup polls this, so a missing prosefix must not be remembered. The
	 * version is remembered until the executable changes.
	 */
	async findProsefix(): Promise<{ prosefix: Prosefix; version: string | null; versionError?: unknown }> {
		const exe = await findExecutable(
			"prosefix", searchPath(process.env, this.extraPath(), homedir()), this.local.prosefixPath || undefined,
		);
		if (!exe && this.local.prosefixPath) {
			throw new ProsefixError("bad-location", "Nothing at the prosefix location set under Advanced.", this.local.prosefixPath);
		}
		if (!exe) throw new ProsefixError("not-found", "prosefix was not found.");
		const prosefix = new Prosefix(exe, this.env());
		try {
			return { prosefix, version: await this.versions.get(exe, () => prosefix.version()) };
		} catch (versionError) {
			return { prosefix, version: null, versionError };
		}
	}

	/**
	 * A prosefix new enough for this plugin. An older one is a "too-old" error, so no run starts with it. As in
	 * setup, a prosefix that can't report its version counts as too old: it predates the contract.
	 */
	async prosefix(): Promise<Prosefix> {
		const { prosefix, version, versionError } = await this.findProsefix();
		if (version === null) {
			throw new ProsefixError("too-old", "prosefix couldn't report its version.", errorDetails(versionError));
		}
		if (!versionAtLeast(version, MIN_VERSION)) {
			throw new ProsefixError("too-old", `prosefix ${version} is older than this plugin needs.`);
		}
		return prosefix;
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

	/** Every way to run prosefix comes here: it asks for the options first when the settings say so. */
	async fix(target: { path: string; isFolder: boolean }): Promise<void> {
		if (!this.guard()) return;
		const options = await this.askOptions(target);
		if (!options) return;
		const run = this.controller.start(target, options);
		await this.activateView();
		await run;
	}

	/** The run's options: from the run dialog, or the defaults when it is turned off. Null when cancelled. */
	private askOptions(target: { path: string; isFolder: boolean }): Promise<RunOptions | null> {
		if (!this.settings.showRunDialog) return Promise.resolve(runOptions(this.settings));
		return new Promise((resolve) => {
			const dialog = new RunDialog(this.app, target, this.settings, (options, dontAskAgain) => {
				if (dontAskAgain) {
					this.settings.showRunDialog = false;
					void this.saveSettings();
				}
				resolve(options);
			}, () => resolve(null));
			dialog.open();
		});
	}

	/** Sends every suggestion of `run`, or of the newest run with open questions. Questions without one stay open. */
	acceptWithoutReview(run?: Run): void {
		if (!this.guard()) return;
		const target = run ?? this.controller.runs.find((r) => openQuestions(r).length > 0);
		if (!target) {
			new Notice("No open questions.");
			return;
		}
		const { withoutSuggestion: n } = this.controller.acceptSuggestions(target.id);
		if (n > 0) new Notice(`${count(n, "question", "questions")} had no suggestion and ${n === 1 ? "is" : "are"} still open.`);
	}

	/** The note open in the editor, or the last one open when the panel has focus. Null when it isn't Markdown. */
	currentNote(): TFile | null {
		const file = this.app.workspace.getActiveFile();
		return file?.extension === "md" ? file : null;
	}

	chooseFolder(): void {
		if (!this.guard()) return;
		new FolderSuggestModal(this.app, (folder) => void this.fix({ path: folder.path, isFolder: true })).open();
	}

	/** Commands, the file menu and the ribbon. None has a default hotkey. */
	private addEntryPoints(): void {
		this.addCommand({
			id: "fix-current-note",
			name: "Fix current note",
			checkCallback: (checking) => {
				const file = this.currentNote();
				if (file && !checking) void this.fix({ path: file.path, isFolder: false });
				return file !== null;
			},
		});
		this.addCommand({ id: "fix-folder", name: "Fix a folder…", callback: () => this.chooseFolder() });
		this.addCommand({ id: "open-panel", name: "Open panel", callback: () => void this.activateView() });
		this.addCommand({ id: "accept-suggestions", name: LAZY_LABEL, callback: () => this.acceptWithoutReview() });
		this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
			const isFolder = file instanceof TFolder;
			if (!isFolder && !(file instanceof TFile && file.extension === "md")) return;
			menu.addItem((item) => item
				.setTitle("Fix with prosefix")
				.setIcon("spell-check")
				.onClick(() => void this.fix({ path: file.path, isFolder })));
		}));
		this.addRibbonIcon("spell-check", "Open prosefix", () => void this.activateView());
	}
}
