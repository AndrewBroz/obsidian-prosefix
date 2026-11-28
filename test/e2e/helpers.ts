import { browser } from "@wdio/globals";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { obsidianPage } from "wdio-obsidian-service";

// Specs run in Node (wdio runs from the repo root); code passed to browser.execute* runs in the Obsidian page.
export const PLUGIN_ID = (JSON.parse(readFileSync(path.resolve("manifest.json"), "utf8")) as { id: string }).id;

// wdio's $() is strict (one match), and notes opened earlier stay open in other tabs: scope to the focused leaf.
export const ACTIVE_LEAF = ".workspace-leaf.mod-active";
export const ACTIVE_EDITOR = `${ACTIVE_LEAF} .markdown-source-view`;

export type ViewMode = "live" | "source" | "reading";

/** Opens a vault note in a new tab, in the given view mode (live preview by default). */
export async function openNote(file: string, mode: ViewMode = "live") {
	await obsidianPage.openFile(file);
	await setMode(mode);
}

/** Switches the active note to live preview, source mode or reading view, and waits for it to render. */
export async function setMode(mode: ViewMode) {
	await browser.executeObsidian(async ({ app, obsidian }, mode) => {
		const leaf = app.workspace.getActiveViewOfType(obsidian.MarkdownView)?.leaf;
		if (!leaf) throw new Error("no active markdown view");
		const state = leaf.getViewState();
		await leaf.setViewState({
			...state,
			state: { ...state.state, mode: mode === "reading" ? "preview" : "source", source: mode === "source" },
		});
	}, mode);
	if (mode === "reading")
		await browser.$(`${ACTIVE_LEAF} .markdown-reading-view`).waitForDisplayed();
	else {
		await browser.$(`${ACTIVE_EDITOR}${mode === "live" ? ".is-live-preview" : ":not(.is-live-preview)"} .cm-content`)
			.waitForExist();
	}
}

/** The active note's text, as the editor holds it. */
export async function noteText(): Promise<string> {
	return browser.executeObsidian(({ app, obsidian }) =>
		app.workspace.getActiveViewOfType(obsidian.MarkdownView)?.editor.getValue() ?? ""
	);
}

/** Runs one of the plugin's commands by its id (without the plugin prefix). */
export async function runCommand(id: string) {
	await browser.executeObsidianCommand(`${PLUGIN_ID}:${id}`);
}

/** Disables and re-enables the plugin, as on the next app start, and waits until it has loaded again. */
export async function reloadPlugin() {
	await obsidianPage.disablePlugin(PLUGIN_ID);
	await obsidianPage.enablePlugin(PLUGIN_ID);
	await browser.waitUntil(() =>
		browser.executeObsidian(({ app }, id) => {
			const plugins = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins;
			return plugins.plugins[id] !== undefined;
		}, PLUGIN_ID), { timeoutMsg: `${PLUGIN_ID} did not load again` });
}

/** Waits for two animation frames and `ms`, so the editor has drawn the last change. */
export async function settle(ms = 150) {
	await browser.execute(() =>
		new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
	);
	await browser.pause(ms);
}

/**
 * Wraps console.error/console.warn and window error events in the page so a spec can read them back. Install it
 * before the action under test: errors thrown earlier (such as while the plugin first loaded) are only in the driver
 * log that consoleErrors also reads. CodeMirror reports exceptions in view plugins through console.error.
 */
export async function captureConsole() {
	await browser.execute(() => {
		const w = window as unknown as { __e2eLog?: string[] };
		if (w.__e2eLog) return;
		const log: string[] = (w.__e2eLog = []);
		const fmt = (args: unknown[]) =>
			args.map(a => a instanceof Error ? `${a.message}\n${a.stack ?? ""}` : String(a)).join(" ");
		for (const level of ["error", "warn"] as const) {
			const orig = console[level].bind(console);
			console[level] = (...args: unknown[]) => {
				log.push(`${level}: ${fmt(args)}`);
				orig(...args);
			};
		}
		window.addEventListener("error", e => log.push(`uncaught: ${e.message}`));
		window.addEventListener("unhandledrejection", e => log.push(`unhandledrejection: ${String(e.reason)}`));
	});
}

/**
 * Console errors and warnings since the last read (or captureConsole), plus the driver's SEVERE browser log. Both drain
 * on each read, so one test's errors don't fail the tests after it.
 */
export async function consoleErrors(): Promise<string[]> {
	const captured = await browser.execute(() => (window as unknown as { __e2eLog?: string[] }).__e2eLog?.splice(0) ?? []);
	const driver = (await browser.getLogs("browser") as { level: string; message: string }[])
		.filter(l => l.level === "SEVERE")
		.map(l => `driver: ${l.message}`);
	return [...captured, ...driver];
}

