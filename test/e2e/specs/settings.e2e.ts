import { browser, expect } from "@wdio/globals";
import { before, describe, it } from "mocha";

import { captureConsole, consoleErrors, PLUGIN_ID, settle } from "../helpers";

// The settings tab renders every section, through getSettingDefinitions() on 1.13+ and display() before it.
describe("Settings", function() {
	before(async function() {
		await captureConsole();
	});

	it("shows the language model and status sections", async function() {
		const text = await browser.executeObsidian(async ({ app }, id) => {
			const setting = (app as unknown as {
				setting: { open(): void; openTabById(id: string): void; activeTab: { containerEl: HTMLElement } | null };
			}).setting;
			setting.open();
			setting.openTabById(id);
			// The status check runs prosefix, or finds it missing; either way the rows fill.
			await new Promise((resolve) => window.setTimeout(resolve, 3000));
			return setting.activeTab?.containerEl.innerText ?? "";
		}, PLUGIN_ID);
		for (const words of ["Language model", "Current model", "Change model", "Status", "prosefix and its tools", "Advanced"]) {
			expect(text).toContain(words);
		}
		expect(text).not.toContain("Checking…");
		await settle(200);
		expect(await consoleErrors()).toEqual([]);
	});
});
