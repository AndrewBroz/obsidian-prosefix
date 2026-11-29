// The plugin's settings, kept free of runtime imports from obsidian so vitest can load it.
// Shared settings live in data.json. The prosefix location, extra PATH and extra environment are per device:
// they live in the app's local storage, so they don't sync to other machines.
import { TIERS, type English, type ModelUse, type RunOptions, type StyleGuide } from "./prosefix/args";
import type { FileSettings, SettingsReport } from "./prosefix/contract";

export interface Settings {
	english: English;
	style: StyleGuide;
	model: ModelUse;
	showRunDialog: boolean;
	/** Mark the changes of each note's newest run in its editor (marks.ts). */
	showMarks: boolean;
	/** Fix capital letters: sentence starts and names such as "paris". Off adds "capitals" to the tiers skipped. */
	capitals: boolean;
	skip: string[];
	/** Write quotes, apostrophes and dashes as typed, for notes whose theme or publishing tool converts them. */
	keyboardCharacters: boolean;
	/** The style guide's rules the user overrides, by prosefix's names (CONVENTION_LABELS). */
	conventions: Record<string, string>;
	jobs: number | null;
	timeout: number | null;
	/** Set when the user chose "Skip for now" at the model step of setup. */
	modelSkipped: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
	english: "detect", style: "", model: "auto", showRunDialog: true, showMarks: true, capitals: true, skip: [],
	keyboardCharacters: false, conventions: {}, jobs: null, timeout: null,
	modelSkipped: false,
};

export interface LocalSettings {
	prosefixPath: string;
	extraPath: string;
	extraEnv: string;
}

export const LOCAL_KEYS = {
	prosefixPath: "prosefix-path",
	extraPath: "prosefix-extra-path",
	extraEnv: "prosefix-extra-env",
} as const;

/** The part of `App` that holds per-device values. */
export interface LocalStorage {
	loadLocalStorage(key: string): unknown;
	saveLocalStorage(key: string, data: unknown): void;
}

export function loadLocal(storage: LocalStorage): LocalSettings {
	const read = (key: string): string => {
		const value = storage.loadLocalStorage(key);
		return typeof value === "string" ? value : "";
	};
	return {
		prosefixPath: read(LOCAL_KEYS.prosefixPath),
		extraPath: read(LOCAL_KEYS.extraPath),
		extraEnv: read(LOCAL_KEYS.extraEnv),
	};
}

export function saveLocal(storage: LocalStorage, local: LocalSettings): void {
	storage.saveLocalStorage(LOCAL_KEYS.prosefixPath, local.prosefixPath);
	storage.saveLocalStorage(LOCAL_KEYS.extraPath, local.extraPath);
	storage.saveLocalStorage(LOCAL_KEYS.extraEnv, local.extraEnv);
}

/** The words the settings tab and the run dialog show for each choice. */
export const ENGLISH_NAME = "English variety";
export const ENGLISH_LABELS: Record<English, string> = { detect: "Match the note", us: "US", uk: "UK" };
export const STYLE_LABELS: Record<StyleGuide, string> = {
	"": "Automatic (matches the English variety chosen above)",
	chicago: "Chicago", gpo: "GPO", ap: "AP", apa: "APA", oxford: "Oxford", guardian: "Guardian", none: "None",
};
/**
 * The words for "Automatic" once prosefix has said which guide it picks for the notes: "Automatic (Oxford)", or
 * "Automatic (Chicago or Oxford, by note)" when notes differ. Null when no note says, so the plain words stay.
 */
export function automaticLabel(report: SettingsReport): string | null {
	return byNote("Automatic", report, (s) => (STYLE_LABELS as Record<string, string>)[s.guide] ?? s.guide);
}

/** The words for "Match the note" once prosefix has said which variety it finds: "Match the note (US)". */
export function matchLabel(report: SettingsReport): string | null {
	return byNote(ENGLISH_LABELS.detect, report, (s) => s.target.toUpperCase());
}

/** `words` with the names the readable notes give, as "words (A)" or "words (A or B, by note)". Null without any. */
function byNote(words: string, report: SettingsReport, name: (settings: FileSettings) => string): string | null {
	const names = [...new Set(report.files.filter((f) => f.status === "ok").map((f) => name(f.settings)))].sort();
	const last = names.pop();
	if (last === undefined) return null;
	return names.length === 0 ? `${words} (${last})` : `${words} (${names.join(", ")} or ${last}, by note)`;
}

