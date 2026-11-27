import { browser, expect } from "@wdio/globals";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, before, beforeEach, describe, it } from "mocha";

import { byText, captureConsole, consoleErrors, notices, PLUGIN_ID, runCommand, settle, useFakeProsefix } from "../helpers";

// Runs on the fixture folder Drafts/ against the fake prosefix, and answers its questions in the panel. Each test
// starts from the notes' original texts, an empty answer cache and a new run, so it can be run on its own.

/** The plugin's parts the specs read. */
interface ProsefixPlugin {
	settings: { showRunDialog: boolean };
	fix(target: { path: string; isFolder: boolean }): Promise<void>;
	controller: {
		runs: Array<{ scope: string; state: string; notes: Array<{ path: string; questions: Array<{ key?: string }> }> }>;
		flush(): Promise<void>;
	};
}
type Host = { plugins: { plugins: Record<string, ProsefixPlugin> } };

const LAZY_LABEL = "Accept without reviewing (may contain errors)";
const FIXTURES = path.resolve("test/fixtures/fake-prosefix/notes");

interface Fixture {
	original: string;
	output: string;
}

function fixture(name: string): Fixture {
	return JSON.parse(readFileSync(path.join(FIXTURES, `${name}.json`), "utf8")) as Fixture;
}

const ESSAY = fixture("essay");
const NOTES = fixture("notes");
/** The vault's texts of the notes the fake changes. */
const ORIGINALS: Record<string, string> = { "Drafts/essay.md": ESSAY.original, "Drafts/notes.md": NOTES.original };

/** The newest run: the one the panel shows first, outside the "Older runs" folds. */
const NEWEST = ".prosefix-panel .prosefix-runs > .prosefix-run";
const PRACTISE_KEY = "7a1d4c8e2b6f9a0c3e5d7b91";

/** A card of the newest run, by its note and question key. */
function card(note: string, key: string): string {
	return `${NEWEST} .prosefix-card[data-card$="|Drafts/${note}|${key}"]`;
}

/** A note's text: the editor's when the note is open, otherwise the file's. */
async function noteText(file: string): Promise<string> {
	return browser.executeObsidian(async ({ app }, file) => {
		for (const leaf of app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view as unknown as { file?: { path: string }; editor?: { getValue(): string } };
			if (view.file?.path === file && view.editor) return view.editor.getValue();
		}
		const tfile = app.vault.getFileByPath(file);
		if (!tfile) throw new Error(`${file} is missing`);
		return app.vault.read(tfile);
	}, file);
}

/** Waits until no answer is waiting or being applied. */
async function idle() {
	await browser.executeObsidian(async ({ app }, id) => {
		await (app as unknown as Host).plugins.plugins[id]?.controller.flush();
	}, PLUGIN_ID);
}

/** Runs prosefix on Drafts/ from the plugin, as the folder command does after its picker, and waits for the end. */
async function fixDrafts() {
	await browser.executeObsidian(async ({ app }, id) => {
		await (app as unknown as Host).plugins.plugins[id]?.fix({ path: "Drafts", isFolder: true });
	}, PLUGIN_ID);
	await browser.$(`${NEWEST} .prosefix-applied`).waitForExist();
}

/** The open questions' keys in the newest run. */
async function openKeys(): Promise<string[]> {
	return browser.executeObsidian(({ app }, id) => {
		const run = (app as unknown as Host).plugins.plugins[id]?.controller.runs[0];
		return run?.notes.flatMap((n) => n.questions.map((q) => q.key ?? "")) ?? [];
	}, PLUGIN_ID);
}

