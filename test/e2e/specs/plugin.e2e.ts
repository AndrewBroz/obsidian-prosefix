import { browser, expect } from "@wdio/globals";
import { before, beforeEach, describe, it } from "mocha";

import { ACTIVE_LEAF, captureConsole, clearNotices, consoleErrors, openNote, PLUGIN_ID, reloadPlugin, setMode, settle } from "../helpers";

// Starter spec: the plugin loads in real Obsidian, reloads cleanly, and a note renders in every view without errors.
// Copy its shape for each bug you reproduce: fixture note in test/e2e/vaults/basic/, act like a user, then assert on
// the note text, the DOM, computed styles and console errors.

describe("Plugin", function() {
	before(async function() {
		await captureConsole();
	});

	beforeEach(async function() {
		await clearNotices();
	});

	it("is loaded and enabled", async function() {
		const loaded = await browser.executeObsidian(({ app }, id) => {
			const plugins = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins;
			return plugins.plugins[id] !== undefined;
		}, PLUGIN_ID);
		expect(loaded).toBe(true);
	});

	it("reloads without console errors", async function() {
		await reloadPlugin();
		await settle(500);
		expect(await consoleErrors()).toEqual([]);
	});

	for (const mode of ["live", "source", "reading"] as const) {
		it(`renders the fixture note in ${mode} mode without errors`, async function() {
			await openNote("Welcome.md");
			await setMode(mode);
			await settle();
			const view = mode === "reading" ? ".markdown-reading-view" : ".cm-content";
			await expect(browser.$(`${ACTIVE_LEAF} ${view}`)).toHaveText(
				expect.stringContaining("fixture note"),
			);
			expect(await consoleErrors()).toEqual([]);
		});
	}
});
