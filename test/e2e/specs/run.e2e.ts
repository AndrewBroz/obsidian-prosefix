import { browser, expect } from "@wdio/globals";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "mocha";

import {
	ACTIVE_LEAF, byText, captureConsole, consoleErrors, notices, openNote, PLUGIN_ID, reloadPlugin, runCommand, settle, useFakeProsefix,
} from "../helpers";

// Runs on the fixture folder Drafts/ against the fake prosefix, and answers its questions in the panel. Each test
// starts from the notes' original texts, an empty answer cache and a new run, so it can be run on its own.

/** The plugin's parts the specs read. */
interface ProsefixPlugin {
	settings: { showRunDialog: boolean };
	fix(target: { path: string; isFolder: boolean }): Promise<void>;
	controller: {
		runs: Array<{ id: string; scope: string; state: string; notes: Array<{ path: string; questions: Array<{ key?: string }> }> }>;
		flush(): Promise<void>;
	};
}
type Host = { plugins: { plugins: Record<string, ProsefixPlugin> } };

const LAZY_LABEL = "Accept all without reviewing (may contain errors)";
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
const CRLF = fixture("crlf");
/** Seven changes on one line, for undoing one of them. */
const LATE = fixture("late");
const ORIGINALS: Record<string, string> = {
	"Drafts/essay.md": ESSAY.original, "Drafts/notes.md": NOTES.original, "CRLF/crlf.md": CRLF.original,
	"Undo/late.md": LATE.original,
};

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
	await fixPath("Drafts", true);
}

/** Runs prosefix on a note or folder from the plugin, and waits until the panel has drawn the finished run. */
async function fixPath(path: string, isFolder = false) {
	await browser.executeObsidian(async ({ app }, id, path, isFolder) => {
		await (app as unknown as Host).plugins.plugins[id]?.fix({ path, isFolder });
	}, PLUGIN_ID, path, isFolder);
	await panelShowsNewest();
}

/**
 * Waits until the panel shows the newest run as finished. The panel draws on the frame after a change, so until then
 * it still shows the run before, whose buttons and cards a test must not act on.
 */
async function panelShowsNewest() {
	await browser.waitUntil(() => browser.executeObsidian(({ app }, id) => {
		const run = (app as unknown as Host).plugins.plugins[id]?.controller.runs[0];
		if (!run || run.state === "running") return false;
		const drawn = document.querySelector(`.prosefix-panel .prosefix-runs > .prosefix-run[data-run="${run.id}"]`);
		// A running run is drawn with its progress bar.
		return drawn !== null && drawn.querySelector(".prosefix-bar") === null;
	}, PLUGIN_ID), { timeoutMsg: "the panel didn't draw the finished run" });
}

/** The newest run's id, or undefined before the first run. */
async function newestId(): Promise<string | undefined> {
	return browser.executeObsidian(({ app }, id) => (app as unknown as Host).plugins.plugins[id]?.controller.runs[0]?.id, PLUGIN_ID);
}

/**
 * Waits until the newest run's summary reads `text`, or contains it with `part`. It reads in one step in the page:
 * the panel may redraw between two reads, which replaces the element a test is holding.
 */
async function summarySays(text: string, part = false) {
	await browser.waitUntil(async () => {
		const said = await browser.execute((selector) => document.querySelector(selector)?.textContent?.trim() ?? "",
			`${NEWEST} .prosefix-applied`);
		return part ? said.includes(text) : said === text;
	}, { timeoutMsg: `the run's summary didn't say "${text}"` });
}

/** Waits until a run newer than the one with id `before` has ended, and the panel has drawn it. */
async function nextRunEnds(before: string | undefined) {
	await browser.waitUntil(() => browser.executeObsidian(({ app }, id, before) => {
		const run = (app as unknown as Host).plugins.plugins[id]?.controller.runs[0];
		return run !== undefined && run.id !== before && run.state !== "running";
	}, PLUGIN_ID, before), { timeoutMsg: "the run didn't end" });
	await panelShowsNewest();
}

/** The argv of each call of the fake, as it started. The version check and the runs are among them. */
function started(state: string): string[][] {
	const log = path.join(state, "started.log");
	if (!existsSync(log)) return [];
	return readFileSync(log, "utf8").trim().split("\n").map((line) => (JSON.parse(line) as { argv: string[] }).argv);
}

/** Sets the text of the open essay's editor, as typing does: the file on disk is saved later. */
async function setEssayEditor(text: string) {
	await browser.executeObsidian(({ app }, text) => {
		for (const leaf of app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view as unknown as { file?: { path: string }; editor?: { setValue(text: string): void } };
			if (view.file?.path === "Drafts/essay.md" && view.editor) {
				view.editor.setValue(text);
				return;
			}
		}
		throw new Error("essay.md isn't open");
	}, text);
}

