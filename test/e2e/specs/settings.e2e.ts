import { browser, expect } from "@wdio/globals";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { before, describe, it } from "mocha";

import { captureConsole, consoleErrors, PLUGIN_ID, settle, useFakeProsefix } from "../helpers";

type Tab = { id: string; containerEl: HTMLElement; update?(): void };
type Settings = { open(): void; close(): void; openTabById(id: string): void; activeTab: Tab | null; pluginTabs: Tab[] };
type Host = { setting: Settings; plugins: { plugins: Record<string, { supported: boolean }> } };

// The settings tab renders every section, through getSettingDefinitions() on 1.13+ and display() before it.
describe("Settings", function() {
	before(async function() {
		await captureConsole();
	});

	it("shows the language model and status sections", async function() {
		await useFakeProsefix(mkdtempSync(path.join(tmpdir(), "prosefix-e2e-")));
		const text = await browser.executeObsidian(async ({ app }, id) => {
			const setting = (app as unknown as {
				setting: { open(): void; openTabById(id: string): void; activeTab: { containerEl: HTMLElement } | null };
			}).setting;
			setting.open();
			setting.openTabById(id);
			// The status check runs the fake prosefix, which answers at once.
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

	it("shows Fix capital letters, on by default", async function() {
		await useFakeProsefix(mkdtempSync(path.join(tmpdir(), "prosefix-e2e-")));
		const row = await browser.executeObsidian(({ app }, id) => {
			const setting = (app as unknown as Host).setting;
			setting.open();
			setting.openTabById(id);
			const items = Array.from(setting.activeTab?.containerEl.querySelectorAll(".setting-item") ?? []);
			const item = items.find((el) => el.querySelector(".setting-item-name")?.textContent === "Fix capital letters");
			const toggle = item?.querySelector(".checkbox-container");
			setting.close();
			return { found: Boolean(item), on: toggle?.classList.contains("is-enabled") ?? false };
		}, PLUGIN_ID);
		expect(row).toEqual({ found: true, on: true });
	});

	it("opens one Change model for two quick clicks", async function() {
		await useFakeProsefix(mkdtempSync(path.join(tmpdir(), "prosefix-e2e-")));
		const count = await browser.executeObsidian(async ({ app }, id) => {
			const host = app as unknown as Host;
			host.setting.open();
			host.setting.openTabById(id);
			const tab = host.setting.activeTab as unknown as { changeModel(): void; containerEl: HTMLElement };
			tab.changeModel();
			tab.changeModel();
			// The modal opens once the setup check is in, which the fake answers at once.
			await new Promise((resolve) => window.setTimeout(resolve, 2000));
			// Settings may be a window of its own on 1.15, so its modals are in that window's document.
			// Settings is itself a modal before 1.15, so only Change model's are counted.
			const modals = Array.from(tab.containerEl.ownerDocument.querySelectorAll(".modal:has(.prosefix-model-setup)"));
			for (const modal of modals) modal.querySelector<HTMLElement>(".modal-close-button")?.click();
			const n = modals.length;
			host.setting.close();
			return n;
		}, PLUGIN_ID);
		expect(count).toBe(1);
		await settle(200);
		expect(await consoleErrors()).toEqual([]);
	});

	it("runs nothing off macOS", async function() {
		const state = mkdtempSync(path.join(tmpdir(), "prosefix-e2e-"));
		await useFakeProsefix(state);
		const text = await browser.executeObsidian(async ({ app }, id) => {
			const host = app as unknown as Host;
			const plugin = host.plugins.plugins[id];
			if (!plugin) throw new Error("the plugin isn't loaded");
			// Obsidian 1.13+ reads a tab's sections once, when the plugin adds it; update() reads them again.
			const tab = host.setting.pluginTabs.find((t) => t.id === id);
			plugin.supported = false;
			tab?.update?.();
			try {
				host.setting.open();
				host.setting.openTabById(id);
				// Long enough for a status check to start prosefix, if one ran.
				await new Promise((resolve) => window.setTimeout(resolve, 1000));
				return host.setting.activeTab?.containerEl.innerText ?? "";
			} finally {
				host.setting.close();
				plugin.supported = true;
				tab?.update?.();
			}
		}, PLUGIN_ID);
		expect(text).toContain("prosefix supports macOS only for now.");
		expect(text).not.toContain("Change model");
		expect(existsSync(path.join(state, "calls.log"))).toBe(false);
		await settle(200);
		expect(await consoleErrors()).toEqual([]);
	});
});
