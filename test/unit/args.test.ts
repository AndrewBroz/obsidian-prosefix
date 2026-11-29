import { describe, expect, it } from "vitest";
import { runArgs, settingsArgs, TIERS, type RunOptions } from "../../src/prosefix/args";

const defaults: RunOptions = { english: "detect", style: "", model: "auto", skip: [], keyboardCharacters: false, conventions: {}, jobs: null, timeout: null };

describe("runArgs", () => {
	it("passes only the paths for default options", () => {
		expect(runArgs(defaults, { paths: ["/v/a.md"] })).toEqual(["--json-lines", "/v/a.md"]);
	});

	it("maps every option to its flag", () => {
		const opts: RunOptions = { english: "uk", style: "oxford", model: "none", skip: ["commas", "typos"], keyboardCharacters: true, conventions: { serial_comma: "never", uk_spelling: "oxford" }, jobs: 2, timeout: 30 };
		expect(runArgs(opts, { paths: ["/v/a.md"] })).toEqual([
			"--json-lines", "--target", "uk", "--style", "oxford", "--skip", "commas,typos", "--characters", "keyboard", "--serial-comma", "never", "--uk-spelling", "oxford",
			"--llm", "none", "--jobs", "2", "--timeout", "30", "/v/a.md",
		]);
	});

	it("reads stdin with a filename", () => {
		expect(runArgs(defaults, { stdinFilename: "/v/a.md" })).toEqual(["--json-lines", "-", "--stdin-filename", "/v/a.md"]);
	});

	it("lets the cached override win over the model option", () => {
		const args = runArgs({ ...defaults, model: "none" }, { paths: ["/v/a.md"] }, "cached");
		expect(args).toContain("cached");
		expect(args).not.toContain("none");
	});

	it("asks for settings with the flags that decide them, and no run's flags", () => {
		const opts: RunOptions = { english: "uk", style: "", model: "none", skip: ["commas"], keyboardCharacters: false, conventions: {}, jobs: 2, timeout: 30 };
		expect(settingsArgs(opts, ["/v/Drafts"])).toEqual(["--settings", "--json", "--target", "uk", "--skip", "commas", "/v/Drafts"]);
	});

	it("lists prosefix's tiers", () => {
		expect(TIERS).toHaveLength(16);
	});
});
