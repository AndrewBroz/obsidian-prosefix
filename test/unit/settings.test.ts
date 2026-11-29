import { describe, expect, it } from "vitest";
import { TIERS } from "../../src/prosefix/args";
import {
	automaticLabel, CHECK_LABELS, DEFAULT_SETTINGS, LOCAL_KEYS, loadLocal, matchLabel, mergeSettings, readControl, rememberRunChoices, runOptions, saveLocal,
	validateControl, writeControl,
	type LocalSettings, type LocalStorage, type Settings,
} from "../../src/settings";

function fakeStorage(initial: Record<string, unknown> = {}): LocalStorage & { data: Record<string, unknown> } {
	const data = { ...initial };
	return {
		data,
		loadLocalStorage: (key) => data[key] ?? null,
		saveLocalStorage: (key, value) => {
			if (value === null) delete data[key];
			else data[key] = value;
		},
	};
}

const local: LocalSettings = { prosefixPath: "", extraPath: "", extraEnv: "" };

describe("automaticLabel", () => {
	const file = (guide: string, status: "ok" | "skipped" | "error" = "ok") => ({
		path: "/v/a.md", status, reason: null,
		settings: {
			target: "us", style: null, only: [], skip: [], target_source: "default", guide, style_source: "default",
		},
	});
	const report = (...files: ReturnType<typeof file>[]) => ({ schema: 1, prosefix: "0.5.0", files });

	it("names the one guide the notes use", () => {
		expect(automaticLabel(report(file("oxford"), file("oxford")))).toBe("Automatic (Oxford)");
	});

	it("names each guide when the notes differ", () => {
		expect(automaticLabel(report(file("oxford"), file("chicago")))).toBe("Automatic (Chicago or Oxford, by note)");
		expect(automaticLabel(report(file("ap"), file("oxford"), file("chicago")))).toBe("Automatic (AP, Chicago or Oxford, by note)");
	});

	it("leaves out notes prosefix skips or can't read, and says nothing without any", () => {
		expect(automaticLabel(report(file("chicago"), file("oxford", "skipped"), file("ap", "error")))).toBe("Automatic (Chicago)");
		expect(automaticLabel(report())).toBeNull();
	});
});

describe("matchLabel", () => {
	const file = (target: string) => ({
		path: "/v/a.md", status: "ok" as const, reason: null,
		settings: { target, style: null, only: [], skip: [], target_source: "detected", guide: "chicago", style_source: "default" },
	});
	const report = (...files: ReturnType<typeof file>[]) => ({ schema: 1, prosefix: "0.8.0", files });

	it("names the variety prosefix finds in the notes", () => {
		expect(matchLabel(report(file("us")))).toBe("Match the note (US)");
		expect(matchLabel(report(file("uk"), file("us")))).toBe("Match the note (UK or US, by note)");
		expect(matchLabel(report())).toBeNull();
	});
});

describe("loadLocal", () => {
	it("fills defaults when nothing is stored", () => {
		expect(loadLocal(fakeStorage())).toEqual({ prosefixPath: "", extraPath: "", extraEnv: "" });
	});

	it("reads each value from its own key", () => {
		const storage = fakeStorage({
			[LOCAL_KEYS.prosefixPath]: "/opt/x/prosefix",
			[LOCAL_KEYS.extraPath]: "/a:/b",
			[LOCAL_KEYS.extraEnv]: "K=v",
		});
		expect(loadLocal(storage)).toEqual({ prosefixPath: "/opt/x/prosefix", extraPath: "/a:/b", extraEnv: "K=v" });
	});

	it("ignores values that are not strings", () => {
		expect(loadLocal(fakeStorage({ [LOCAL_KEYS.extraPath]: 5 })).extraPath).toBe("");
	});

	it("round-trips through saveLocal", () => {
		const storage = fakeStorage();
		const saved = { prosefixPath: "/p", extraPath: "/e", extraEnv: "A=1" };
		saveLocal(storage, saved);
		expect(loadLocal(storage)).toEqual(saved);
		expect(storage.data[LOCAL_KEYS.extraEnv]).toBe("A=1");
	});
});

