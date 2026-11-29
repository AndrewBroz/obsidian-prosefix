// Turns the plugin's run options into prosefix arguments.

export type English = "detect" | "us" | "uk";
/**
 * The empty string passes no flag. prosefix then uses a prosefix settings file if one applies, or else the guide for
 * the variety: Chicago for US English, Oxford for UK English.
 */
export type StyleGuide = "" | "chicago" | "gpo" | "ap" | "apa" | "oxford" | "guardian" | "none";
export type ModelUse = "auto" | "cached" | "none";

export interface RunOptions {
	english: English;
	style: StyleGuide;
	model: ModelUse;
	skip: string[];
	/**
	 * Write quotes, apostrophes and dashes as typed on a keyboard (prosefix 0.7.0). False passes no flag, so a note or
	 * settings file decides.
	 */
	keyboardCharacters: boolean;
	/**
	 * prosefix's named conventions and voice, each overriding the style guide's rule for one matter, by prosefix's
	 * names: serial_comma, quote_punctuation, numbers, uk_spelling and voice (prosefix 0.7.0). A missing one passes no
	 * flag, so a note or settings file decides.
	 */
	conventions: Record<string, string>;
	jobs: number | null;
	timeout: number | null;
}

/** prosefix's own list of tiers, for validating the "skip" setting. */
export const TIERS = [
	"variety", "guide", "ambiguous", "numbers", "serial-comma", "abbreviations", "punctuation",
	"hygiene", "mechanical", "basics", "typos", "adjudicated", "capitals", "confusables", "compounds", "commas",
];

/** `llmOverride` wins over the model option. The plugin uses it to re-run from the cache after answers. */
export function runArgs(
	opts: RunOptions,
	target: { paths: string[] } | { stdinFilename: string },
	llmOverride?: "cached",
): string[] {
	const args = ["--json-lines", ...choiceArgs(opts)];
	const llm = llmOverride ?? (opts.model === "auto" ? null : opts.model);
	if (llm) args.push("--llm", llm);
	if (opts.jobs !== null) args.push("--jobs", String(opts.jobs));
	if (opts.timeout !== null) args.push("--timeout", String(opts.timeout));
	if ("paths" in target) args.push(...target.paths);
	else args.push("-", "--stdin-filename", target.stdinFilename);
	return args;
}

/** The flags that decide a note's settings: the English variety, the style guide, the tiers skipped and the conventions. */
function choiceArgs(opts: RunOptions): string[] {
	const args: string[] = [];
	if (opts.english !== "detect") args.push("--target", opts.english);
	if (opts.style) args.push("--style", opts.style);
	if (opts.skip.length > 0) args.push("--skip", opts.skip.join(","));
	if (opts.keyboardCharacters) args.push("--characters", "keyboard");
	for (const [name, value] of Object.entries(opts.conventions)) args.push(`--${name.replace(/_/g, "-")}`, value);
	return args;
}

/** Asks prosefix for the settings a run with these options would use on `paths`, without running (prosefix 0.5.0). */
export function settingsArgs(opts: RunOptions, paths: string[]): string[] {
	return ["--settings", "--json", ...choiceArgs(opts), ...paths];
}
