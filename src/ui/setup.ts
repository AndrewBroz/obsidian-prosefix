// The guided setup, one step per screen, and the status list in settings. A step that waits on a Terminal
// command checks by itself and moves on when the command has finished.
import { dirname } from "node:path";
import type ProsefixPlugin from "../main";
import { ProsefixError } from "../prosefix/cli";
import type { DoctorReport } from "../prosefix/contract";
import { MIN_VERSION, versionAtLeast } from "../prosefix/locate";
import { nextStep, type SetupState, type SetupStep } from "../setup-steps";
import { openApp, renderCommand } from "./commands";
import { errorDetails, renderError } from "./errors";
import { ModelSetup } from "./model-setup";

/** Homebrew's official install command, from brew.sh. */
export const BREW_INSTALL = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';
export const PROSEFIX_INSTALL = "brew install andrewbroz/tap/prosefix";
export const PROSEFIX_UPGRADE = "brew upgrade prosefix";

/**
 * A step waiting on a command checks every 3 seconds: soon enough to feel automatic, and each check only looks
 * for two files and runs prosefix once it is there.
 */
const POLL_MS = 3000;

export interface SetupCheck extends SetupState {
	/** Where brew is, so commands work in a Terminal that doesn't have Homebrew on its PATH yet. */
	brewPath: string | null;
	/** The prosefix executable found, or null. */
	prosefixPath: string | null;
	error: ProsefixError | null;
}

function asProsefixError(e: unknown): ProsefixError {
	return e instanceof ProsefixError ? e : new ProsefixError("failed", "prosefix failed.", errorDetails(e));
}

/** Looks for Homebrew and prosefix, then asks prosefix about its tools and model. Never rejects. */
export async function checkSetup(plugin: ProsefixPlugin): Promise<SetupCheck> {
	const brewPath = await plugin.findBrew();
	const check: SetupCheck = {
		brew: brewPath !== null, brewPath, prosefixPath: null, prosefix: false, version: null, doctor: null,
		modelSkipped: plugin.settings.modelSkipped, error: null,
	};
	try {
		const pf = await plugin.prosefix();
		check.prosefix = true;
		check.prosefixPath = pf.exe;
		check.version = await pf.version();
		if (!versionAtLeast(check.version, MIN_VERSION)) {
			check.error = new ProsefixError("too-old", `prosefix ${check.version} is older than this plugin needs.`);
			return check;
		}
		check.doctor = await pf.doctor();
	} catch (e) {
		check.error = asProsefixError(e);
	}
	return check;
}

/**
 * A command that starts with `brew`, using brew's full path when it is known. Right after Homebrew installs on
 * Apple silicon, Terminal doesn't find `brew` by name until the user edits a shell file, which this avoids.
 */
function withBrew(command: string, brewPath: string | null): string {
	return brewPath ? command.replace(/^brew /, `${brewPath} `) : command;
}

/** Homebrew links its programs next to brew. A prosefix anywhere else came from uv. */
function upgradeCommand(check: SetupCheck): string {
	const brewDir = check.brewPath ? dirname(check.brewPath) : null;
	const fromBrew = brewDir !== null && check.prosefixPath !== null && dirname(check.prosefixPath) === brewDir;
	return fromBrew ? withBrew(PROSEFIX_UPGRADE, check.brewPath) : "uv tool upgrade prosefix";
}

/** Display names for the tools prosefix reports. Unknown tools keep prosefix's name. */
const TOOL_NAMES: Record<string, string> = { vale: "Vale", languagetool: "LanguageTool", typos: "typos" };

function statusRow(list: HTMLElement, ok: boolean, label: string): HTMLElement {
	const row = list.createDiv({ cls: "prosefix-status-row" });
	row.createSpan({
		cls: ok ? "prosefix-status-mark mod-ok" : "prosefix-status-mark mod-missing",
		text: ok ? "✓" : "✗",
		attr: { "aria-label": ok ? "Found" : "Missing" },
	});
	const body = row.createDiv({ cls: "prosefix-status-body" });
	body.createDiv({ text: label });
	return body;
}

