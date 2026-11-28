import { browser, expect } from "@wdio/globals";
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "mocha";

import {
	byText, captureConsole, clearNotices, consoleErrors, FAKE_PROSEFIX, PLUGIN_ID, setLocal, settle, useFakeProsefix,
} from "../helpers";

// The guided setup in the panel and the status in settings, against the fake prosefix. Each test sets up the
// prosefix it needs, with its own state folder, and shows the setup again, so it can run on its own.

const PANEL = ".prosefix-panel";
/** A made-up key. The fake accepts any key for a hosted provider. */
const KEY = "sk-e2e-not-a-real-key";

interface Call {
	argv: string[];
	stdin: string;
}

type Host = {
	plugins: {
		plugins: Record<string, {
			fix(target: { path: string; isFolder: boolean }): Promise<void>; showSetup(): Promise<void>; controller: { runs: unknown[] };
		}>;
	};
};

/** The plugin remembers prosefix's version until the executable changes, so a new fake version needs a touch. */
function touchFake() {
	const now = new Date();
	utimesSync(FAKE_PROSEFIX, now, now);
}

/** Shows the guided setup in the panel, which checks prosefix again. */
async function showSetup() {
	await browser.executeObsidian(async ({ app }, id) => {
		await (app as unknown as Host).plugins.plugins[id]?.showSetup();
	}, PLUGIN_ID);
}

function newState(): string {
	return mkdtempSync(path.join(tmpdir(), "prosefix-e2e-"));
}

/** The endpoint doctor-model-error reports: set up, but not usable. */
const SERVED = { url: "https://llm.example.test/v1", model: "served-model" };

/** Writes the fake's config.toml, as its --setup does, with the made-up key. */
function writeConfig(state: string, config: { url: string; model: string }) {
	const lines = [`url = ${JSON.stringify(config.url)}`, `model = ${JSON.stringify(config.model)}`, `api_key = ${JSON.stringify(KEY)}`];
	writeFileSync(path.join(state, "config.toml"), `${lines.join("\n")}\n`);
}

/** Opens the model step for a prosefix set up with SERVED, whose server lists only "stale-model". */
async function showServedModelStep(state: string) {
	await useFakeProsefix(state, { FAKE_PROSEFIX_DOCTOR: "doctor-model-error", FAKE_PROSEFIX_MODELS: "stale-model" });
	await showSetup();
	await expect(browser.$(`${PANEL} h3`)).toHaveText("Choose a language model", { wait: 10_000 });
}

/**
 * The status row whose text contains `label`, or null before it is drawn. Obsidian 1.15 opens settings in a window
 * of its own, out of the driver's reach, so the page reads the row.
 */
async function statusRow(label: string) {
	return browser.executeObsidian(({ app }, label) => {
		const tab = (app as unknown as { setting: { activeTab: { containerEl: HTMLElement } | null } }).setting.activeTab;
		const rows = Array.from(tab?.containerEl.querySelectorAll(".prosefix-status-row") ?? []);
		const found = rows.find((r) => r.textContent?.includes(label));
		if (!found) return null;
		return {
			mark: found.querySelector(".prosefix-status-mark")?.textContent,
			command: found.querySelector(".prosefix-command code")?.textContent,
			// Not `error`: WebDriver reads a returned object with an `error` key as a failed command.
			message: found.querySelector(".prosefix-error")?.textContent,
			details: found.querySelector("details pre")?.textContent,
			open: found.querySelector("details")?.open,
		};
	}, label);
}

/** How many runs the plugin holds. */
async function runCount(): Promise<number> {
	return browser.executeObsidian(({ app }, id) => (app as unknown as Host).plugins.plugins[id]?.controller.runs.length ?? 0, PLUGIN_ID);
}