describe("mergeSettings", () => {
	it("returns the defaults for nothing saved", () => {
		expect(mergeSettings(null)).toEqual(DEFAULT_SETTINGS);
		expect(mergeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
	});

	it("drops unknown keys and fills missing ones", () => {
		const merged = mergeSettings({ english: "uk", old: 1 });
		expect(merged).toEqual({ ...DEFAULT_SETTINGS, english: "uk" });
		expect("old" in merged).toBe(false);
	});

	it("keeps valid saved values", () => {
		const saved: Settings = {
			english: "us", style: "ap", model: "cached", showRunDialog: false, showMarks: false, capitals: false,
			skip: ["typos"], keyboardCharacters: true, conventions: { serial_comma: "never" }, jobs: 4, timeout: 30, modelSkipped: true,
		};
		expect(mergeSettings(saved)).toEqual(saved);
	});

	it("falls back to the default for a value of the wrong kind", () => {
		const merged = mergeSettings({
			english: "fr", skip: "typos", jobs: "4", showRunDialog: 1, showMarks: "no", timeout: -2, modelSkipped: "yes",
			capitals: "no",
		});
		expect(merged).toEqual(DEFAULT_SETTINGS);
	});

	it("fixes capital letters unless the setting is off", () => {
		expect(DEFAULT_SETTINGS.capitals).toBe(true);
		expect(runOptions({ ...DEFAULT_SETTINGS, skip: ["typos"] }).skip).toEqual(["typos"]);
		expect(runOptions({ ...DEFAULT_SETTINGS, capitals: false, skip: ["typos"] }).skip).toEqual(["typos", "capitals"]);
		expect(runOptions({ ...DEFAULT_SETTINGS, capitals: false, skip: ["capitals"] }).skip).toEqual(["capitals"]);
	});

	it("does not share the default skip list", () => {
		mergeSettings({}).skip.push("x");
		expect(DEFAULT_SETTINGS.skip).toEqual([]);
	});
});

describe("controls", () => {
	it("reads and writes plain settings", () => {
		const settings = mergeSettings({});
		writeControl(settings, local, "english", "uk");
		expect(readControl(settings, local, "english")).toBe("uk");
	});

	it("shows each check on unless skipped, and turning one off skips it", () => {
		const settings = mergeSettings({});
		expect(readControl(settings, local, "check:typos")).toBe(true);
		writeControl(settings, local, "check:typos", false);
		writeControl(settings, local, "check:commas", false);
		writeControl(settings, local, "check:commas", false);
		expect(settings.skip).toEqual(["typos", "commas"]);
		expect(readControl(settings, local, "check:typos")).toBe(false);
		writeControl(settings, local, "check:typos", true);
		expect(settings.skip).toEqual(["commas"]);
	});

	it("names every check prosefix has but capitals, which has its own toggle", () => {
		expect([...Object.keys(CHECK_LABELS), "capitals"].sort()).toEqual([...TIERS].sort());
	});

	it("reads a convention as the guide's rule until one is chosen, and back", () => {
		const settings = mergeSettings({});
		expect(readControl(settings, local, "convention:serial_comma")).toBe("");
		writeControl(settings, local, "convention:serial_comma", "never");
		expect(settings.conventions).toEqual({ serial_comma: "never" });
		expect(runOptions(settings).conventions).toEqual({ serial_comma: "never" });
		writeControl(settings, local, "convention:serial_comma", "");
		expect(settings.conventions).toEqual({});
	});

	it("drops saved conventions prosefix doesn't know", () => {
		expect(mergeSettings({ conventions: { serial_comma: "never", numbers: "roman", nope: "x" } }).conventions)
			.toEqual({ serial_comma: "never" });
	});

	it("keeps -ise as a UK spelling override, since the Oxford guide's rule is Oxford spelling", () => {
		expect(mergeSettings({ conventions: { uk_spelling: "ise" } }).conventions).toEqual({ uk_spelling: "ise" });
		expect(runOptions(mergeSettings({ conventions: { uk_spelling: "ise" } })).conventions).toEqual({ uk_spelling: "ise" });
	});

	it("drops saved skip names prosefix doesn't know", () => {
		expect(mergeSettings({ skip: ["typos", "nope", 3] }).skip).toEqual(["typos"]);
	});

	it("shows blank for no jobs or timeout", () => {
		const settings = mergeSettings({});
		expect(readControl(settings, local, "jobs")).toBe("");
		writeControl(settings, local, "jobs", "3");
		writeControl(settings, local, "timeout", "12.5");
		expect(settings.jobs).toBe(3);
		expect(settings.timeout).toBe(12.5);
		writeControl(settings, local, "jobs", " ");
		expect(settings.jobs).toBeNull();
	});

	it("reads and writes per-device settings into the local object", () => {
		const settings = mergeSettings({});
		const here = { ...local };
		writeControl(settings, here, "extraEnv", "A=1");
		expect(here.extraEnv).toBe("A=1");
		expect(readControl(settings, here, "extraEnv")).toBe("A=1");
	});

	it("validates jobs and timeout", () => {
		expect(validateControl("jobs", "")).toBeUndefined();
		expect(validateControl("jobs", "4")).toBeUndefined();
		expect(validateControl("jobs", "0")).toBeDefined();
		expect(validateControl("jobs", "2.5")).toBeDefined();
		expect(validateControl("timeout", "30.5")).toBeUndefined();
		expect(validateControl("timeout", "-1")).toBeDefined();
		expect(validateControl("timeout", "abc")).toBeDefined();
	});

	it("validates the extra environment lines", () => {
		expect(validateControl("extraEnv", "A=1\n# note\n\nB=2")).toBeUndefined();
		expect(validateControl("extraEnv", "A=1\nbroken")).toMatch(/broken/);
	});
});

describe("rememberRunChoices", () => {
	it("makes the run dialog's choices the defaults and stops asking", () => {
		const settings: Settings = { ...DEFAULT_SETTINGS, skip: ["typos"], jobs: 4 };
		const options = { ...runOptions(settings), english: "uk" as const, style: "oxford" as const, model: "none" as const };
		rememberRunChoices(settings, options);
		expect(settings).toEqual({
			...DEFAULT_SETTINGS, skip: ["typos"], jobs: 4, english: "uk", style: "oxford", model: "none", showRunDialog: false,
		});
		expect(runOptions(settings)).toEqual(options);
	});

	it("keeps More options' choices too", () => {
		const settings: Settings = { ...DEFAULT_SETTINGS, skip: [] };
		const options = { ...runOptions(settings), skip: ["typos", "capitals"], keyboardCharacters: true };
		rememberRunChoices(settings, options);
		expect(settings).toMatchObject({ skip: ["typos"], capitals: false, keyboardCharacters: true });
		expect(runOptions(settings)).toEqual(options);
	});
});
