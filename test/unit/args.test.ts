import { describe, expect, it } from "vitest";
import { runArgs, TIERS, type RunOptions } from "../../src/prosefix/args";

const defaults: RunOptions = { english: "detect", style: "", model: "auto", skip: [], jobs: null, timeout: null };

describe("runArgs", () => {
	it("passes only the paths for default options", () => {
		expect(runArgs(defaults, { paths: ["/v/a.md"] })).toEqual(["--json-lines", "/v/a.md"]);
	});

	it("maps every option to its flag", () => {
		const opts: RunOptions = { english: "uk", style: "oxford", model: "none", skip: ["commas", "typos"], jobs: 2, timeout: 30 };
		expect(runArgs(opts, { paths: ["/v/a.md"] })).toEqual([
			"--json-lines", "--target", "uk", "--style", "oxford", "--llm", "none",
			"--skip", "commas,typos", "--jobs", "2", "--timeout", "30", "/v/a.md",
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

	it("lists prosefix's tiers", () => {
		expect(TIERS).toHaveLength(14);
	});
});
