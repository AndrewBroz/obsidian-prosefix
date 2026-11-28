import { existsSync } from "node:fs";
import * as path from "node:path";
import { env } from "node:process";
import { parseObsidianVersions } from "wdio-obsidian-service";

// End-to-end tests in real, sandboxed Obsidian instances. wdio-obsidian-service downloads each Obsidian version into
// `cacheDir`, copies the fixture vault to a tmpdir and launches Obsidian with its own tmp `--user-data-dir`, so the
// developer's own Obsidian config and vaults are never opened or touched. Run under Node, after building the plugin.

// OBSIDIAN_CACHE points at a shared download cache (the service's own variable); the default is per repo.
const cacheDir = path.resolve(env.OBSIDIAN_CACHE ?? ".obsidian-cache");

// `plugins: ["."]` copies a repo-root data.json over the fixture vault's preset plugin settings. It's git-ignored, so
// a stray one is invisible; refuse to run rather than test against the wrong settings.
if (existsSync(path.resolve("data.json")))
	throw new Error("e2e: remove ./data.json — it would overwrite the fixture vault's plugin settings");

// "earliest" is manifest.json's minAppVersion; "latest" is the newest non-beta release.
// Override with OBSIDIAN_VERSIONS="latest/latest" or "1.9.0/1.9.0 latest/latest".
const versions = await parseObsidianVersions(env.OBSIDIAN_VERSIONS ?? "earliest/earliest latest/latest", { cacheDir });
if (env.CI) {
	// Printed so the CI workflow can use it as the cache key for the Obsidian downloads.
	console.log("obsidian-cache-key:", JSON.stringify(versions));
}

export const config: WebdriverIO.Config = {
	runner: "local",
	framework: "mocha",
	// Must be absolute: wdio exports it to child processes, and the service's 7z extractor runs in another cwd, where
	// a relative path fails with "Cannot resolve tsconfig at path".
	tsConfigPath: path.resolve("test/e2e/tsconfig.json"),

	specs: ["./test/e2e/specs/**/*.e2e.ts"],

	// One Obsidian at a time locally: unthrottled parallel instances can freeze a dev machine. CI sets 2.
	maxInstances: Number(env.WDIO_MAX_INSTANCES ?? 1),

	capabilities: versions.map(([appVersion, installerVersion]) => ({
		browserName: "obsidian",
		// A window behind other windows stops drawing frames on macOS, and specs wait on frames (settle) and on what
		// the panel draws. These keep the test window drawing and its timers running while it isn't in front.
		"goog:chromeOptions": {
			args: ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling"],
		},
		"wdio:obsidianOptions": {
			appVersion,
			installerVersion,
			plugins: ["."],
			vault: "test/e2e/vaults/basic",
		},
	})),

	services: ["obsidian"],
	reporters: ["obsidian"],

	// A notice stays about 5 s and sits over the panel's top right, so one left by an earlier test could take a later
	// test's click. Every test starts without notices. Globals aren't injected, so the hook imports the browser.
	beforeTest: async () => {
		const { browser } = await import("@wdio/globals");
		await browser.execute(() => {
			for (const notice of document.querySelectorAll(".notice")) notice.remove();
		});
	},

	mochaOpts: {
		ui: "bdd",
		timeout: 60 * 1000,
	},
	waitforInterval: 250,
	waitforTimeout: 5 * 1000,
	logLevel: "warn",

	cacheDir,

	injectGlobals: false,
};
