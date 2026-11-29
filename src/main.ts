import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter } from "node:path";
import { type Modal, Notice, normalizePath, Platform, Plugin, TFile, TFolder, type WorkspaceLeaf } from "obsidian";
import { AcceptedWords } from "./accepted-words";
import { MACOS_ONLY } from "./platform";
import { Prosefix, ProsefixError } from "./prosefix/cli";
import type { RunOptions } from "./prosefix/args";
import type { SettingsReport } from "./prosefix/contract";
import { buildEnv, findExecutable, MAC_DIRS, parseEnvLines, searchPath } from "./prosefix/locate";
import { VersionCache } from "./prosefix/version-cache";
import { ObsidianNoteIO } from "./runs/obsidian-io";
import { RunController } from "./runs/controller";
import { lazyTarget, openQuestions, type Run } from "./runs/model";
import { RunStore } from "./runs/store";
import {
	DEFAULT_SETTINGS, loadLocal, mergeSettings, rememberRunChoices, runOptions, saveLocal, type LocalSettings,
	type Settings,
} from "./settings";
import { ProsefixSettingTab } from "./settings-tab";
import { versionProblem } from "./setup-steps";
import { alikeSaid, count } from "./ui/labels";
import { highlightField } from "./ui/highlight";
import { MarkSync } from "./ui/mark-sync";
import { changeMarks } from "./ui/marks";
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
	/** The change marks in open notes. */
	marks!: MarkSync;
	/** The vault's accept file, which prosefix reads: "Add to dictionary" and the Accepted words setting. */
	acceptedWords!: AcceptedWords;
	private versions = new VersionCache(async (path) => (await stat(path)).mtimeMs);
	/** True from a run request until its options are chosen or it is cancelled. */
	private choosing = false;
	/** The run dialog on screen, if any. */
	private runDialog: RunDialog | null = null;
	/** The plugin's modals on screen. */
	private modals = new Set<Modal>();

	override async onload(): Promise<void> {
		this.settings = mergeSettings(await this.loadData());
		this.local = loadLocal(this.app);
		this.acceptedWords = new AcceptedWords(this.app.vault.adapter);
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
		this.marks = new MarkSync(this, this.controller, () => this.settings.showMarks, (word) => void this.addToDictionary(word));
		this.registerEditorExtension(changeMarks(this.marks));
		this.register(this.controller.on("change", () => this.marks.refresh()));
		this.registerEvent(this.app.workspace.on("file-open", () => this.marks.refresh()));
		this.registerEvent(this.app.workspace.on("layout-change", () => this.marks.refresh()));
		this.addEntryPoints();
		if (!this.supported) {
			new Notice(MACOS_ONLY);
			return;
		}
		// Reading the saved runs waits until Obsidian has opened, so it doesn't slow the start.
		this.app.workspace.onLayoutReady(() => void this.controller.load());
	}

	/**
	 * Closes the plugin's modals first: a modal left open would call into this unloaded instance. Closing one settles
	 * whatever waits on it as cancelled, such as fix() waiting for the run dialog.
	 */
	override onunload(): void {
		for (const modal of [...this.modals]) modal.close();
		this.controller.destroy();
	}

	/** Opens one of the plugin's modals, and remembers it until it closes, so unload can close it. */
	openModal<T extends Modal>(modal: T): T {
		this.modals.add(modal);
		const onClose = modal.onClose.bind(modal);
		modal.onClose = () => {
			this.modals.delete(modal);
			onClose();
		};
		modal.open();
		return modal;
	}

	/**
	 * Adds a word to the vault's accept file, setting up prosefix.toml if needed. Then it undoes the spelling changes
	 * made from the word, and settles the open flags and questions about it.
	 */
	async addToDictionary(word: string): Promise<void> {
		let added: boolean;
		try {
			added = await this.acceptedWords.add(word);
		} catch (e) {
			new Notice(`Couldn't add \u201c${word}\u201d to the dictionary. ${e instanceof Error ? e.message : String(e)}`);
			return;
		}
		const results = await this.controller.settleWord(word);
		const said = added ? `Added \u201c${word}\u201d to the dictionary.` : `\u201c${word}\u201d is already in the dictionary.`;
		new Notice(results.length === 0 ? said : `${said} ${alikeSaid(true, results)}`);
	}

	/** For commands: true when they may run. Elsewhere it shows why they can't. */
	guard(): boolean {
		if (!this.supported) new Notice(MACOS_ONLY);
		return this.supported;
	}

	saveSettings(): Promise<void> {
		// Turning the marks off or on shows at once, in the notes and in the panel's buttons.
		this.marks.refresh();
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			if (leaf.view instanceof ProsefixView) leaf.view.schedule();
		}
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

	/** A prosefix this plugin can use. One that is too old or can't report its version throws, as in setup. */
	async prosefix(): Promise<Prosefix> {
		const { prosefix, version, versionError } = await this.findProsefix();
		const problem = versionProblem(version, versionError);
		if (problem) throw problem;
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

	/** Shows the guided setup in the panel. */
	async showSetup(): Promise<void> {
		const view = (await this.activateView())?.view;
		if (view instanceof ProsefixView) await view.showSetup();
	}

	/**
	 * Every way to run prosefix comes here: it asks for the options first when the settings say so. Without a
	 * usable prosefix it shows the setup instead, so no run is stored and no undo slot is used.
	 */
	async fix(target: { path: string; isFolder: boolean }): Promise<void> {
		if (!this.guard()) return;
		// One run is chosen at a time. A second request while the first checks prosefix or shows its dialog only
		// brings that dialog forward, so two quick clicks don't start two runs.
		if (this.choosing) {
			this.runDialog?.focusFirst();
			return;
		}
		this.choosing = true;
		let options: RunOptions | null;
		try {
			try {
				await this.prosefix();
			} catch {
				await this.showSetup();
				return;
			}
			options = await this.askOptions(target);
		} finally {
			this.choosing = false;
		}
		if (!options) return;
		const run = this.controller.start(target, options);
		await this.activateView();
		await run;
	}

	/** Opens Obsidian's settings at this plugin's tab. The settings window isn't in Obsidian's typed API. */
	openSettings(): void {
		const setting = (this.app as unknown as { setting?: { open(): void; openTabById(id: string): unknown } }).setting;
		setting?.open();
		setting?.openTabById(this.manifest.id);
	}

	/** The run's options: from the run dialog, or the defaults when it is turned off. Null when cancelled. */
	private askOptions(target: { path: string; isFolder: boolean }): Promise<RunOptions | null> {
		if (!this.settings.showRunDialog) return Promise.resolve(runOptions(this.settings));
		// The dialog names the variety and guide prosefix picks for these notes.
		const describe = (options: RunOptions): Promise<SettingsReport> => this.controller.settingsFor(target.path, options);
		return new Promise((resolve) => {
			const done = (options: RunOptions | null): void => {
				this.runDialog = null;
				resolve(options);
			};
			this.runDialog = new RunDialog(this.app, target, this.settings, (options, dontAskAgain) => {
				if (dontAskAgain) {
					rememberRunChoices(this.settings, options);
					void this.saveSettings();
				}
				done(options);
			}, () => done(null), describe, () => this.openSettings());
			this.openModal(this.runDialog);
		});
	}

	/**
	 * Sends every suggestion of `run`, or of the run lazyTarget picks. Questions without one stay open. Without a run
	 * it waits for the saved runs to load first.
	 */
	async acceptWithoutReview(run?: Run): Promise<void> {
		if (!this.guard()) return;
		if (!run) await this.controller.ready;
		const target = run ?? lazyTarget(this.controller.runs);
		if (!target) {
			const open = this.controller.runs.some((r) => openQuestions(r).length > 0);
			new Notice(open ? "No open question has a suggestion." : "No open questions.");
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
		this.openModal(new FolderSuggestModal(this.app, (folder) => void this.fix({ path: folder.path, isFolder: true })));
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
		this.addCommand({ id: "accept-suggestions", name: LAZY_LABEL, callback: () => void this.acceptWithoutReview() });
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
