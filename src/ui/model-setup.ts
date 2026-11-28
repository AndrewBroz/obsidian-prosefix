// Choosing the language model: a provider, then a key or a local Ollama model, then Test and Save. prosefix
// tests and saves; the plugin only talks to Ollama directly, to list and download its models.
// The API key lives only in its input element. It goes to prosefix on stdin and is never stored or logged.
import { type App, Modal, Notice } from "obsidian";
import type ProsefixPlugin from "../main";
import { errorDetails, PLAIN_MESSAGES, ProsefixError, type Prosefix } from "../prosefix/cli";
import { OLLAMA_PICKS, ollamaInstalled, ollamaModels, pullModel } from "../prosefix/ollama";
import {
	defaultModel, explainFailure, modelOptions, newestFirst, PROVIDERS, providerFor, sameUrl, type Provider,
} from "../prosefix/providers";
import { POLL_MS } from "../setup-steps";
import { openApp } from "./commands";
import { renderError } from "./errors";

const OLLAMA_DOWNLOAD = "https://ollama.com/download/mac";
/** The dropdown value of "Other model…". */
const OTHER_MODEL = "";

/** The language model prosefix uses now, if any. */
export interface CurrentModel {
	url: string | null;
	model: string | null;
}

type OllamaState = "missing" | "stopped" | "models" | "empty";

/** Radio groups need a name unique to the page; a settings modal and the panel can both show one. */
let pickGroups = 0;

function field(parent: HTMLElement, label: string, type: string, placeholder = ""): HTMLInputElement {
	const wrap = parent.createEl("label", { cls: "prosefix-field" });
	wrap.createSpan({ text: label });
	return wrap.createEl("input", { type, attr: { placeholder, spellcheck: "false", autocomplete: "off" } });
}