/** ✓ or ✗ for prosefix, each of its tools and the language model, with what to do for each ✗. */
export function renderStatus(el: HTMLElement, report: DoctorReport | null, error?: ProsefixError): void {
	el.empty();
	const list = el.createDiv({ cls: "prosefix-status" });
	if (!report) {
		const body = statusRow(list, false, "prosefix");
		if (error?.kind === "not-found") {
			body.createDiv({ text: "Not installed. Paste this command into Terminal to install it and its tools." });
			renderCommand(body, PROSEFIX_INSTALL);
			body.createDiv({ cls: "prosefix-faint", text: "Or, if you use uv:" });
			renderCommand(body, "uv tool install prosefix");
		} else if (error?.kind === "bad-location") {
			renderError(body, "Nothing is at the prosefix location set under Advanced. Fix it there, or clear it to find prosefix automatically.", error.details);
		} else if (error?.kind === "too-old") {
			body.createDiv({ text: `${error.message} Paste this command into Terminal to update it.` });
			renderCommand(body, PROSEFIX_UPGRADE);
		} else if (error) {
			renderError(body, "prosefix couldn't report its setup. Check again in a moment.", error.details || error.message);
		}
		return;
	}

	statusRow(list, true, `prosefix ${report.prosefix}`);
	for (const tool of report.tools) {
		const name = TOOL_NAMES[tool.name] ?? tool.name;
		const body = statusRow(list, tool.found, tool.found && tool.version ? `${name} ${tool.version}` : name);
		if (tool.found) continue;
		body.createDiv({ cls: "prosefix-faint", text: `Without it, prosefix skips: ${tool.adds}.` });
		renderCommand(body, tool.fix);
	}

	const { endpoint } = report;
	if (endpoint.found) {
		statusRow(list, true, `Language model: ${endpoint.model ?? "unknown"}`);
	} else if (endpoint.error) {
		const body = statusRow(list, false, "Language model");
		renderError(body, `prosefix can't use the language model it is set up with: ${endpoint.error}`);
		body.createDiv({
			text: "To fix it, add the variable under Extra environment variables in Advanced, or choose the model again with Change model.",
		});
	} else {
		const body = statusRow(list, false, "Language model");
		body.createDiv({
			cls: "prosefix-faint",
			text: "None chosen. prosefix still fixes your notes and leaves the hardest questions to you. Choose one with Change model.",
		});
	}
}

type Screen = SetupStep | "location" | "error";

/** Screens that wait on a Terminal command, and so check by themselves. */
const WAITING: Screen[] = ["brew", "prosefix", "upgrade"];
/** The numbered steps. Updating takes the place of installing prosefix. */
const ORDER: Screen[] = ["brew", "prosefix", "model"];

function stepIndex(screen: Screen): number {
	return screen === "upgrade" || screen === "location" ? 1 : ORDER.indexOf(screen);
}

function screenFor(check: SetupCheck): Screen {
	const step = nextStep(check);
	if ((step === "brew" || step === "prosefix") && check.error?.kind === "bad-location") return "location";
	if ((step === "model" || step === "ready") && check.error) return "error";
	return step;
}

export class SetupWizard {
	private screen: Screen | null = null;
	/** The step the wizard opened on, for "Step 2 of 3". */
	private first: number | null = null;
	private timer: number | null = null;
	private checking = false;
	private model: ModelSetup | null = null;
	private destroyed = false;

	constructor(
		private plugin: ProsefixPlugin,
		private el: HTMLElement,
		private onReady: () => void,
	) {}

	/** Checks the setup and shows the step that comes next. Calls `onReady` when nothing is left. */
	async render(): Promise<void> {
		const check = await checkSetup(this.plugin);
		if (!this.destroyed) this.show(check);
	}

	destroy(): void {
		this.destroyed = true;
		this.stopPolling();
		this.model?.destroy();
		this.model = null;
		this.el.empty();
	}

	private show(check: SetupCheck): void {
		this.stopPolling();
		this.model?.destroy();
		this.model = null;
		this.el.empty();
		const screen = screenFor(check);
		this.screen = screen;
		if (screen === "ready") {
			this.onReady();
			return;
		}
		const root = this.el.createDiv({ cls: "prosefix-setup" });
		const index = stepIndex(screen);
		if (index >= 0) {
			this.first ??= index;
			const total = ORDER.length - this.first;
			if (total > 1 && index >= this.first) {
				root.createDiv({ cls: "prosefix-faint", text: `Step ${index - this.first + 1} of ${total}` });
			}
		}
		if (screen === "brew") this.showBrew(root);
		else if (screen === "prosefix") this.showProsefix(root, check);
		else if (screen === "upgrade") this.showUpgrade(root, check);
		else if (screen === "location") this.showLocation(root, check);
		else if (screen === "error") this.showError(root, check);
		else this.showModel(root);
		if (WAITING.includes(screen)) this.startPolling();
	}

