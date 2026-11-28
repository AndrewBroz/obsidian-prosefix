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
	jobs: number | null;
	timeout: number | null;
}

/** prosefix's own list of tiers, for validating the "skip" setting. */
export const TIERS = [
	"variety", "guide", "ambiguous", "numbers", "serial-comma", "abbreviations", "punctuation",
	"hygiene", "mechanical", "basics", "typos", "adjudicated", "capitals", "compounds", "commas",
];

/** `llmOverride` wins over the model option. The plugin uses it to re-run from the cache after answers. */
export function runArgs(
	opts: RunOptions,
	target: { paths: string[] } | { stdinFilename: string },
	llmOverride?: "cached",
): string[] {
	const args = ["--json-lines"];
	if (opts.english !== "detect") args.push("--target", opts.english);
	if (opts.style) args.push("--style", opts.style);
	const llm = llmOverride ?? (opts.model === "auto" ? null : opts.model);
	if (llm) args.push("--llm", llm);
	if (opts.skip.length > 0) args.push("--skip", opts.skip.join(","));
	if (opts.jobs !== null) args.push("--jobs", String(opts.jobs));
	if (opts.timeout !== null) args.push("--timeout", String(opts.timeout));
	if ("paths" in target) args.push(...target.paths);
	else args.push("-", "--stdin-filename", target.stdinFilename);
	return args;
}