/**
 * Alpha (0–255) of a CSS colour, resolved by the page's own canvas. getCSSProperty only normalises rgb()/rgba(); newer
 * Obsidian themes compute to `oklch(… / 0.3)`, which it returns as is. -1 for a value the page can't parse as a colour,
 * so a parse failure never passes as painted.
 */
export async function colorAlpha(value: string | undefined): Promise<number> {
	return browser.execute((color: string) => {
		if (!CSS.supports("color", color)) return -1;
		const ctx = document.createElement("canvas").getContext("2d");
		if (!ctx) return -1;
		ctx.fillStyle = color;
		ctx.fillRect(0, 0, 1, 1);
		return ctx.getImageData(0, 0, 1, 1).data[3] ?? -1;
	}, value ?? "");
}

/** The alpha of an element's computed background colour (see colorAlpha). */
export async function backgroundAlpha(element: ReturnType<typeof browser.$> | WebdriverIO.Element): Promise<number> {
	const resolved: WebdriverIO.Element = await element;
	return colorAlpha((await resolved.getCSSProperty("background-color")).value);
}

/**
 * Takes every notice off the screen. A notice stays about 5 s and sits over the panel's top right, so one left by an
 * earlier test can take a later test's click. Each spec calls this before each test.
 */
export async function clearNotices() {
	await browser.execute(() => {
		for (const notice of document.querySelectorAll(".notice")) notice.remove();
	});
}

/** Text of the notices on screen. */
export async function notices(): Promise<string[]> {
	return browser.execute(() => [...document.querySelectorAll(".notice")].map(n => n.textContent ?? ""));
}

/** The Obsidian version the app runs (not the installer's). */
export async function obsidianVersion(): Promise<string> {
	return browser.executeObsidian(({ obsidian }) => obsidian.apiVersion);
}

/** The fake prosefix the specs run instead of the real one (see test/fixtures/fake-prosefix). */
export const FAKE_PROSEFIX = path.resolve("test/fixtures/fake-prosefix/prosefix");

/** The plugin's per-device settings, as the plugin keeps them. */
export interface LocalSettings {
	prosefixPath: string;
	extraPath: string;
	extraEnv: string;
}

/**
 * Stores the per-device settings under the plugin's local-storage keys, and in the running plugin, which reads them
 * only when it loads.
 */
export async function setLocal(local: LocalSettings) {
	await browser.executeObsidian(({ app }, id, local) => {
		app.saveLocalStorage("prosefix-path", local.prosefixPath);
		app.saveLocalStorage("prosefix-extra-path", local.extraPath);
		app.saveLocalStorage("prosefix-extra-env", local.extraEnv);
		const plugins = (app as unknown as { plugins: { plugins: Record<string, { local: LocalSettings }> } }).plugins;
		const plugin = plugins.plugins[id];
		if (plugin) plugin.local = { ...local };
	}, PLUGIN_ID, local);
}

/**
 * Points the plugin at the fake prosefix, with its state (started.log, calls.log, cache.json, config.toml) in
 * `stateDir` and any other FAKE_PROSEFIX_* variables in `env`. The extra PATH is this Node's folder, so the fake's
 * `#!/usr/bin/env node` finds a current Node whatever else is on the PATH.
 */
export async function useFakeProsefix(stateDir: string, env: Record<string, string> = {}) {
	const lines = Object.entries({ FAKE_PROSEFIX_STATE: stateDir, ...env }).map(([k, v]) => `${k}=${v}`);
	await setLocal({ prosefixPath: FAKE_PROSEFIX, extraPath: path.dirname(process.execPath), extraEnv: lines.join("\n") });
}

/** The first element matching `selector` whose text contains `text`. Waits for one to appear. */
export async function byText(selector: string, text: string): Promise<WebdriverIO.Element> {
	let found: WebdriverIO.Element | undefined;
	await browser.waitUntil(async () => {
		for (const el of await browser.$$(selector)) {
			if ((await el.getText()).includes(text)) {
				found = el;
				return true;
			}
		}
		return false;
	}, { timeoutMsg: `no ${selector} with text "${text}"` });
	return found as WebdriverIO.Element;
}

/** Whether `version` is at least `min` (dotted numbers), for specs that only apply to newer Obsidian. */
export function atLeast(version: string, min: string): boolean {
	const a = version.split(".").map(Number), b = min.split(".").map(Number);
	for (let i = 0; i < Math.max(a.length, b.length); i++)
		if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
	return true;
}
