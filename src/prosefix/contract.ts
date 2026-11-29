// Types for the prosefix CLI's JSON, mirroring section 2 of the plugin contract field for field.
// All offsets are UTF-16 code units, which are JS string indexes. This file has no runtime imports.

/** A fix prosefix made. Offsets are into the input text. */
export interface Change {
	id: string;
	pass: string;
	check: string;
	start: number;
	end: number;
	line: number;
	before: string;
	after: string;
	reason: string;
	decided_by: string;
	confidence: number;
	depends_on: string[];
}

/**
 * Something for the user to look at. With `options` and `key` it is a question, and `start` and `end` are offsets
 * into the file line's `output`. Other items are notes.
 */
export interface ReviewItem {
	pass: string;
	line: number;
	kind: string;
	check: string;
	message: string;
	start?: number;
	end?: number;
	options?: string[];
	suggestion?: string | null;
	confidence?: number | null;
	reason?: string;
	key?: string;
	/** The rule for the person answering: the distinction in the target variety or style, with a tiny example. */
	explain?: string;
}

export interface FileSettings {
	target: string;
	/** The style guide as set, null when automatic. */
	style: string | null;
	only: string[];
	skip: string[];
	target_source: string;
	/** The style guide the passes use: `style` when set, else the target's default (prosefix 0.5.0). */
	guide: string;
	/** Where `style` came from: "flag", "front matter", "project" or "default" (prosefix 0.5.0). */
	style_source: string;
	detected?: Record<string, number>;
}

/** What `prosefix --settings --json` prints: each note's settings, as a run would use them. */
export interface SettingsReport {
	schema: number;
	prosefix: string;
	files: Array<{ path: string; status: "ok" | "skipped" | "error"; reason: string | null; settings: FileSettings }>;
}

/** One file's result. For `error` only `path`, `status`, `reason` and `settings` are present. */
export interface FileLine {
	type: "file";
	path: string;
	status: "changed" | "unchanged" | "skipped" | "error";
	reason: string;
	input_sha256?: string;
	settings: FileSettings;
	changes?: Change[];
	review?: ReviewItem[];
	/** The full settled text. */
	output?: string;
}

export interface Skipped {
	what: string;
	why: string;
	fix: string;
}

export interface SummaryLine {
	type: "summary";
	schema: number;
	prosefix: string;
	/** Null when prosefix has no language model. `error` is the run's first model failure, or null. */
	endpoint: { url: string; model: string; source: string; error: string | null } | null;
	skipped: Skipped[];
}

/** An option's text, `"KEEP"` to leave the text as it is, or custom text. */
export type Choice = string | { text: string };

/** An answer to a question. */
export interface Answer {
	path: string;
	key: string;
	choice: Choice;
	/** The question's text at `start`:`end` in `output`. With `options`, it lets prosefix carry the answer over to
	 * the same question under a new key, when another answer in the batch changed its sentence. */
	word?: string;
	options?: string[];
	/** The question's UTF-16 offsets into the `output` it came from. */
	start?: number;
	end?: number;
}

/**
 * Keeps a change's text: later runs don't make the change at that place. `start` and `end` are the
 * span of `before` in the note's text now, after the plugin undid the change; prosefix checks it there.
 */
export interface Keep {
	path: string;
	keep: { check: string; before: string; after: string; start: number; end: number };
}

/** Removes the answer or keep stored under `forget`. */
export interface Forget {
	path: string;
	forget: string;
}

export type Decision = Answer | Keep | Forget;

export interface DecideResult {
	written: number;
	caches: string[];
	/** One key per decision, in the order given: the question's key, a keep's key, a forgotten key. */
	keys: string[];
	forgotten: number;
}

export interface DoctorTool {
	name: string;
	found: boolean;
	version: string | null;
	path: string | null;
	adds: string;
	fix: string;
}

export interface DoctorReport {
	schema: number;
	prosefix: string;
	python: string;
	tools: DoctorTool[];
	endpoint: { found: boolean; url: string | null; model: string | null; source: string | null; error: string | null };
	config_file: string | null;
	settings_file: string | null;
}

export interface EndpointCheck {
	ok: boolean;
	url: string;
	model: string;
	models: string[];
	/** Each model's creation time in Unix seconds, or null when the endpoint doesn't say. */
	model_info?: Array<{ id: string; created: number | null }>;
	latency_ms: number | null;
	error: string | null;
}

export interface SetupResult {
	ok: boolean;
	written: string | null;
	url: string;
	model: string;
	error: string | null;
}

/** prosefix's choice for leaving the text as it is. */
export const KEEP = "KEEP";

export function isQuestion(item: ReviewItem): boolean {
	return (item.options?.length ?? 0) > 0 && !!item.key;
}