/** A response time in words: "120 ms" or "1.4 s". */
function seconds(ms: number): string {
	return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function waiting(parent: HTMLElement, text: string): void {
	const line = parent.createDiv({ cls: "prosefix-waiting" });
	line.createSpan({ cls: "prosefix-pulse" });
	line.createSpan({ text });
}

export class ModelSetup {
	private provider: Provider | null;
	/** The Ollama model just downloaded, which is chosen first. */
	private downloaded: string | null = null;
	private body: HTMLElement | null = null;
	private buttons = new Map<Provider["id"], HTMLElement>();
	private ollamaBlurb: HTMLElement | null = null;
	private ollamaState: OllamaState | null = null;
	private checkingOllama = false;
	private timer: number | null = null;
	private pull: AbortController | null = null;
	/** Bumped when the provider changes or the setup goes, so a late answer for an old screen is dropped. */
	private generation = 0;
	private destroyed = false;

	constructor(
		private plugin: ProsefixPlugin,
		private el: HTMLElement,
		private onSaved: () => void,
		private current: CurrentModel = { url: null, model: null },
	) {
		this.provider = providerFor(current.url);
	}

	render(): void {
		this.el.empty();
		const root = this.el.createDiv({ cls: "prosefix-model-setup" });
		const list = root.createDiv({ cls: "prosefix-providers", attr: { role: "radiogroup", "aria-label": "Provider" } });
		for (const p of PROVIDERS) {
			const button = list.createEl("button", { cls: "prosefix-provider", attr: { role: "radio", "aria-checked": "false" } });
			button.createDiv({ cls: "prosefix-provider-name", text: p.name });
			const blurb = button.createDiv({ cls: "prosefix-provider-blurb", text: p.blurb });
			if (p.id === "ollama") this.ollamaBlurb = blurb;
			button.addEventListener("click", () => this.choose(p));
			this.buttons.set(p.id, button);
		}
		this.body = root.createDiv({ cls: "prosefix-model-body" });
		void this.detectOllama();
		if (this.provider) this.choose(this.provider);
	}

	destroy(): void {
		this.destroyed = true;
		this.generation++;
		this.stopPolling();
		this.pull?.abort();
		this.pull = null;
	}

	private isCurrent(generation: number): boolean {
		return !this.destroyed && generation === this.generation;
	}

	/** Marks Ollama when prosefix can reach it, so the user sees the free option already works. */
	private async detectOllama(): Promise<void> {
		const ollama = PROVIDERS.find((p) => p.id === "ollama");
		if (!ollama) return;
		try {
			const check = await (await this.plugin.prosefix()).checkEndpoint({ url: ollama.url });
			if (check.ok && !this.destroyed) this.ollamaBlurb?.setText("Running on this Mac.");
		} catch {
			// Only a hint: the steps below report a prosefix that doesn't run.
		}
	}

	private choose(p: Provider): void {
		this.provider = p;
		this.generation++;
		this.stopPolling();
		this.pull?.abort();
		this.pull = null;
		this.ollamaState = null;
		for (const [id, button] of this.buttons) {
			button.toggleClass("is-selected", id === p.id);
			button.setAttr("aria-checked", String(id === p.id));
		}
		this.body?.empty();
		if (p.id === "ollama") void this.showOllama();
		else this.showForm(p);
	}

	/** Runs a prosefix call for the screen of `generation`. Null when it failed (shown in `out`) or is stale. */
	private async attempt<T>(out: HTMLElement, generation: number, run: (pf: Prosefix) => Promise<T>): Promise<T | null> {
		try {
			const result = await run(await this.plugin.prosefix());
			return this.isCurrent(generation) ? result : null;
		} catch (e) {
			if (this.isCurrent(generation)) {
				out.empty();
				const message = e instanceof ProsefixError ? PLAIN_MESSAGES[e.kind] : PLAIN_MESSAGES.failed;
				renderError(out, message, errorDetails(e));
			}
			return null;
		}
	}

	/**
	 * The form for a hosted provider or Other: URL for Other, the key, then Test. For the URL prosefix already uses,
	 * prosefix reuses the saved key, so the key field stays hidden and the test runs at once: changing the model is
	 * then one choice and Save.
	 */
	private showForm(p: Provider): void {
		const body = this.body;
		if (!body) return;
		let urlInput: HTMLInputElement | null = null;
		if (p.id === "other") {
			body.createEl("p", { text: "Enter the address of a server that works like OpenAI's API." });
			urlInput = field(body, "Server URL", "url", "https://example.com/v1");
			if (providerFor(this.current.url)?.id === "other") urlInput.value = this.current.url ?? "";
		}
		const url = (): string => (urlInput ? urlInput.value.trim() : p.url);
		const keyArea = body.createDiv();
		if (p.keyUrl) {
			const line = keyArea.createEl("p", { text: `Create a key on ${p.name}'s website, then paste it here. ` });
			line.createEl("a", { text: `Open ${p.name}'s key page`, href: p.keyUrl });
		}
		const keyInput = field(keyArea, p.needsKey ? "API key" : "API key (optional)", "password");
		const savedNote = body.createEl("p", { cls: "prosefix-faint", text: "prosefix uses the key you saved before." });
		// The URL whose saved key was refused. For it the user enters the key again, even after editing the URL away
		// and back, so a key typed meanwhile is used.
		let refusedUrl: string | null = null;
		const savedKey = (): boolean => sameUrl(url(), this.current.url) && !sameUrl(url(), refusedUrl);
		const showKey = (): void => {
			keyArea.toggle(!savedKey());
			savedNote.toggle(savedKey());
		};
		showKey();
		const test = body.createEl("button", { cls: "mod-cta", text: "Test" });
		const result = body.createDiv();
		// A changed URL or key needs a new test before it can be saved.
		const clear = (): void => result.empty();
		urlInput?.addEventListener("input", () => {
			clear();
			showKey();
		});
		keyInput.addEventListener("input", clear);
		const run = async (): Promise<void> => {
			const usingSaved = savedKey();
			const ok = await this.test(p, url(), usingSaved ? null : keyInput, test, result);
			if (ok === false && usingSaved) {
				refusedUrl = url();
				showKey();
				result.empty();
				renderError(result, "The saved key didn't work. Enter the key again.");
			}
		};
		test.addEventListener("click", () => void run());
		if (savedKey()) void run();
	}

	/**
	 * Tests the URL with the key typed in, or with the saved key when `keyInput` is null, then shows the models.
	 * True when it worked, false when the server refused, null when prosefix failed or the screen moved on.
	 */
	private async test(
		p: Provider, url: string, keyInput: HTMLInputElement | null, button: HTMLButtonElement, out: HTMLElement,
	): Promise<boolean | null> {
		out.empty();
		const key = keyInput?.value.trim() ?? "";
		if (!url) {
			renderError(out, "Enter the server URL first.");
			return null;
		}
		if (keyInput && p.needsKey && !key) {
			renderError(out, "Paste the key first.");
			return null;
		}
		const generation = this.generation;
		button.disabled = true;
		out.createEl("p", { cls: "prosefix-faint", text: "Testing…" });
		const check = await this.attempt(out, generation, (pf) => pf.checkEndpoint({ url, key: key || undefined }));
		button.disabled = false;
		if (!check) return null;
		out.empty();
		if (!check.ok) {
			renderError(out, explainFailure(p, check.error), check.error ?? undefined);
			return false;
		}
		this.showPicker(out, p, url, newestFirst(check), () => keyInput?.value.trim() ?? "", check.latency_ms);
		return true;
	}

	/**
	 * The model dropdown, in the order given, and Save. The model prosefix uses now is listed for its own URL even
	 * when the endpoint doesn't list it, and is chosen then. "Other model…" opens a field for a name the endpoint
	 * doesn't list; with no models listed, the field is all there is. `withTest` adds a Test button, for Ollama,
	 * whose models are listed before any test.
	 */
	private showPicker(
		out: HTMLElement, p: Provider, url: string, models: string[], key: () => string, latency: number | null,
		withTest = false,
	): void {
		out.empty();
		if (latency !== null) out.createEl("p", { cls: "prosefix-faint", text: `It works. It answered in ${seconds(latency)}.` });
		const current = sameUrl(url, this.current.url) ? this.current.model : null;
		const options = modelOptions(models, current);
		let select: HTMLSelectElement | null = null;
		if (options.length > 0) {
			const wrap = out.createEl("label", { cls: "prosefix-field" });
			wrap.createSpan({ text: "Model" });
			select = wrap.createEl("select", { cls: "dropdown" });
			for (const o of options) select.createEl("option", { text: o.label, value: o.value });
			// A model name is never empty, so the empty value can't be a model.
			select.createEl("option", { text: "Other model…", value: OTHER_MODEL });
			// A model just downloaded, then the current one, then the current model's name on another server.
			const listed = (m: string | null): boolean => m !== null && options.some((o) => o.value === m);
			const preselect = [this.downloaded, current, this.current.model].find(listed) ?? defaultModel(p.id, models);
			if (preselect) select.value = preselect;
		}
		const typed = field(out, select ? "Model name" : "Model", "text", "Model name");
		const typedField = typed.parentElement;
		const chosen = select;
		const showTyped = (): void => {
			typedField?.toggle(!chosen || chosen.value === OTHER_MODEL);
		};
		showTyped();
		chosen?.addEventListener("change", () => {
			showTyped();
			if (chosen.value === OTHER_MODEL) typed.focus();
		});
		const model = (): string => (!chosen || chosen.value === OTHER_MODEL ? typed.value.trim() : chosen.value);
		const actions = out.createDiv({ cls: "prosefix-actions" });
		const result = out.createDiv();
		if (withTest) {
			const test = actions.createEl("button", { text: "Test" });
			test.addEventListener("click", () => void this.testModel(p, url, model(), test, result));
		}
		const save = actions.createEl("button", { cls: "mod-cta", text: "Save" });
		save.addEventListener("click", () => void this.save(p, url, model(), key(), save, result));
	}

	private async testModel(p: Provider, url: string, model: string, button: HTMLButtonElement, out: HTMLElement): Promise<void> {
		const generation = this.generation;
		button.disabled = true;
		out.empty();
		out.createEl("p", { cls: "prosefix-faint", text: "Testing…" });
		const check = await this.attempt(out, generation, (pf) => pf.checkEndpoint({ url, model }));
		button.disabled = false;
		if (!check) return;
		out.empty();
		if (!check.ok) return renderError(out, explainFailure(p, check.error), check.error ?? undefined);
		const time = check.latency_ms === null ? "" : ` It answered in ${seconds(check.latency_ms)}.`;
		out.createEl("p", { cls: "prosefix-faint", text: `It works.${time}` });
	}

	private async save(p: Provider, url: string, model: string, key: string, button: HTMLButtonElement, out: HTMLElement): Promise<void> {
		out.empty();
		if (!model) return renderError(out, "Choose a model, or type its name, first.");
		const generation = this.generation;
		button.disabled = true;
		out.createEl("p", { cls: "prosefix-faint", text: "Saving…" });
		const result = await this.attempt(out, generation, (pf) => pf.setup({ url, model, key: key || undefined }));
		button.disabled = false;
		if (!result) return;
		out.empty();
		if (!result.ok) return renderError(out, explainFailure(p, result.error), result.error ?? undefined);
		this.plugin.settings.modelSkipped = false;
		await this.plugin.saveSettings();
		new Notice(`prosefix will use ${result.model}.`);
		this.onSaved();
	}

	/** Shows the Ollama screen that fits: download it, open it, choose a model, or download one. */
	private async showOllama(): Promise<void> {
		this.checkingOllama = true;
		const generation = this.generation;
		try {
			const models = await ollamaModels();
			let state: OllamaState;
			if (models === null) state = (await ollamaInstalled()) ? "stopped" : "missing";
			else state = models.length > 0 ? "models" : "empty";
			// A check that finds nothing new leaves the screen as it is.
			if (!this.isCurrent(generation) || state === this.ollamaState) return;
			this.ollamaState = state;
			const body = this.body;
			if (!body) return;
			body.empty();
			if (state === "missing") {
				body.createEl("p", {
					text: "Ollama runs language models on this Mac for free. Download it, open the downloaded file and move Ollama to Applications.",
				});
				const download = body.createEl("button", { cls: "mod-cta", text: "Download Ollama" });
				download.addEventListener("click", () => window.open(OLLAMA_DOWNLOAD));
				waiting(body, "Waiting for Ollama…");
				this.startPolling();
			} else if (state === "stopped") {
				body.createEl("p", { text: "Ollama is installed but isn't running." });
				const open = body.createEl("button", { cls: "mod-cta", text: "Open Ollama" });
				open.addEventListener("click", () => openApp("Ollama"));
				waiting(body, "Waiting for Ollama to start…");
				this.startPolling();
			} else {
				this.stopPolling();
				if (models && models.length > 0) this.showOllamaModels(body, models.map((m) => m.name));
				else this.showPicks();
			}
		} finally {
			this.checkingOllama = false;
		}
	}

	private showOllamaModels(body: HTMLElement, names: string[]): void {
		const ollama = PROVIDERS.find((p) => p.id === "ollama");
		if (!ollama) return;
		body.createEl("p", { text: "Choose one of the models on this Mac. The newest is first." });
		this.showPicker(body.createDiv(), ollama, ollama.url, names, () => "", null, true);
		const more = body.createEl("a", { cls: "prosefix-faint-link", text: "Download another model", href: "#" });
		more.addEventListener("click", (event) => {
			event.preventDefault();
			this.showPicks();
		});
	}

	/** The models to download, with the recommended one chosen. */
	private showPicks(error?: { message: string; details: string }): void {
		const body = this.body;
		if (!body) return;
		body.empty();
		body.createEl("p", { text: "Choose a model to download. It can take a few minutes." });
		if (error) renderError(body, error.message, error.details);
		const name = `prosefix-pick-${++pickGroups}`;
		const group = body.createDiv({ cls: "prosefix-picks", attr: { role: "radiogroup", "aria-label": "Model" } });
		const radios: HTMLInputElement[] = [];
		for (const pick of OLLAMA_PICKS) {
			const label = group.createEl("label", { cls: "prosefix-pick" });
			const radio = label.createEl("input", { type: "radio", value: pick.name, attr: { name } });
			radio.checked = pick.recommended;
			radios.push(radio);
			label.createSpan({ cls: "prosefix-pick-name", text: pick.name });
			label.createSpan({ cls: "prosefix-faint", text: pick.recommended ? `${pick.blurb}. Recommended.` : `${pick.blurb}.` });
		}
		const download = body.createEl("button", { cls: "mod-cta", text: "Download" });
		download.addEventListener("click", () => {
			const chosen = radios.find((r) => r.checked)?.value;
			if (chosen) void this.download(chosen);
		});
		if (this.ollamaState === "models") {
			const back = body.createEl("a", { cls: "prosefix-faint-link", text: "Back to the models on this Mac", href: "#" });
			back.addEventListener("click", (event) => {
				event.preventDefault();
				this.ollamaState = null;
				void this.showOllama();
			});
		}
	}

	private async download(model: string): Promise<void> {
		const body = this.body;
		if (!body) return;
		const generation = this.generation;
		body.empty();
		body.createEl("p", { text: `Downloading ${model}…` });
		const bar = body.createEl("progress", { cls: "prosefix-progress" });
		const status = body.createDiv({ cls: "prosefix-faint", text: "Getting ready…" });
		const cancel = body.createEl("button", { text: "Cancel" });
		const controller = new AbortController();
		this.pull = controller;
		cancel.addEventListener("click", () => controller.abort());
		// A model downloads in layers, each with its own total. Only the largest is shown, so the small ones that
		// follow it don't reset the bar.
		let largest = 0;
		try {
			await pullModel(model, (p) => {
				if (!p.total || p.total < largest) return;
				largest = p.total;
				const done = p.completed ?? 0;
				bar.max = p.total;
				bar.value = done;
				const gb = (bytes: number): string => (bytes / 1e9).toFixed(1);
				status.setText(`${gb(done)} of ${gb(p.total)} GB`);
			}, controller.signal);
			if (!this.isCurrent(generation)) return;
			this.pull = null;
			this.downloaded = model;
			this.ollamaState = null;
			await this.showOllama();
		} catch (e) {
			// A provider change or destroy aborts the download too; its screen is gone.
			if (!this.isCurrent(generation)) return;
			this.pull = null;
			if (controller.signal.aborted) this.showPicks();
			else this.showPicks({ message: "The download didn't finish. Check the internet connection, then try again.", details: errorDetails(e) });
		}
	}

	private startPolling(): void {
		if (this.timer !== null) return;
		this.timer = this.plugin.registerInterval(window.setInterval(() => {
			// No checks while the screen is hidden, such as a collapsed sidebar, or while one is under way.
			if (this.el.isShown() && !this.checkingOllama) void this.showOllama();
		}, POLL_MS));
	}

	private stopPolling(): void {
		if (this.timer !== null) window.clearInterval(this.timer);
		this.timer = null;
	}
}

/** "Change model" in settings: ModelSetup in a modal, opened on the current provider. */
export class ModelModal extends Modal {
	private setup: ModelSetup | null = null;

	constructor(
		app: App,
		private plugin: ProsefixPlugin,
		private current: CurrentModel,
		private onSaved: () => void,
		private onClosed: () => void = () => {},
	) {
		super(app);
	}

	override onOpen(): void {
		this.setTitle("Change model");
		this.setup = new ModelSetup(this.plugin, this.contentEl, () => {
			this.close();
			this.onSaved();
		}, this.current);
		this.setup.render();
	}

	override onClose(): void {
		this.setup?.destroy();
		this.setup = null;
		this.contentEl.empty();
		this.onClosed();
	}
}