/**
 * The style guide's rules a user can override, by prosefix's names, with the words for each choice. The empty choice
 * passes no flag: the guide's rule, unless a note or prosefix settings file sets one.
 */
export const CONVENTION_LABELS: Record<string, { name: string; desc: string; options: Record<string, string> }> = {
	serial_comma: {
		name: "Serial comma", desc: "The comma before the last item of a list.",
		options: { "": "The style guide's rule", always: "Always: red, white, and blue", never: "Never: red, white and blue" },
	},
	quote_punctuation: {
		name: "Commas and full stops at quotes", desc: "Whether they go inside a closing quote.",
		options: { "": "The style guide's rule", inside: "Always inside: “word,”", logical: "Only where they belong: “word”," },
	},
	numbers: {
		name: "Numbers", desc: "Whether small numbers are spelled out.",
		options: { "": "The style guide's rule", words: "Spell out small numbers", numerals: "Leave numerals" },
	},
	uk_spelling: {
		name: "UK spelling",
		desc: "Oxford spelling uses -ize where the ending is a Greek suffix, but keeps analyse and advertise. The Oxford guide uses it; the others use -ise.",
		options: { "": "The style guide's rule", ise: "-ise: realise, analyse", oxford: "Oxford: realize, analyse" },
	},
	voice: {
		name: "Matters of taste", desc: "Commas and other choices a writer may make either way.",
		options: { "": "Apply the style guide's choice", own: "Ask me about each one" },
	},
};

export const MODEL_LABELS: Record<ModelUse, string> = {
	auto: "Use it", cached: "Only answers it gave before", none: "Don't use it",
};

const ENGLISH: readonly string[] = Object.keys(ENGLISH_LABELS);
const STYLES: readonly string[] = Object.keys(STYLE_LABELS);
const MODELS: readonly string[] = Object.keys(MODEL_LABELS);