describe("Runs", function() {
	before(async function() {
		await captureConsole();
		await browser.executeObsidian(({ app }, id) => {
			const plugin = (app as unknown as Host).plugins.plugins[id];
			if (plugin) plugin.settings.showRunDialog = false;
		}, PLUGIN_ID);
	});

	beforeEach(async function() {
		await idle();
		await useFakeProsefix(mkdtempSync(path.join(tmpdir(), "prosefix-e2e-")));
		// Closed notes, so the fake reads on disk what the plugin then writes, and the original texts back.
		await browser.executeObsidian(async ({ app }, originals) => {
			for (const leaf of app.workspace.getLeavesOfType("markdown")) leaf.detach();
			for (const [file, text] of Object.entries(originals)) {
				const tfile = app.vault.getFileByPath(file);
				if (!tfile) throw new Error(`${file} is missing`);
				await app.vault.modify(tfile, text);
			}
		}, ORIGINALS);
		await runCommand("open-panel");
		await browser.$(".prosefix-panel .prosefix-runs").waitForExist({ timeout: 10_000 });
	});

	afterEach(async function() {
		await settle();
		expect(await consoleErrors()).toEqual([]);
	});

	it("fixes a folder from the command", async function() {
		await runCommand("fix-folder");
		const input = browser.$(".prompt .prompt-input");
		await input.setValue("Drafts");
		await expect(browser.$(".prompt .suggestion-item.is-selected")).toHaveText("Drafts");
		await browser.keys("Enter");
		await browser.$(`${NEWEST} .prosefix-applied`).waitForExist();

		await expect(browser.$(`${NEWEST} .prosefix-run-title`)).toHaveText("Drafts/, 4 notes");
		await expect(browser.$(`${NEWEST} .prosefix-applied`)).toHaveText("✓ 3 changes applied");
		const names = await browser.$$(`${NEWEST} .prosefix-note-name`).map((el) => el.getText());
		expect(names).toEqual(["broken.md", "essay.md", "notes.md", "off.md"]);
		await expect(browser.$(`${NEWEST} .prosefix-note-status.mod-error`)).toHaveText(
			expect.stringContaining("This note's front matter"),
		);
		await expect(browser.$(`${NEWEST} .prosefix-note-status.mod-muted`)).toHaveText(
			expect.stringContaining("This note asks prosefix to leave it alone"),
		);
		expect(await noteText("Drafts/essay.md")).toBe(ESSAY.output);
		expect(await noteText("Drafts/notes.md")).toBe(NOTES.output);
	});

	it("answering with a number key rewrites the note", async function() {
		await fixDrafts();
		// Clicking the run's title gives the panel focus without opening a note. J moves to the second card, essay's
		// "practice or practise?", whose option 1 differs from the note's text.
		await browser.$(`${NEWEST} .prosefix-run-title`).click();
		await browser.keys("j");
		await expect(browser.$(card("essay.md", PRACTISE_KEY))).toHaveElementClass("is-current");
		await browser.keys("1");
		await browser.waitUntil(async () => (await noteText("Drafts/essay.md")).includes("Please practice the speech"), {
			timeoutMsg: "the answer was not written",
		});
		await idle();
		await expect(browser.$(card("essay.md", PRACTISE_KEY))).not.toExist();
		expect(await openKeys()).not.toContain(PRACTISE_KEY);
	});

	it("clicking a card highlights the words", async function() {
		await fixDrafts();
		// essay's "licence or license?" follows an emoji, so its offsets are UTF-16 ones.
		await browser.$(`${card("essay.md", "3b9e0c1d2a4f5e6a7b8c9d0e")} .prosefix-card-question`).click();
		const highlight = browser.$(".workspace-leaf .prosefix-highlight");
		await highlight.waitForExist();
		await expect(highlight).toHaveText("licence");
		const marked = await browser.$(`${card("essay.md", "3b9e0c1d2a4f5e6a7b8c9d0e")} mark`).getText();
		expect(marked).toBe("licence");
	});

	it("Edit… stores your own words", async function() {
		await fixDrafts();
		await browser.$(`${card("notes.md", "c4e8a2f6b0d1957e3a8c6b24")} button[aria-label="Write it your way (E)"]`).click();
		const input = browser.$(".modal .prosefix-edit-input");
		await expect(input).toHaveValue("licence");
		await input.setValue("permit");
		await browser.keys("Enter");
		await browser.waitUntil(async () => (await noteText("Drafts/notes.md")).includes("review the permit terms"), {
			timeoutMsg: "the edited answer was not written",
		});
		await idle();
		await expect(browser.$(card("notes.md", "c4e8a2f6b0d1957e3a8c6b24"))).not.toExist();
	});

	it("accept without reviewing", async function() {
		await fixDrafts();
		const lazy = browser.$(".prosefix-panel .prosefix-lazy");
		await expect(lazy).toHaveText(LAZY_LABEL);
		await lazy.click();
		await idle();
		// essay's practise question has no suggestion, so it alone stays.
		expect(await openKeys()).toEqual([PRACTISE_KEY]);
		const cards = await browser.$$(`${NEWEST} .prosefix-card`).map((el) => el.$(".prosefix-card-question").getText());
		expect(cards).toEqual(["practice or practise?"]);
		expect(await notices()).toContain("1 question had no suggestion and is still open.");
		// Both suggestions keep the note's word.
		expect(await noteText("Drafts/essay.md")).toBe(ESSAY.output);
		expect(await noteText("Drafts/notes.md")).toBe(NOTES.output);
	});

	it("undo run restores the notes", async function() {
		await fixDrafts();
		expect(await noteText("Drafts/essay.md")).toBe(ESSAY.output);
		await (await byText(`${NEWEST} .prosefix-run-actions button`, "Undo run")).click();
		await browser.waitUntil(async () => (await noteText("Drafts/essay.md")) === ESSAY.original, {
			timeoutMsg: "essay.md was not restored",
		});
		expect(await noteText("Drafts/notes.md")).toBe(NOTES.original);
		expect(await notices()).toContain("Restored 2 notes.");
	});

	it("review all lists the changes", async function() {
		await fixDrafts();
		await (await byText(`${NEWEST} .prosefix-run-actions button`, "Review all")).click();
		const modal = browser.$(".modal.prosefix-review-modal");
		await modal.waitForExist();
		const notes = await modal.$$(".prosefix-review-note").map(async (el) => ({
			name: await el.$(".prosefix-note-name").getText(),
			changes: await el.$$(".prosefix-change").map(async (c) => `${await c.$("del").getText()} → ${await c.$("ins").getText()}`),
		}));
		expect(notes).toEqual([
			{ name: "essay.md", changes: ["color → colour", "recieve → receive"] },
			{ name: "notes.md", changes: ["teh → the"] },
		]);
		await browser.keys("Escape");
		await modal.waitForExist({ reverse: true });
	});
});
