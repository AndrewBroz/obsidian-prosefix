import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

// The rules the Obsidian community scorecard's automated Review scan runs on each release: eslint-plugin-obsidianmd's
// recommended config, which includes typescript-eslint's type-checked rules for TypeScript. It also lints
// package.json, manifest.json and LICENSE, so don't ignore them, and run eslint from the repo root (`eslint .`) or
// those checks never run. Target: 0 errors, 0 warnings.
export default defineConfig([
	// Build output and Node-side tooling that doesn't ship in the plugin.
	globalIgnores([
		"main.js",
		"node_modules",
		".obsidian-sandbox",
		".obsidian-cache",
		"scripts/obsidian-sandbox",
		"test/fixtures",
		"esbuild.config.mjs",
		"version-bump.mjs",
	]),
	...obsidianmd.configs.recommended,
	{
		files: ["**/*.ts"],
		languageOptions: {
			parserOptions: {
				projectService: true,
				tsconfigRootDir: import.meta.dirname,
			},
		},
	},
	{
		// The e2e suite (WebdriverIO + mocha) has its own TypeScript project, which the root tsconfig must not include
		// (mocha's globals clash with jest's or vitest's). It gets the same type-checked rules.
		files: ["test/e2e/**/*.ts", "wdio.conf.mts"],
		languageOptions: {
			parserOptions: {
				projectService: false,
				project: "./test/e2e/tsconfig.json",
				tsconfigRootDir: import.meta.dirname,
			},
		},
	},
]);