/** Waits for a notice. Undo shows its notice after it has saved the run, a moment after the note is restored. */
async function noticeShown(text: string) {
	await browser.waitUntil(async () => (await notices()).includes(text), { timeoutMsg: `no notice "${text}"` });
}

/** The open questions' keys in the newest run. */
async function openKeys(): Promise<string[]> {
	return browser.executeObsidian(({ app }, id) => {
		const run = (app as unknown as Host).plugins.plugins[id]?.controller.runs[0];
		return run?.notes.flatMap((n) => n.questions.map((q) => q.key ?? "")) ?? [];
	}, PLUGIN_ID);
}

describe("Runs", function() {
	// Each test runs without the run dialog, unless it turns it on itself.
	beforeEach(async function() {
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
		// A folder run can take longer than the default wait on a cold start.
		await browser.$(`${NEWEST} .prosefix-applied`).waitForExist({ timeout: 20_000 });

		await expect(browser.$(`${NEWEST} .prosefix-run-title`)).toHaveText("Drafts/, 4 notes");
		await summarySays("✓ 3 changes applied");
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

	it("lists each note's changes, opens them for the note in the editor, and undoes one there", async function() {
		await runCommand("fix-folder");
		await browser.$(".prompt .prompt-input").setValue("Drafts");
		await expect(browser.$(".prompt .suggestion-item.is-selected")).toHaveText("Drafts");
		await browser.keys("Enter");
		// A folder run can take longer than the default wait on a cold start.
		await browser.$(`${NEWEST} .prosefix-applied`).waitForExist({ timeout: 20_000 });

		const changes = browser.$(`${NEWEST} [data-note="Drafts/essay.md"] details.prosefix-note-changes`);
		await expect(changes).toExist();
		expect(await changes.getAttribute("open")).toBeNull();
		await openNote("Drafts/essay.md");
		await browser.waitUntil(async () => (await changes.getAttribute("open")) !== null);
		const before = await noteText("Drafts/essay.md");
		await changes.$("li:first-child").$("button=Undo").click();
		await browser.waitUntil(async () => (await noteText("Drafts/essay.md")) !== before);
		await expect(changes.$("li:first-child").$("button=Redo")).toExist();
		await expect(changes.$("summary")).toHaveText(expect.stringContaining("1 undone"));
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
		await expect(highlight).toHaveText("license");
		const marked = await browser.$(`${card("essay.md", "3b9e0c1d2a4f5e6a7b8c9d0e")} mark`).getText();
		expect(marked).toBe("license");
	});

	it("each card shows the rule that settles it", async function() {
		const before = await newestId();
		await browser.executeObsidian(async ({ app }, id) => {
			await (app as unknown as Host).plugins.plugins[id]?.fix({ path: "Rules/rules.md", isFolder: false });
		}, PLUGIN_ID);
		await nextRunEnds(before);
		const cards = await browser.$$(`${NEWEST} .prosefix-card`).map(async (el) => ({
			question: await el.$(".prosefix-card-question").getText(),
			explain: await el.$(".prosefix-card-explain").getText(),
			options: await el.$$(".prosefix-option span:last-child").map((o) => o.getText()),
		}));
		// prosefix builds each message from the words; the card builds its own question from them instead.
		expect(cards.map((c) => c.question)).toEqual(["Which is right here?", "Which is right here?", "Which word fits here?"]);
		expect(cards.map((c) => c.explain)).toEqual([
			expect.stringContaining("Oxford style puts a comma before the last item"),
			expect.stringContaining("In British English, a comma goes inside the closing quote"),
			expect.stringContaining("The word ‘the’ appears twice in a row."),
		]);
		// Punctuation and short options show in place; a longer option with letters stays bare.
		expect(cards.map((c) => c.options)).toEqual([
			["stoves, and"], ["…weekend”, and…", "…weekend,” and…"], ["The guide…"],
		]);
	});

	it("says when the language model didn't answer, with prosefix's error behind Show details", async function() {
		await useFakeProsefix(mkdtempSync(path.join(tmpdir(), "prosefix-e2e-")), { FAKE_PROSEFIX_MODEL_ERROR: "Cannot connect" });
		await fixDrafts();
		const box = await byText(`${NEWEST} .prosefix-faint`, "The language model didn't answer");
		expect(await box.$("details pre").getProperty("textContent")).toBe("custom returned HTTP 500: Cannot connect");
		// The cards have no Suggested line: their reason, "model error", isn't a model's reason.
		expect(await browser.$$(`${NEWEST} .prosefix-card-suggestion`).length).toBe(0);
	});

	it("says no changes are applied yet while questions are open", async function() {
		const fixEssay = async () => {
			const before = await newestId();
			await browser.executeObsidian(async ({ app }, id) => {
				await (app as unknown as Host).plugins.plugins[id]?.fix({ path: "Drafts/essay.md", isFolder: false });
			}, PLUGIN_ID);
			await nextRunEnds(before);
		};
		await fixEssay();
		await summarySays("✓ 2 changes applied");
		// The second run finds nothing to change, and the same questions open.
		await fixEssay();
		await summarySays("✓ No changes applied yet");
		expect(await openKeys()).toContain(PRACTISE_KEY);
	});

	it("claims no success for a note prosefix couldn't check", async function() {
		const before = await newestId();
		await browser.executeObsidian(async ({ app }, id) => {
			await (app as unknown as Host).plugins.plugins[id]?.fix({ path: "Drafts/broken.md", isFolder: false });
		}, PLUGIN_ID);
		await nextRunEnds(before);
		await expect(browser.$(`${NEWEST} .prosefix-note-status.mod-error`)).toExist();
		await expect(browser.$(`${NEWEST} .prosefix-applied`)).not.toExist();
	});

	it("keeps focus on the same button while a folder run redraws the panel", async function() {
		// One note every 400 ms, so the panel redraws several times while the button has focus.
		await useFakeProsefix(mkdtempSync(path.join(tmpdir(), "prosefix-e2e-")), { FAKE_PROSEFIX_DELAY_MS: "400" });
		const before = await newestId();
		await browser.executeObsidian(({ app }, id) => {
			void (app as unknown as Host).plugins.plugins[id]?.fix({ path: "Drafts", isFolder: true });
		}, PLUGIN_ID);
		const cancel = `${NEWEST} .prosefix-run-status button`;
		await browser.$(cancel).waitForExist();
		// Focus as Tab gives it; a click would cancel the run.
		await browser.execute((selector) => document.querySelector<HTMLElement>(selector)?.focus(), cancel);
		await browser.waitUntil(() => browser.executeObsidian(({ app }, id) =>
			((app as unknown as Host).plugins.plugins[id]?.controller.runs[0] as unknown as { done: number }).done >= 2, PLUGIN_ID),
		{ timeoutMsg: "the run didn't reach its second note" });
		await settle();
		expect(await browser.execute(() => document.activeElement?.textContent)).toBe("Cancel");
		await nextRunEnds(before);
	});

	it("wraps a long option within a narrow panel", async function() {
		const before = await newestId();
		await browser.executeObsidian(async ({ app }, id) => {
			await (app as unknown as Host).plugins.plugins[id]?.fix({ path: "Rules/long.md", isFolder: false });
		}, PLUGIN_ID);
		await nextRunEnds(before);
		// About the narrowest a sidebar gets.
		const fit = await browser.execute(() => {
			const panel = document.querySelector<HTMLElement>(".prosefix-panel");
			if (!panel) return null;
			panel.style.width = "300px";
			const card = panel.querySelector(".prosefix-runs > .prosefix-run .prosefix-card");
			const option = card?.querySelector<HTMLElement>("button.prosefix-option");
			const key = option?.querySelector(".prosefix-key");
			const label = option?.querySelector("span:last-child");
			if (!card || !option || !key || !label) return null;
			const result = {
				inside: option.getBoundingClientRect().right <= card.getBoundingClientRect().right + 0.5,
				notCut: option.scrollWidth <= option.clientWidth,
				wraps: label.getBoundingClientRect().height > key.getBoundingClientRect().height * 1.5,
				keyOnFirstLine: Math.abs(key.getBoundingClientRect().top - label.getBoundingClientRect().top) < 2,
				text: label.textContent,
			};
			panel.style.width = "";
			return result;
		});
		expect(fit).toEqual({
			inside: true, notCut: true, wraps: true, keyOnFirstLine: true, text: "We bought bread, cheese, and wine for the",
		});
	});

	it("closes its modals when it unloads, and the run waiting on its dialog ends", async function() {
		await fixDrafts();
		// Review all, then the run dialog over it.
		await (await byText(`${NEWEST} .prosefix-run-actions button`, "Review all")).click();
		await browser.$(".modal.prosefix-review-modal").waitForExist();
		await browser.executeObsidian(({ app }, id) => {
			const plugin = (app as unknown as Host).plugins.plugins[id];
			if (!plugin) return;
			plugin.settings.showRunDialog = true;
			const w = window as unknown as { e2eFixEnded?: boolean };
			w.e2eFixEnded = false;
			void plugin.fix({ path: "Drafts/essay.md", isFolder: false }).then(() => (w.e2eFixEnded = true));
		}, PLUGIN_ID);
		await byText(".modal-container .modal-title", "Fix essay.md");
		expect(await browser.$$(".modal-container").length).toBe(2);
		await reloadPlugin();
		await browser.$(".modal-container").waitForExist({ reverse: true });
		expect(await browser.execute(() => (window as unknown as { e2eFixEnded?: boolean }).e2eFixEnded)).toBe(true);
	});

	it("names the guide Automatic means, for the notes and the English variety", async function() {
		// The style guide list's "Automatic" entry, read in one step.
		const automatic = () => browser.execute(() =>
			document.querySelector<HTMLOptionElement>('.modal-container select option[value=""]')?.text ?? null);
		const says = (label: string) =>
			browser.waitUntil(async () => (await automatic()) === label, { timeoutMsg: `Automatic didn't say ${label}` });
		const ask = async (path: string, isFolder: boolean) => {
			await browser.executeObsidian(({ app }, id, path, isFolder) => {
				const plugin = (app as unknown as Host).plugins.plugins[id];
				if (!plugin) return;
				plugin.settings.showRunDialog = true;
				void plugin.fix({ path, isFolder });
			}, PLUGIN_ID, path, isFolder);
			await browser.$(".modal-container .modal-title").waitForExist();
		};
		const cancel = async () => {
			await browser.keys("Escape");
			await browser.$(".modal-container").waitForExist({ reverse: true });
		};
		try {
			// Guides/uk.md says "lang: en-GB"; Guides/us.md says "lang: en-US".
			await ask("Guides/uk.md", false);
			await says("Automatic (Oxford)");
			// The first list is the English variety.
			await browser.$(".modal-container select", { strict: false }).selectByAttribute("value", "us");
			await says("Automatic (Chicago)");
			await cancel();
			await ask("Guides", true);
			await says("Automatic (Chicago or Oxford, by note)");
			await cancel();
		} finally {
			await browser.executeObsidian(({ app }, id) => {
				const plugin = (app as unknown as Host).plugins.plugins[id];
				if (plugin) plugin.settings.showRunDialog = false;
			}, PLUGIN_ID);
		}
	});

	it("opens one run dialog for two quick requests", async function() {
		await browser.executeObsidian(({ app }, id) => {
			const plugin = (app as unknown as Host).plugins.plugins[id];
			if (!plugin) return;
			plugin.settings.showRunDialog = true;
			void plugin.fix({ path: "Drafts/essay.md", isFolder: false });
			void plugin.fix({ path: "Drafts/essay.md", isFolder: false });
		}, PLUGIN_ID);
		const before = await newestId();
		await browser.$(".modal-container .modal-title").waitForExist();
		await settle(500);
		expect(await browser.$$(".modal-container").length).toBe(1);
		const names = await browser.$$(".modal-container .setting-item-name").map((n) => n.getText());
		expect(names.slice(0, 2)).toEqual(["English variety", "Style guide"]);
		await browser.keys("Escape");
		await browser.$(".modal-container").waitForExist({ reverse: true });
		await browser.executeObsidian(({ app }, id) => {
			const plugin = (app as unknown as Host).plugins.plugins[id];
			if (plugin) plugin.settings.showRunDialog = false;
		}, PLUGIN_ID);
		expect(await newestId()).toBe(before);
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
		expect(cards).toEqual(["“practice” or “practise”?"]);
		expect(await notices()).toContain("1 question had no suggestion and is still open.");
		// essay uses "license" as a noun, and its suggestion "licence" changes the text. notes' suggestion keeps its word.
		expect(await noteText("Drafts/essay.md")).toBe(ESSAY.output.replace("a license for", "a licence for"));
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
		await noticeShown("Restored 2 notes.");
		// The run now says it was undone, with no check mark and no claim that nothing was needed.
		await summarySays("Undone. The notes are as they were before the run.");
		await expect(browser.$(`${NEWEST} .prosefix-applied .prosefix-check`)).not.toExist();
	});

	it("accept without reviewing, then undo run, leaves the notes as they were", async function() {
		await fixDrafts();
		await (await browser.$(".prosefix-panel .prosefix-lazy")).click();
		await idle();
		await (await byText(`${NEWEST} .prosefix-run-actions button`, "Undo run")).click();
		await browser.waitUntil(async () => (await noteText("Drafts/essay.md")) === ESSAY.original, {
			timeoutMsg: "essay.md was not restored after accepting",
		});
		expect(await noteText("Drafts/notes.md")).toBe(NOTES.original);
	});

	it("asks once about an edited note when Undo run is clicked twice", async function() {
		await fixDrafts();
		// essay.md is edited after the run, so undoing it asks first.
		await browser.executeObsidian(async ({ app }) => {
			const file = app.vault.getFileByPath("Drafts/essay.md");
			if (file) await app.vault.process(file, (text) => `${text}Edited after the run.\n`);
		});
		const undo = await byText(`${NEWEST} .prosefix-run-actions button`, "Undo run");
		await browser.execute((el) => {
			el.click();
			el.click();
		}, undo as unknown as HTMLElement);
		await browser.$(".modal-container").waitForExist();
		await settle(500);
		expect(await browser.$$(".modal-container").length).toBe(1);
		await browser.keys("Escape");
		await browser.$(".modal-container").waitForExist({ reverse: true });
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

	describe("undoing one change from Review all", function() {
		const MODAL = ".modal.prosefix-review-modal";

		/** Fixes Undo/late.md and opens Review all. */
		async function reviewLate() {
			await fixPath("Undo/late.md");
			await summarySays("7 changes applied", true);
			await (await byText(`${NEWEST} .prosefix-run-actions button`, "Review all")).click();
			await browser.$(MODAL).waitForExist();
		}

		/** Each row of the modal as "old → new". */
		async function rows(): Promise<string[]> {
			return browser.$(MODAL).$$(".prosefix-change")
				.map(async (c) => `${await c.$("del").getText()} → ${await c.$("ins").getText()}`);
		}

		/** Clicks Undo, or `button`, on the row whose new text is `text`. */
		async function undoRowTo(text: string, button = "Undo") {
			for (const row of await browser.$(MODAL).$$(".prosefix-changes li")) {
				if ((await row.$("ins").getText()) === text) {
					await row.$(`button=${button}`).click();
					return;
				}
			}
			throw new Error(`no row to ${text}`);
		}

		afterEach(async function() {
			await browser.keys("Escape");
			await browser.$(MODAL).waitForExist({ reverse: true });
		});

		it("undoes that change and keeps the others on the same line", async function() {
			await reviewLate();
			// Punctuation shows among its words.
			expect(await rows()).toEqual([
				"I've → I’ve", "up — I → up – I", "i think → I think", "it's → it’s", "late, and → late and", "i'm → I’m", "awke → awake",
			]);
			await undoRowTo("awake");
			const expected = LATE.output.replace("awake", "awke");
			await browser.waitUntil(async () => (await noteText("Undo/late.md")) === expected, {
				timeoutMsg: "the change was not undone",
			});
			// The row stays, marked undone, with Redo.
			await expect(browser.$(`${MODAL} .prosefix-change-undone button`)).toHaveText("Redo");
			await expect(browser.$(`${MODAL} .prosefix-change-undone .prosefix-tag`)).toHaveText("Undone");
			expect(await rows()).toHaveLength(7);
			await expect(browser.$(`${MODAL} .prosefix-note-head .prosefix-faint`)).toHaveText("6 changes, 1 undone");
			await summarySays("6 changes applied, 1 undone", true);

			await undoRowTo("awake", "Redo");
			await browser.waitUntil(async () => (await noteText("Undo/late.md")) === LATE.output, {
				timeoutMsg: "the change was not redone",
			});
			await expect(browser.$(`${MODAL} .prosefix-change-undone`)).not.toExist();
			await summarySays("7 changes applied", true);
		});

		it("keeps an undone change undone when a question in the note is answered", async function() {
			await reviewLate();
			await undoRowTo("awake");
			await browser.$(`${MODAL} .prosefix-change-undone`).waitForExist();
			await browser.keys("Escape");
			await browser.$(MODAL).waitForExist({ reverse: true });
			await (await byText(`${NEWEST} .prosefix-card[data-card$="|Undo/late.md|7a1d2c3b4e5f60718293a4b5"] button`, "practice")).click();
			await idle();
			const expected = LATE.output.replace("awake", "awke").replace("practise", "practice");
			await browser.waitUntil(async () => (await noteText("Undo/late.md")) === expected, {
				timeoutMsg: "the answer wasn't applied, or the undone change came back",
			});
			// The afterEach closes Review all.
			await (await byText(`${NEWEST} .prosefix-run-actions button`, "Review all")).click();
			await browser.$(MODAL).waitForExist();
		});

		it("leaves a change edited since the run, and says why", async function() {
			await reviewLate();
			const edited = LATE.output.replace("very awake", "very awoke");
			await browser.executeObsidian(async ({ app }, text) => {
				const file = app.vault.getFileByPath("Undo/late.md");
				if (!file) throw new Error("late.md is missing");
				await app.vault.modify(file, text);
			}, edited);
			await undoRowTo("awake");
			await expect(browser.$(`${MODAL} .prosefix-change-said`)).toHaveText(
				"This part of the note has changed since the run, so this change can't be undone or redone on its own. Edit the note by hand instead.",
			);
			expect(await noteText("Undo/late.md")).toBe(edited);
			expect(await rows()).toHaveLength(7);
		});
	});

	describe("marks in the note", function() {
		const MARKS = `${ACTIVE_LEAF} .prosefix-change-mark`;

		/** Fixes Undo/late.md and opens it in live preview. */
		async function fixAndOpenLate() {
			await fixPath("Undo/late.md");
			await openNote("Undo/late.md");
		}

		/** Turns the "Mark changes in notes" setting on or off, as its toggle does. */
		async function showMarks(on: boolean) {
			await browser.executeObsidian(async ({ app }, id, on) => {
				const plugin = (app as unknown as Host).plugins.plugins[id] as unknown as
					{ settings: { showMarks: boolean }; saveSettings(): Promise<void> } | undefined;
				if (!plugin) throw new Error("no plugin");
				plugin.settings.showMarks = on;
				await plugin.saveSettings();
			}, PLUGIN_ID, on);
		}

		async function marked(): Promise<string[]> {
			return browser.$$(MARKS).map((m) => m.getText());
		}

		it("marks each change, and undoes one from its mark", async function() {
			await fixAndOpenLate();
			await browser.waitUntil(async () => (await marked()).length === 6, { timeoutMsg: "the changes weren't marked" });
			expect(await marked()).toEqual(["’", "–", "I", "’", "I’m", "awake"]);
			// The comma's deletion has no text, so a bar marks where it was.
			await expect(browser.$(`${ACTIVE_LEAF} .prosefix-change-mark-deleted`)).toExist();

			await (await byText(MARKS, "awake")).moveTo();
			const tooltip = browser.$(".prosefix-mark-tooltip");
			await expect(tooltip).toHaveText(expect.stringContaining("'Awke' is a typo for 'awake'."));
			await tooltip.$("button=Undo").click();
			const expected = LATE.output.replace("awake", "awke");
			await browser.waitUntil(async () => (await noteText("Undo/late.md")) === expected, {
				timeoutMsg: "the change was not undone",
			});
			// The original word is marked faintly, with Redo.
			await browser.waitUntil(async () => (await browser.$$(`${MARKS}-undone`).map((m) => m.getText())).join() === "awke", {
				timeoutMsg: "the undone change wasn't marked",
			});
			await (await byText(`${MARKS}-undone`, "awke")).moveTo();
			await browser.$(".prosefix-mark-tooltip").$("button=Redo").click();
			await browser.waitUntil(async () => (await noteText("Undo/late.md")) === LATE.output, {
				timeoutMsg: "the change was not redone",
			});
		});

		it("drops a mark when its text is edited, and shows none with the setting off", async function() {
			await fixAndOpenLate();
			await browser.waitUntil(async () => (await marked()).length === 6, { timeoutMsg: "the changes weren't marked" });
			await browser.executeObsidian(({ app, obsidian }) => {
				const editor = app.workspace.getActiveViewOfType(obsidian.MarkdownView)?.editor;
				if (!editor) throw new Error("no editor");
				const at = editor.getValue().indexOf("awake") + 2;
				editor.replaceRange("o", editor.offsetToPos(at), editor.offsetToPos(at + 1));
			});
			await browser.waitUntil(async () => !(await marked()).includes("awake"), { timeoutMsg: "the mark stayed" });
			expect(await marked()).toHaveLength(5);

			await showMarks(false);
			try {
				await browser.waitUntil(async () => (await marked()).length === 0, { timeoutMsg: "the marks stayed" });
			} finally {
				await showMarks(true);
			}
		});

		it("a click on a mark keeps its popover open until a click elsewhere or Escape", async function() {
			const TOOLTIP = ".prosefix-mark-tooltip";
			await fixAndOpenLate();
			await browser.waitUntil(async () => (await marked()).length === 6, { timeoutMsg: "the changes weren't marked" });
			await (await byText(MARKS, "awake")).click();
			await expect(browser.$(TOOLTIP)).toHaveText(expect.stringContaining("'Awke' is a typo for 'awake'."));
			// A hover popover closes as soon as the mouse moves off the mark. A pinned one stays.
			await browser.$(`${ACTIVE_LEAF} .inline-title`).moveTo();
			await expect(browser.$(TOOLTIP)).toExist();

			// Its buttons work, and it stays open with the change's new state.
			await browser.$(TOOLTIP).$("button=Undo").click();
			await browser.waitUntil(async () => (await noteText("Undo/late.md")) === LATE.output.replace("awake", "awke"), {
				timeoutMsg: "the change was not undone",
			});
			await browser.$(TOOLTIP).$("button=Redo").click();
			await browser.waitUntil(async () => (await noteText("Undo/late.md")) === LATE.output, {
				timeoutMsg: "the change was not redone",
			});
			await expect(browser.$(TOOLTIP).$("button=Undo")).toExist();

			await browser.keys("Escape");
			await expect(browser.$(TOOLTIP)).not.toExist();

			await (await byText(MARKS, "awake")).click();
			await expect(browser.$(TOOLTIP)).toExist();
			await browser.$(`${ACTIVE_LEAF} .inline-title`).click();
			await expect(browser.$(TOOLTIP)).not.toExist();
		});

		it("the panel hides every mark in the note, and shows them again", async function() {
			const ACTIONS = `${NEWEST} .prosefix-run-actions button`;
			// The panel's marks button, in one read: the panel may redraw between separate reads.
			const button = () => browser.execute((selector) =>
				[...document.querySelectorAll(selector)].map((b) => b.textContent ?? "").find((t) => t.endsWith("marks in this note")) ?? null,
			ACTIONS);
			// A click in the panel makes it the active tab, so this counts the marks in any open note.
			const inNote = () => browser.execute(() => document.querySelectorAll(".cm-content .prosefix-change-mark").length);
			const says = async (label: string | null) =>
				browser.waitUntil(async () => (await button()) === label, { timeoutMsg: `the button didn't say ${label}` });
			await fixAndOpenLate();
			await browser.waitUntil(async () => (await inNote()) === 6, { timeoutMsg: "the changes weren't marked" });
			await says("Hide marks in this note");
			// The button shows only while the note can show marks.
			await showMarks(false);
			try {
				await says(null);
			} finally {
				await showMarks(true);
			}
			await (await byText(ACTIONS, "Hide marks in this note")).click();
			await browser.waitUntil(async () => (await inNote()) === 0, { timeoutMsg: "the marks stayed" });
			await says("Show marks in this note");
			await (await byText(ACTIONS, "Show marks in this note")).click();
			await browser.waitUntil(async () => (await inNote()) === 6, { timeoutMsg: "the marks didn't come back" });
			await says("Hide marks in this note");

			// Hiding them from a mark's popover keeps the panel in step.
			await (await byText(".cm-content .prosefix-change-mark", "awake")).click();
			await browser.$(".prosefix-mark-tooltip").$("button=Hide marks in this note").click();
			await browser.waitUntil(async () => (await inNote()) === 0, { timeoutMsg: "the marks stayed" });
			await says("Show marks in this note");
		});

		it("clicking a change in Review all shows it in the note", async function() {
			await fixPath("Undo/late.md");
			await (await byText(`${NEWEST} .prosefix-run-actions button`, "Review all")).click();
			await (await byText(".prosefix-review-modal .prosefix-change-show", "late and")).click();
			await browser.$(".modal.prosefix-review-modal").waitForExist({ reverse: true });
			// The deletion's bar splits the highlight in two. getText() would trim the space before "and".
			await browser.waitUntil(async () =>
				(await browser.$$(`${ACTIVE_LEAF} .prosefix-highlight`).map((h) => h.getProperty("textContent"))).join("") === "late and",
			{ timeoutMsg: "the change wasn't highlighted" });
		});
	});

	describe("flags", function() {
		// essay.md's one flag is on line 3, which also holds a change.
		const LINE_3 = "Everyone will receive the final draft on Friday.";
		const FLAGS = `${NEWEST} .prosefix-notes`;

		/** The flagged words marked in the active note, in one read. */
		async function flagged(): Promise<string[]> {
			return browser.execute((selector) => [...document.querySelectorAll(selector)].map((m) => m.textContent ?? ""),
				`${ACTIVE_LEAF} .prosefix-flag-mark`);
		}

		it("marks a flag in the note apart from changes, and dismisses it from its popover", async function() {
			await fixPath("Drafts/essay.md");
			await openNote("Drafts/essay.md");
			await browser.waitUntil(async () => (await flagged()).join() === LINE_3, { timeoutMsg: "the flag wasn't marked" });
			// The change inside the flagged line keeps its own mark, and the flag isn't marked as a change.
			expect(await browser.$$(`${ACTIVE_LEAF} .prosefix-flag-mark .prosefix-change-mark`).map((m) => m.getText()))
				.toEqual(["receive"]);
			await browser.$(`${ACTIVE_LEAF} .prosefix-flag-badge`).click();
			const tooltip = browser.$(".prosefix-mark-tooltip");
			await expect(tooltip).toHaveText(expect.stringContaining("Consider a more direct phrasing."));
			await expect(tooltip).toHaveText(expect.stringContaining("prosefix changed nothing here."));
			await tooltip.$("button=Dismiss").click();
			await browser.waitUntil(async () => (await flagged()).length === 0, { timeoutMsg: "the flag stayed marked" });
			await expect(browser.$(".prosefix-mark-tooltip")).not.toExist();
			await expect(browser.$(FLAGS)).not.toExist();
		});

		it("the panel names flags, and a click on one shows its words in the note", async function() {
			await fixPath("Drafts/essay.md");
			await expect(browser.$(`${FLAGS} summary`)).toHaveText("Flagged, not changed (1)");
			await expect(browser.$(`${FLAGS} .prosefix-notes-hint`)).toHaveText(expect.stringContaining("changed nothing"));
			await (await byText(`${FLAGS} .prosefix-flag-show`, "Consider a more direct phrasing.")).click();
			await browser.waitUntil(async () =>
				(await browser.$$(`${ACTIVE_LEAF} .prosefix-highlight`).map((h) => h.getProperty("textContent"))).join("") === LINE_3,
			{ timeoutMsg: "the flag wasn't highlighted" });
		});
	});

	it("fixes, answers and undoes an open note through its editor", async function() {
		const state = mkdtempSync(path.join(tmpdir(), "prosefix-e2e-"));
		await useFakeProsefix(state);
		await openNote("Drafts/essay.md", "source");
		// Unsaved typing counts. Obsidian saves an editor about 2 s after the last change, and the run starts at once.
		const typed = `${ESSAY.original}An unsaved line.\n`;
		await setEssayEditor(typed);
		const before = await newestId();
		await runCommand("fix-current-note");
		await nextRunEnds(before);
		// prosefix read the editor's text on stdin, and the plugin checked and wrote the editor, not the older file.
		// The fake answers with essay's output whatever it reads.
		expect(started(state).at(-1)).toContain("--stdin-filename");
		expect(await noteText("Drafts/essay.md")).toBe(ESSAY.output);

		// The answer's re-run of the open note goes through the editor too.
		await (await byText(`${card("essay.md", PRACTISE_KEY)} button.prosefix-option`, "practice")).click();
		await idle();
		expect(started(state).at(-1)).toEqual(expect.arrayContaining(["--stdin-filename", "--llm", "cached"]));
		expect(await noteText("Drafts/essay.md")).toBe(ESSAY.output.replace("Please practise", "Please practice"));

		await (await byText(`${NEWEST} .prosefix-run-actions button`, "Undo run")).click();
		await browser.waitUntil(async () => (await noteText("Drafts/essay.md")) === typed, {
			timeoutMsg: "the editor doesn't hold the text the run read",
		});
		await noticeShown("Restored 1 note.");
		await setEssayEditor(ESSAY.original);
	});

	it("leaves an open note alone when it is typed in during the run", async function() {
		const state = mkdtempSync(path.join(tmpdir(), "prosefix-e2e-"));
		// The fake holds its file line until `go` exists, so the typing lands after prosefix has read the note.
		const go = path.join(state, "go");
		await useFakeProsefix(state, { FAKE_PROSEFIX_WAIT_FOR: go });
		await openNote("Drafts/essay.md", "source");
		const before = await newestId();
		await runCommand("fix-current-note");
		await browser.waitUntil(() => started(state).some((argv) => argv.includes("--stdin-filename")), {
			timeoutMsg: "prosefix didn't start on the note",
		});
		const edited = `Edited. ${ESSAY.original}`;
		await setEssayEditor(edited);
		writeFileSync(go, "");
		await nextRunEnds(before);

		expect(await noteText("Drafts/essay.md")).toBe(edited);
		await expect(browser.$(`${NEWEST} .prosefix-note-status.mod-error`)).toHaveText(
			expect.stringContaining("Changed during the run. Run again."),
		);
		// The next test starts from the file's text, so the editor doesn't save the edit later.
		await setEssayEditor(ESSAY.original);
	});

	it("undoes a CRLF note opened and answered after the run, with no conflict", async function() {
		// The note is closed during the run, so the file gets the CRLF output.
		const before = await newestId();
		await browser.executeObsidian(async ({ app }, id) => {
			await (app as unknown as Host).plugins.plugins[id]?.fix({ path: "CRLF", isFolder: true });
		}, PLUGIN_ID);
		await nextRunEnds(before);
		await openNote("CRLF/crlf.md", "source");
		const crlfCard = `${NEWEST} .prosefix-card[data-card$="|CRLF/crlf.md|5c2e8a0d4b6f1e3a7c9d0b2f"]`;
		await (await byText(`${crlfCard} button.prosefix-option`, "licence")).click();
		await idle();
		expect(await noteText("CRLF/crlf.md")).toContain("has a licence here");
		await (await byText(`${NEWEST} .prosefix-run-actions button`, "Undo run")).click();
		await noticeShown("Restored 1 note.");
		expect(await browser.$$(".modal-container").length).toBe(0);
		expect(await noteText("CRLF/crlf.md")).toBe(CRLF.original.replace(/\r\n/g, "\n"));
	});

	it("fixes a CRLF note open in an editor, and marks its words past the first line", async function() {
		await openNote("CRLF/crlf.md", "source");
		// The editor holds the note with "\n" line endings; the file keeps "\r\n" until the editor saves.
		expect(await noteText("CRLF/crlf.md")).toBe(CRLF.original.replace(/\r\n/g, "\n"));
		const before = await newestId();
		await browser.executeObsidian(async ({ app }, id) => {
			await (app as unknown as Host).plugins.plugins[id]?.fix({ path: "CRLF", isFolder: true });
		}, PLUGIN_ID);
		await nextRunEnds(before);
		await summarySays("✓ 1 change applied");
		await expect(browser.$(`${NEWEST} .prosefix-note-status`)).not.toExist();
		expect(await noteText("CRLF/crlf.md")).toBe(CRLF.output.replace(/\r\n/g, "\n"));

		await browser.$(`${NEWEST} .prosefix-card[data-card$="|CRLF/crlf.md|5c2e8a0d4b6f1e3a7c9d0b2f"] .prosefix-card-question`).click();
		const highlight = browser.$(".workspace-leaf .prosefix-highlight");
		await highlight.waitForExist();
		await expect(highlight).toHaveText("license");
	});
});