describe("Setup", function() {
	/** The HOME for this spec: a folder without prosefix in it. */
	const home = newState();
	/** HOME and PATH as they were, or null until `before` has read them. */
	let saved: { home?: string; path?: string } | null = null;

	before(async function() {
		await captureConsole();
		// prosefix may be installed on this Mac, in ~/.local/bin or on the PATH. The plugin looks there too, so for
		// this spec its process gets a HOME without one and a PATH without either.
		saved = await browser.execute((home) => {
			const before = { home: process.env.HOME, path: process.env.PATH };
			process.env.HOME = home;
			process.env.PATH = "/usr/bin:/bin";
			return before;
		}, home);
	});

	after(async function() {
		if (!saved) return;
		// Assigning undefined to process.env stores the string "undefined", so a variable that was unset is deleted.
		await browser.execute((saved) => {
			if (saved.home === undefined) delete process.env.HOME;
			else process.env.HOME = saved.home;
			if (saved.path === undefined) delete process.env.PATH;
			else process.env.PATH = saved.path;
		}, saved);
	});

	beforeEach(async function() {
		await clearNotices();
	});

	afterEach(async function() {
		await settle();
		expect(await consoleErrors()).toEqual([]);
	});

	it("shows guided setup when prosefix is missing", async function() {
		await setLocal({ prosefixPath: "", extraPath: "", extraEnv: "" });
		await showSetup();
		await expect(browser.$(`${PANEL} h3`)).toHaveText("Install prosefix", { wait: 10_000 });
		// With Homebrew found, the command names brew by its full path, so it works before brew is on the PATH.
		const command = browser.$(`${PANEL} .prosefix-command`);
		await expect(command.$("code")).toHaveText(expect.stringContaining("brew install andrewbroz/tap/prosefix"));
		await expect(command.$("button")).toHaveText("Copy");
	});

	it("moves on by itself once prosefix appears", async function() {
		await setLocal({ prosefixPath: "", extraPath: "", extraEnv: "" });
		await showSetup();
		await expect(browser.$(`${PANEL} h3`)).toHaveText("Install prosefix", { wait: 10_000 });
		// The next step chooses the language model, as this doctor report has none.
		await useFakeProsefix(newState(), { FAKE_PROSEFIX_DOCTOR: "doctor-no-model" });
		await expect(browser.$(`${PANEL} h3`)).toHaveText("Choose a language model", { wait: 5000 });
	});

	it("has drawn the setup again when showing it resolves", async function() {
		await useFakeProsefix(newState(), { FAKE_PROSEFIX_DOCTOR: "doctor-no-model" });
		await showSetup();
		await expect(browser.$(`${PANEL} h3`)).toHaveText("Choose a language model", { wait: 10_000 });
		// Showing it again checks again. What is on screen when that resolves must stay, or a test (or a user) acts on
		// a screen that is about to be replaced.
		const stayed = await browser.executeObsidian(async ({ app }, id) => {
			await (app as unknown as Host).plugins.plugins[id]?.showSetup();
			const provider = document.querySelector(".prosefix-panel .prosefix-provider");
			await new Promise((resolve) => window.setTimeout(resolve, 1500));
			return provider?.isConnected ?? false;
		}, PLUGIN_ID);
		expect(stayed).toBe(true);
	});

	it("status lists the missing tool", async function() {
		await useFakeProsefix(newState());
		await browser.executeObsidian(({ app }, id) => {
			const setting = (app as unknown as { setting: { open(): void; openTabById(id: string): void } }).setting;
			setting.open();
			setting.openTabById(id);
		}, PLUGIN_ID);
		await browser.waitUntil(async () => (await statusRow("LanguageTool")) !== null, { timeoutMsg: "no LanguageTool row" });
		expect(await statusRow("LanguageTool")).toMatchObject({ mark: "✗", command: "brew install languagetool" });
		await browser.executeObsidian(({ app }) => {
			(app as unknown as { setting: { close(): void } }).setting.close();
		});
	});

	it("model setup tests and saves with the key on stdin", async function() {
		const state = newState();
		await useFakeProsefix(state, { FAKE_PROSEFIX_DOCTOR: "doctor-no-model" });
		await showSetup();
		await expect(browser.$(`${PANEL} h3`)).toHaveText("Choose a language model", { wait: 10_000 });
		await (await byText(`${PANEL} .prosefix-provider`, "OpenAI")).click();
		await browser.$(`${PANEL} input[type="password"]`).setValue(KEY);
		await (await byText(`${PANEL} .prosefix-model-body button`, "Test")).click();
		const select = browser.$(`${PANEL} select.dropdown`);
		await select.waitForExist();
		const options = await select.$$("option").map((o) => o.getText());
		expect(options).toContain("small-1");
		await select.selectByVisibleText("small-1");
		await (await byText(`${PANEL} .prosefix-actions button`, "Save")).click();
		// Saving finishes setup, and the panel moves on to the runs.
		await browser.$(`${PANEL} .prosefix-runs`).waitForExist();

		const calls = readFileSync(path.join(state, "calls.log"), "utf8").trim().split("\n")
			.map((line) => JSON.parse(line) as Call);
		const keyed = calls.filter((c) => c.argv.includes("--key-stdin"));
		// argv[0] is the call's mode.
		expect(keyed.map((c) => c.argv[0])).toEqual(expect.arrayContaining(["--check-endpoint", "--setup"]));
		for (const call of keyed) expect(call.stdin.split("\n")[0]).toBe(KEY);
		expect(calls.filter((c) => c.argv.some((a) => a.includes(KEY)))).toEqual([]);
		const config = path.join(state, "config.toml");
		expect(existsSync(config)).toBe(true);
		expect(readFileSync(config, "utf8")).toContain('model = "small-1"');
	});

	it("keeps the model prosefix is set up with when the server doesn't list it", async function() {
		const state = newState();
		writeConfig(state, SERVED);
		await showServedModelStep(state);
		// The URL is prosefix's own, so the saved key is used and the test runs at once.
		const select = browser.$(`${PANEL} select.dropdown`);
		await select.waitForExist({ timeout: 10_000 });
		expect(await select.$$("option").map((o) => o.getText())).toEqual(["served-model (current)", "stale-model", "Other model…"]);
		expect(await select.getValue()).toBe("served-model");
		await (await byText(`${PANEL} .prosefix-actions button`, "Save")).click();
		await browser.$(`${PANEL} .prosefix-runs`).waitForExist();
		expect(readFileSync(path.join(state, "config.toml"), "utf8")).toContain('model = "served-model"');
	});

	it("saves a model name typed under Other model…", async function() {
		const state = newState();
		writeConfig(state, SERVED);
		await showServedModelStep(state);
		const select = browser.$(`${PANEL} select.dropdown`);
		await select.waitForExist({ timeout: 10_000 });
		const typed = browser.$(`${PANEL} .prosefix-model-body input[type="text"]`);
		await expect(typed).not.toBeDisplayed();
		await select.selectByVisibleText("Other model…");
		await expect(typed).toBeDisplayed();
		await typed.setValue("typed-model");
		await (await byText(`${PANEL} .prosefix-actions button`, "Save")).click();
		await browser.$(`${PANEL} .prosefix-runs`).waitForExist();
		expect(readFileSync(path.join(state, "config.toml"), "utf8")).toContain('model = "typed-model"');
	});

	it("asks for the key again after a refusal, also after the URL is edited away and back", async function() {
		// No saved key: the server refuses the test that runs at once.
		const state = newState();
		await showServedModelStep(state);
		await byText(`${PANEL} .prosefix-error`, "The saved key didn't work. Enter the key again.");
		const key = browser.$(`${PANEL} input[type="password"]`);
		await expect(key).toBeDisplayed();
		await key.setValue(KEY);
		// Editing the URL away and back keeps the key field, and the key typed in it.
		const url = browser.$(`${PANEL} input[type="url"]`);
		await url.addValue("x");
		await browser.keys("Backspace");
		await expect(url).toHaveValue(SERVED.url);
		await expect(key).toBeDisplayed();
		await (await byText(`${PANEL} .prosefix-model-body button`, "Test")).click();
		await browser.$(`${PANEL} select.dropdown`).waitForExist();
		const calls = readFileSync(path.join(state, "calls.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Call);
		const last = calls.filter((c) => c.argv.includes("--check-endpoint")).at(-1);
		expect(last?.argv).toContain("--key-stdin");
		expect(last?.stdin.split("\n")[0]).toBe(KEY);
	});

	it("status puts prosefix's endpoint error behind Show details", async function() {
		await useFakeProsefix(newState(), { FAKE_PROSEFIX_DOCTOR: "doctor-model-error" });
		await browser.executeObsidian(({ app }, id) => {
			const setting = (app as unknown as { setting: { open(): void; openTabById(id: string): void } }).setting;
			setting.open();
			setting.openTabById(id);
		}, PLUGIN_ID);
		await browser.waitUntil(async () => (await statusRow("Language model")) !== null, { timeoutMsg: "no language model row" });
		expect(await statusRow("Language model")).toMatchObject({
			message: "prosefix can't use the language model it is set up with.",
			details: "the API key variable PROSEFIX_LLM_API_KEY is not set",
			open: false,
		});
		await browser.executeObsidian(({ app }) => {
			(app as unknown as { setting: { close(): void } }).setting.close();
		});
	});

	it("offers a reinstall when prosefix can't report its version, and starts no run", async function() {
		const state = newState();
		await useFakeProsefix(state, { FAKE_PROSEFIX_VERSION: "unknown" });
		touchFake();
		const before = await runCount();
		await browser.executeObsidian(async ({ app }, id) => {
			await (app as unknown as Host).plugins.plugins[id]?.fix({ path: "Drafts/essay.md", isFolder: false });
		}, PLUGIN_ID);
		await expect(browser.$(`${PANEL} h3`)).toHaveText("Reinstall prosefix", { wait: 10_000 });
		// The fake isn't next to brew, so the command is uv's.
		await expect(browser.$(`${PANEL} .prosefix-command code`)).toHaveText("uv tool install --reinstall prosefix");
		// The details are folded, so their text is read from the DOM.
		expect(await browser.$(`${PANEL} details pre`).getProperty("textContent")).toContain("prosefix unknown");
		expect(await runCount()).toBe(before);

		// Once it reports a version again, the step moves on by itself.
		await useFakeProsefix(state);
		touchFake();
		await browser.$(`${PANEL} .prosefix-runs`).waitForExist({ timeout: 10_000 });
	});
});
