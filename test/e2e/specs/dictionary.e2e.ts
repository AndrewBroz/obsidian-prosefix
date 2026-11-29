import { browser, expect } from "@wdio/globals";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "mocha";
import { obsidianPage } from "wdio-obsidian-service";

import { ACTIVE_LEAF, captureConsole, consoleErrors, notices, openNote, PLUGIN_ID, runCommand, settle, useFakeProsefix } from "../helpers";

// "Add to dictionary" and the Accepted words setting, against the fake prosefix. Dictionary/words.md has two spelling
// flags on "Zettelkasten", a spelling question on "Obsidan", and a spelling change of "Neovim" to "Nevin".
// Dictionary/table-words.md has the same change and an "Obsidan" flag in a table. The fake leaves out spelling items
// about words in the accept file that the vault's prosefix.toml names, as prosefix does.

interface ProsefixPlugin {
	settings: { showRunDialog: boolean };
	fix(target: { path: string; isFolder: boolean }): Promise<void>;
	controller: {
		runs: Array<{ id: string; state: string; notes: Array<{ notes: unknown[]; dismissed: number[]; questions: unknown[] }> }>;
		flush(): Promise<void>;
	};
}
type Host = { plugins: { plugins: Record<string, ProsefixPlugin> } };
type Tab = { containerEl: HTMLElement };
type Settings = { open(): void; close(): void; openTabById(id: string): void; activeTab: Tab | null };

const WORDS = "Dictionary/words.md";
const TABLE = "Dictionary/table-words.md";

/** The fixtures' texts before prosefix ran. */
function original(name: string): string {
	return (JSON.parse(readFileSync(path.resolve(`test/fixtures/fake-prosefix/notes/${name}.json`), "utf8")) as { original: string }).original;
}
const ORIGINALS = { [WORDS]: original("words"), [TABLE]: original("table-words") };
const NEWEST = ".prosefix-panel .prosefix-runs > .prosefix-run";

/** Runs prosefix on a note (words.md by default) and waits until the panel has drawn the finished run. */
async function fixWords(file = WORDS) {
	await browser.executeObsidian(async ({ app }, id, file) => {
		const plugin = (app as unknown as Host).plugins.plugins[id];
		await plugin?.fix({ path: file, isFolder: false });
		await plugin?.controller.flush();
	}, PLUGIN_ID, file);
	await browser.waitUntil(() => browser.executeObsidian(({ app }, id) => {
		const run = (app as unknown as Host).plugins.plugins[id]?.controller.runs[0];
		return run !== undefined && run.state !== "running" &&
			document.querySelector(`.prosefix-panel .prosefix-runs > .prosefix-run[data-run="${run.id}"]`) !== null;
	}, PLUGIN_ID), { timeoutMsg: "the panel didn't draw the finished run" });
}

/** The newest run's open flags and questions in words.md. */
async function open(): Promise<{ flags: number; questions: number }> {
	return browser.executeObsidian(({ app }, id) => {
		const note = (app as unknown as Host).plugins.plugins[id]?.controller.runs[0]?.notes[0];
		return { flags: (note?.notes.length ?? 0) - (note?.dismissed.length ?? 0), questions: note?.questions.length ?? 0 };
	}, PLUGIN_ID);
}

/** A vault note's text, as the editor holds it when it is open. */
async function noteText(file: string): Promise<string> {
	return browser.executeObsidian(async ({ app }, file) => {
		const tfile = app.vault.getFileByPath(file);
		if (!tfile) throw new Error(`${file} is missing`);
		return app.vault.read(tfile);
	}, file);
}

/** A vault file's text, or null when it is missing. Dot-folders aren't indexed, so it reads through the adapter. */
async function vaultFile(file: string): Promise<string | null> {
	return browser.executeObsidian(async ({ app }, file) =>
		(await app.vault.adapter.exists(file)) ? app.vault.adapter.read(file) : null, file);
}

