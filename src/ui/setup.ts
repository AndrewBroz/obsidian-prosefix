// The guided setup, one step per screen, and the status list in settings. A step that waits on a Terminal
// command checks by itself and moves on when the command has finished.
import type ProsefixPlugin from "../main";
import { errorDetails, ProsefixError } from "../prosefix/cli";
import { MIN_VERSION } from "../prosefix/locate";
import {
	BREW_INSTALL, POLL_MS, PROSEFIX_INSTALL, reinstallCommand, screenFor, upgradeCommand, versionFailed, versionProblem,
	withBrew, type Screen, type SetupCheck,
} from "../setup-steps";
import { openApp, renderCommand } from "./commands";
import { renderDetails, renderError } from "./errors";
import { ModelSetup } from "./model-setup";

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
		// findProsefix remembers the version, so a poll doesn't start prosefix for it again.
		const { prosefix: pf, version, versionError } = await plugin.findProsefix();
		check.prosefix = true;
		check.prosefixPath = pf.exe;
		check.version = version;
		check.error = versionProblem(version, versionError);
		if (check.error) return check;
		check.doctor = await pf.doctor();
	} catch (e) {
		check.error = asProsefixError(e);
	}
	return check;
}

const REINSTALL_MESSAGE = "prosefix couldn't report its version, so it may be damaged. Paste this command into Terminal to reinstall it.";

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
export function renderStatus(el: HTMLElement, check: SetupCheck): void {
	const { doctor: report, error } = check;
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
			renderCommand(body, upgradeCommand(check));
		} else if (versionFailed(check)) {
			renderError(body, REINSTALL_MESSAGE, error?.details);
			renderCommand(body, reinstallCommand(check));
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
		body.createDiv({ cls: "prosefix-faint", text: "Some fixes are skipped without it." });
		// `adds` names prosefix's passes, which the default UI leaves out.
		renderDetails(body, `Skipped: ${tool.adds}`);
		renderCommand(body, tool.fix);
	}

	const { endpoint } = report;
	if (endpoint.found) {
		statusRow(list, true, `Language model: ${endpoint.model ?? "unknown"}`);
	} else if (endpoint.error) {
		const body = statusRow(list, false, "Language model");
		renderError(body, "prosefix can't use the language model it is set up with.", endpoint.error);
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

/** Screens that wait on a Terminal command, and so check by themselves. */
const WAITING: Screen[] = ["brew", "prosefix", "upgrade"];
/** The numbered steps. Updating takes the place of installing prosefix. */
const ORDER: Screen[] = ["brew", "prosefix", "model"];

function stepIndex(screen: Screen): number {
	return screen === "upgrade" || screen === "location" ? 1 : ORDER.indexOf(screen);
}

export class SetupWizard {
	private screen: Screen | null = null;
	/** The step the wizard opened on, for "Step 2 of 3". */
	private first: number | null = null;
	private timer: number | null = null;
	private checking = false;
	private model: ModelSetup | null = null;
	private destroyed = false;
	/** Counts calls of `render`, so a slower check that began before the newest one never draws. */
	private renders = 0;

	constructor(
		private plugin: ProsefixPlugin,
		private el: HTMLElement,
		private onReady: () => void,
	) {}

	/**
	 * Checks the setup and shows the step that comes next. Calls `onReady` when nothing is left. Only the newest
	 * render shows its check, so an older, slower one can't draw over it.
	 */
	async render(): Promise<void> {
		const generation = ++this.renders;
		const check = await checkSetup(this.plugin);
		if (!this.destroyed && generation === this.renders) this.show(check);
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
		else this.showModel(root, check);
		// A reinstall is a Terminal command too.
		if (WAITING.includes(screen) || versionFailed(check)) this.startPolling();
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
		if (versionFailed(check)) {
			root.createEl("h3", { text: "Reinstall prosefix" });
			renderError(root, REINSTALL_MESSAGE, check.error?.details);
			renderCommand(root, reinstallCommand(check));
			this.terminalButton(root);
			return;
		}
		root.createEl("h3", { text: "prosefix didn't answer" });
		renderError(root, "prosefix couldn't report its setup. Check again in a moment.", check.error?.details || check.error?.message);
		this.checkAgain(root);
	}

	/** The model step. A model prosefix is set up with but can't use is filled in, to fix rather than retype. */
	private showModel(root: HTMLElement, check: SetupCheck): void {
		root.createEl("h3", { text: "Choose a language model" });
		root.createEl("p", {
			text: "prosefix asks a language model about the cases its rules can't settle; without one, it leaves those to you.",
		});
		const endpoint = check.doctor?.endpoint;
		const current = { url: endpoint?.url ?? null, model: endpoint?.model ?? null };
		this.model = new ModelSetup(this.plugin, root.createDiv(), () => this.onReady(), current);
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

	/** Re-checks and moves to another screen only when the step has changed. A render since it began wins. */
	private async tick(force = false): Promise<void> {
		if (this.checking || (!force && !this.el.isShown())) return;
		this.checking = true;
		const generation = this.renders;
		try {
			const check = await checkSetup(this.plugin);
			if (this.destroyed || generation !== this.renders) return;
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