function positive(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** Saved data with unknown keys dropped. A missing or invalid value gets its default. */
export function mergeSettings(saved: unknown): Settings {
	const s = (typeof saved === "object" && saved !== null ? saved : {}) as Record<string, unknown>;
	const d = DEFAULT_SETTINGS;
	return {
		english: ENGLISH.includes(s.english as string) ? (s.english as English) : d.english,
		style: STYLES.includes(s.style as string) ? (s.style as StyleGuide) : d.style,
		model: MODELS.includes(s.model as string) ? (s.model as ModelUse) : d.model,
		showRunDialog: typeof s.showRunDialog === "boolean" ? s.showRunDialog : d.showRunDialog,
		showMarks: typeof s.showMarks === "boolean" ? s.showMarks : d.showMarks,
		capitals: typeof s.capitals === "boolean" ? s.capitals : d.capitals,
		// Names prosefix doesn't know are dropped: older versions took the list as typed text.
		skip: Array.isArray(s.skip) ? s.skip.filter((x): x is string => typeof x === "string" && TIERS.includes(x)) : [],
		// Plugin 0.4.1 called it straightQuotes.
		conventions: conventionsOf(s.conventions),
		keyboardCharacters: typeof s.keyboardCharacters === "boolean" ? s.keyboardCharacters
			: typeof s.straightQuotes === "boolean" ? s.straightQuotes : d.keyboardCharacters,
		jobs: positive(s.jobs) ? s.jobs : d.jobs,
		timeout: positive(s.timeout) ? s.timeout : d.timeout,
		modelSkipped: typeof s.modelSkipped === "boolean" ? s.modelSkipped : d.modelSkipped,
	};
}

/** The saved conventions that prosefix knows, with values it takes. */
function conventionsOf(saved: unknown): Record<string, string> {
	if (typeof saved !== "object" || saved === null) return {};
	return Object.fromEntries(Object.entries(saved).filter(([name, value]) =>
		typeof value === "string" && value !== "" && value in (CONVENTION_LABELS[name]?.options ?? {})));
}

export function runOptions(settings: Settings): RunOptions {
	const { english, style, model, capitals, skip, keyboardCharacters, conventions, jobs, timeout } = settings;
	const skipped = capitals || skip.includes("capitals") ? [...skip] : [...skip, "capitals"];
	return { english, style, model, skip: skipped, keyboardCharacters, conventions: { ...conventions }, jobs, timeout };
}

/** "Don't show this again" in the run dialog: its choices become the defaults, and runs stop asking. */
export function rememberRunChoices(settings: Settings, options: RunOptions): void {
	const { english, style, model, keyboardCharacters } = options;
	const capitals = !options.skip.includes("capitals");
	const skip = options.skip.filter((tier) => tier !== "capitals");
	const conventions = { ...options.conventions };
	Object.assign(settings, { english, style, model, keyboardCharacters, conventions, capitals, skip, showRunDialog: false });
}

/**
 * What each check does, in prosefix's order, for "Checks to include". Capital letters has its own toggle in Defaults,
 * since it changes more than the others.
 */
export const CHECK_LABELS: Record<string, string> = {
	variety: "US or UK spelling",
	guide: "The style guide's word choices",
	ambiguous: "Words spelled by meaning, such as licence and license",
	numbers: "Numbers as words or numerals",
	"serial-comma": "The serial comma",
	abbreviations: "Abbreviations, such as e.g. and Dr.",
	punctuation: "Dashes, number ranges, quotes and apostrophes",
	hygiene: "Line endings and stray spaces",
	mechanical: "Grammar, with LanguageTool",
	basics: "Doubled words, and spaces around commas and full stops",
	typos: "Misspellings",
	adjudicated: "LanguageTool's corrections, checked by the language model",
	confusables: "Words often confused, such as its and it's",
	compounds: "Compound words, such as e-mail and email",
	commas: "Comma placement",
};

/** A check's control in "Checks to include": on runs the check, off adds it to `skip`. */
export type CheckKey = `check:${string}`;

/** A convention's control: its value, or "" for the guide's rule. */
export type ConventionKey = `convention:${string}`;

/** The keys of the settings controls: every setting, the three per-device ones, one per check and one per convention. */
export type ControlKey = keyof Settings | keyof LocalSettings | CheckKey | ConventionKey;

function isLocalKey(key: ControlKey): key is keyof LocalSettings {
	return key in LOCAL_KEYS;
}

function isCheckKey(key: ControlKey): key is CheckKey {
	return key.startsWith("check:");
}

function isConventionKey(key: ControlKey): key is ConventionKey {
	return key.startsWith("convention:");
}

/** The value a control shows. A check is on unless skipped, and no jobs or timeout is blank. */
export function readControl(settings: Settings, local: LocalSettings, key: ControlKey): unknown {
	if (isLocalKey(key)) return local[key];
	if (isCheckKey(key)) return !settings.skip.includes(key.slice("check:".length));
	if (isConventionKey(key)) return settings.conventions[key.slice("convention:".length)] ?? "";
	if (key === "jobs" || key === "timeout") return settings[key] === null ? "" : String(settings[key]);
	return settings[key];
}

/** Stores what a control holds. The text for jobs and timeout is parsed; validate it first. */
export function writeControl(settings: Settings, local: LocalSettings, key: ControlKey, value: unknown): void {
	if (isLocalKey(key)) local[key] = String(value);
	else if (isCheckKey(key)) {
		const tier = key.slice("check:".length);
		settings.skip = value === true ? settings.skip.filter((t) => t !== tier) : [...new Set([...settings.skip, tier])];
	} else if (isConventionKey(key)) {
		const name = key.slice("convention:".length);
		const { [name]: _, ...rest } = settings.conventions;
		settings.conventions = value === "" ? rest : { ...rest, [name]: String(value) };
	}
	else if (key === "jobs" || key === "timeout") settings[key] = String(value).trim() === "" ? null : Number(value);
	else (settings as unknown as Record<string, unknown>)[key] = value;
}

/** A message for a value that can't be stored, or undefined when it is fine. */
export function validateControl(key: ControlKey, value: unknown): string | undefined {
	const text = String(value);
	if (key === "jobs") {
		return text.trim() === "" || /^[1-9]\d*$/.test(text.trim()) ? undefined : "Enter a whole number above 0, or leave blank.";
	}
	if (key === "timeout") {
		const n = Number(text);
		return text.trim() === "" || (Number.isFinite(n) && n > 0) ? undefined : "Enter a number above 0, or leave blank.";
	}
	if (key === "extraEnv") {
		const bad = text.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#") && l.indexOf("=") <= 0);
		return bad ? `"${bad}" is not in the form KEY=value.` : undefined;
	}
	return undefined;
}