describe("Dictionary", function() {
	beforeEach(async function() {
		await captureConsole();
		await useFakeProsefix(mkdtempSync(path.join(tmpdir(), "prosefix-e2e-")));
		// The vault copy lives for the whole spec file, so each test starts without settings or accepted words.
		await browser.executeObsidian(async ({ app }, id, originals) => {
			const plugin = (app as unknown as Host).plugins.plugins[id];
			if (plugin) plugin.settings.showRunDialog = false;
			for (const leaf of app.workspace.getLeavesOfType("markdown")) leaf.detach();
			for (const [file, text] of Object.entries(originals)) {
				const tfile = app.vault.getFileByPath(file);
				if (!tfile) throw new Error(`${file} is missing`);
				await app.vault.modify(tfile, text);
			}
			if (await app.vault.adapter.exists("prosefix.toml")) await app.vault.adapter.remove("prosefix.toml");
			if (await app.vault.adapter.exists(".prosefix")) await app.vault.adapter.rmdir(".prosefix", true);
		}, PLUGIN_ID, ORIGINALS);
		await runCommand("open-panel");
		await browser.$(".prosefix-panel .prosefix-runs").waitForExist({ timeout: 10_000 });
	});

	afterEach(async function() {
		await settle();
		expect(await consoleErrors()).toEqual([]);
	});

	it("adds a question's word and a flag's word from the panel, and a re-run raises neither", async function() {
		await fixWords();
		expect(await open()).toEqual({ flags: 2, questions: 1 });

		await browser.$(`${NEWEST} .prosefix-card .prosefix-add-word`).click();
		await browser.waitUntil(async () => (await notices()).includes("Added “Obsidan” to the dictionary."),
			{ timeoutMsg: "no notice for Obsidan" });
		expect(await vaultFile("prosefix.toml")).toBe('accept_file = ".prosefix/accept.txt"\n');
		expect(await vaultFile(".prosefix/accept.txt")).toBe("Obsidan\n");
		await browser.waitUntil(async () => (await open()).questions === 0, { timeoutMsg: "the question stayed open" });

		// Both flags are about the same word, so one click settles both.
		await browser.$(`${NEWEST} .prosefix-notes .prosefix-add-word`, { strict: false }).click();
		await browser.waitUntil(async () => (await open()).flags === 0, { timeoutMsg: "the flags stayed open" });
		expect(await vaultFile(".prosefix/accept.txt")).toBe("Obsidan\nZettelkasten\n");
		await expect(browser.$(`${NEWEST} .prosefix-notes`)).not.toExist();

		await fixWords();
		expect(await open()).toEqual({ flags: 0, questions: 0 });
	});

	it("adds a flag's word from its popover in the note, and keeps an existing settings file", async function() {
		await browser.executeObsidian(({ app }) => app.vault.adapter.write("prosefix.toml", 'target = "uk"\n'));
		await fixWords();
		await openNote(WORDS);
		await browser.waitUntil(async () => (await browser.$$(`${ACTIVE_LEAF} .prosefix-flag-mark`)).length === 2,
			{ timeoutMsg: "the flags weren't marked" });
		await browser.$(`${ACTIVE_LEAF} .prosefix-flag-badge`, { strict: false }).click();
		await browser.$(".prosefix-mark-tooltip").$("button=Add to dictionary").click();
		await browser.waitUntil(async () => (await browser.$$(`${ACTIVE_LEAF} .prosefix-flag-mark`)).length === 0,
			{ timeoutMsg: "the flags stayed marked" });
		expect(await vaultFile("prosefix.toml")).toBe('target = "uk"\naccept_file = ".prosefix/accept.txt"\n');
		expect(await vaultFile(".prosefix/accept.txt")).toBe("Zettelkasten\n");
	});

	it("adds the word a spelling change replaced from the change's popover, and undoes the change", async function() {
		await fixWords();
		await openNote(WORDS);
		const mark = browser.$(`${ACTIVE_LEAF} .prosefix-change-mark`);
		await mark.waitForExist({ timeoutMsg: "the change wasn't marked" });
		await mark.click();
		await browser.$(".prosefix-mark-tooltip").$("button=Add to dictionary").click();
		await browser.waitUntil(async () => (await noteText(WORDS)).includes("Neovim"), { timeoutMsg: "the change wasn't undone" });
		expect(await vaultFile(".prosefix/accept.txt")).toBe("Neovim\n");
		await browser.waitUntil(async () => (await notices()).includes("Added \u201cNeovim\u201d to the dictionary. Undid 1 change."),
			{ timeoutMsg: "no notice for Neovim" });
	});

	it("adds words from a table's popovers", async function() {
		await fixWords(TABLE);
		// openNote waits for one editor, and each table cell has its own. Live preview is the default mode.
		await obsidianPage.openFile(TABLE);
		/** Clicks the middle of the first range of a table highlight, as a person would. */
		const clickHighlight = async (name: string) => {
			let point: { x: number; y: number } | null = null;
			await browser.waitUntil(async () => {
				point = await browser.execute((name) => {
					const range = [...(CSS.highlights.get(name) ?? [])][0] as Range | undefined;
					const rect = range?.getBoundingClientRect();
					return rect ? { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) } : null;
				}, name);
				return point !== null;
			}, { timeoutMsg: `no ${name} highlight in the table` });
			const { x, y } = point as unknown as { x: number; y: number };
			await browser.action("pointer").move({ x, y, origin: "viewport" }).down().up().perform();
			await browser.$(".prosefix-table-popover").$("button=Add to dictionary").click();
		};

		await clickHighlight("prosefix-change");
		await browser.waitUntil(async () => (await noteText(TABLE)).includes("Neovim"), { timeoutMsg: "the change wasn't undone" });
		await clickHighlight("prosefix-flag");
		await browser.waitUntil(async () => (await open()).flags === 0, { timeoutMsg: "the flag stayed open" });
		expect(await vaultFile(".prosefix/accept.txt")).toBe("Neovim\nObsidan\n");
	});

	it("shows the accept file in settings, and saves what is typed there", async function() {
		await browser.executeObsidian(async ({ app }) => {
			await app.vault.adapter.write("prosefix.toml", 'accept_file = "house.txt"\n');
			await app.vault.adapter.write("house.txt", "# house terms\nObsidian\n");
		});
		const shown = await browser.executeObsidian(async ({ app }, id) => {
			const setting = (app as unknown as { setting: Settings }).setting;
			setting.open();
			setting.openTabById(id);
			const box = () => setting.activeTab?.containerEl.querySelector<HTMLTextAreaElement>("textarea.prosefix-accepted-words");
			for (let i = 0; i < 50 && (box()?.disabled ?? true); i++) await new Promise((r) => window.setTimeout(r, 100));
			const el = box();
			const before = el?.value ?? null;
			if (el) {
				el.value = "# house terms\nObsidian\nZettelkasten";
				el.dispatchEvent(new Event("input"));
				el.dispatchEvent(new FocusEvent("blur"));
			}
			return before;
		}, PLUGIN_ID);
		expect(shown).toBe("# house terms\nObsidian\n");
		await browser.waitUntil(async () => (await vaultFile("house.txt")) === "# house terms\nObsidian\nZettelkasten\n",
			{ timeoutMsg: "the accept file wasn't saved" });
		await browser.executeObsidian(({ app }) => {
			(app as unknown as { setting: Settings }).setting.close();
		});
		expect(await vaultFile("prosefix.toml")).toBe('accept_file = "house.txt"\n');
	});
});