	private showBrew(root: HTMLElement): void {
		root.createEl("h3", { text: "Install Homebrew" });
		root.createEl("p", { text: "Paste this command into Terminal to install Homebrew, which installs prosefix in the next step." });
		renderCommand(root, BREW_INSTALL);
		root.createEl("p", { text: "Terminal will ask for your Mac's password and may install Apple's developer tools. That's normal." });
		this.terminalButton(root);
	}

	private showProsefix(root: HTMLElement, check: SetupCheck): void {
		root.createEl("h3", { text: "Install prosefix" });
		root.createEl("p", { text: "Paste this command into Terminal to install prosefix and the tools it uses." });
		renderCommand(root, withBrew(PROSEFIX_INSTALL, check.brewPath));
		this.terminalButton(root);
	}

	private showUpgrade(root: HTMLElement, check: SetupCheck): void {
		root.createEl("h3", { text: "Update prosefix" });
		const has = check.version ? `, and this Mac has ${check.version}` : "";
		root.createEl("p", {
			text: `Paste this command into Terminal to update prosefix: this plugin needs version ${MIN_VERSION} or newer${has}.`,
		});
		renderCommand(root, upgradeCommand(check));
		this.terminalButton(root);
	}

	private showLocation(root: HTMLElement, check: SetupCheck): void {
		root.createEl("h3", { text: "Check the prosefix location" });
		root.createEl("p", {
			text: "Nothing is at the prosefix location set under Advanced in settings, so the plugin can't run prosefix.",
		});
		const button = root.createEl("button", { cls: "mod-cta", text: "Find prosefix automatically" });
		button.addEventListener("click", () => {
			this.plugin.local.prosefixPath = "";
			this.plugin.saveLocal();
			void this.render();
		});
		if (check.error?.details) root.createDiv({ cls: "prosefix-faint", text: `Set to: ${check.error.details}` });
	}

	private showError(root: HTMLElement, check: SetupCheck): void {
		root.createEl("h3", { text: "prosefix didn't answer" });
		renderError(root, "prosefix couldn't report its setup. Check again in a moment.", check.error?.details || check.error?.message);
		this.checkAgain(root);
	}

	private showModel(root: HTMLElement): void {
		root.createEl("h3", { text: "Choose a language model" });
		root.createEl("p", {
			text: "prosefix asks a language model about the cases its rules can't settle; without one, it leaves those to you.",
		});
		this.model = new ModelSetup(this.plugin, root.createDiv(), () => this.onReady());
		this.model.render();
		const skip = root.createEl("a", { cls: "prosefix-faint-link", text: "Skip for now", href: "#" });
		skip.addEventListener("click", (event) => {
			event.preventDefault();
			this.plugin.settings.modelSkipped = true;
			void this.plugin.saveSettings().then(() => this.onReady());
		});
	}

	/** "Open Terminal", the waiting line and the "Check again" fallback. */
	private terminalButton(root: HTMLElement): void {
		const open = root.createEl("button", { cls: "mod-cta", text: "Open Terminal" });
		open.addEventListener("click", () => openApp("Terminal"));
		const waiting = root.createDiv({ cls: "prosefix-waiting" });
		waiting.createSpan({ cls: "prosefix-pulse" });
		waiting.createSpan({ text: "Waiting for the command to finish…" });
		this.checkAgain(root);
	}

	private checkAgain(root: HTMLElement): void {
		const link = root.createEl("a", { cls: "prosefix-faint-link", text: "Check again", href: "#" });
		link.addEventListener("click", (event) => {
			event.preventDefault();
			void this.tick(true);
		});
	}

	/** Re-checks and moves to another screen only when the step has changed. */
	private async tick(force = false): Promise<void> {
		if (this.checking || (!force && !this.el.isShown())) return;
		this.checking = true;
		try {
			const check = await checkSetup(this.plugin);
			if (this.destroyed) return;
			if (force || screenFor(check) !== this.screen) this.show(check);
		} finally {
			this.checking = false;
		}
	}

	private startPolling(): void {
		this.timer = this.plugin.registerInterval(window.setInterval(() => void this.tick(), POLL_MS));
	}

	private stopPolling(): void {
		if (this.timer !== null) window.clearInterval(this.timer);
		this.timer = null;
	}
}
