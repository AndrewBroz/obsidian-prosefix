// The vault's accepted words: prosefix's accept file, named by `accept_file` in the vault's settings file. prosefix
// never changes or flags a word listed there, and the CLI and CI read the same file. The file has one entry per line;
// blank lines and lines starting with # are skipped. This module has no runtime import of obsidian.
/** Where a new accept file goes, inside the folder prosefix already uses for its cache. */
export const ACCEPT_FILE = ".prosefix/accept.txt";

/** The settings file the plugin creates when the vault has none. */
export const NEW_SETTINGS_FILE = "prosefix.toml";

/** The parts of Obsidian's DataAdapter this module uses. Paths are vault-relative. */
export interface Files {
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
	write(path: string, data: string): Promise<void>;
	mkdir(path: string): Promise<void>;
}

/** The vault's settings file, and the table that holds prosefix's keys there: null for the top level. */
interface SettingsFile {
	path: string;
	table: string | null;
}

/**
 * The checks of changes and items about one word's spelling: prosefix's spelling questions, LanguageTool's spelling
 * rules, the typos tool, and stylefix's spelling checks. stylefix's variant checks (color to colour) are left out:
 * they convert a correct word to the note's variety.
 */
const SPELLING_CHECK = /^(?:spelling|typos|MORFOLOGIK_RULE_\w+|Spelling\.\w+)$/i;
const VARIANT_CHECK = /Variant$/;

/** A word that fits on one line of the accept file: letters, maybe with digits, apostrophes, dots or hyphens. */
const WORD = /^[\p{L}\p{M}\p{N}'’.-]+$/u;
const MAX_WORD = 64;

/**
 * The word "Add to dictionary" adds for a spelling change or item, or null for others. `words` is the text it is
 * about: a change's `before`, or the words an item covers.
 */
export function dictionaryWord(item: { check: string }, words: string | undefined): string | null {
	const word = words?.trim() ?? "";
	if (!SPELLING_CHECK.test(item.check) || VARIANT_CHECK.test(item.check)) return null;
	return word.length <= MAX_WORD && WORD.test(word) && /\p{L}/u.test(word) ? word : null;
}

/** The entries of an accept file: its lines without blanks and comments. */
export function acceptEntries(text: string): string[] {
	return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));
}

/** A table header line, `[name]` or `[[name]]`. */
const HEADER = /^\s*\[\[?\s*([^\]]*?)\s*\]\]?\s*(?:#.*)?$/;
/** The accept_file key line, bare or quoted, and the rest of the line. */
const KEY = /^\s*(?:accept_file|"accept_file"|'accept_file')\s*=\s*(.*)$/;

/** The lines of `table` in the settings file's lines, from just after its header to the next header. Null when absent. */
function tableLines(lines: string[], table: string | null): { from: number; to: number } | null {
	const headerName = (line: string): string | null => HEADER.exec(line)?.[1]?.replace(/\s*\.\s*/g, ".") ?? null;
	let from = 0;
	if (table !== null) {
		const at = lines.findIndex((l) => headerName(l) === table);
		if (at < 0) return null;
		from = at + 1;
	}
	const next = lines.findIndex((l, i) => i >= from && headerName(l) !== null);
	return { from, to: next < 0 ? lines.length : next };
}

/** A TOML string value with an optional comment after it. Throws for anything else, such as a multi-line string. */
function tomlString(value: string, path: string): string {
	const basic = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(value);
	if (basic) {
		try {
			return JSON.parse(`"${basic[1] ?? ""}"`) as string;
		} catch {
			// An escape TOML has and JSON lacks, such as \e. The plugin doesn't guess.
		}
	}
	const literal = /^'([^']*)'\s*(?:#.*)?$/.exec(value);
	if (literal) return literal[1] ?? "";
	throw new Error(`Can't read accept_file in ${path}. Write it as accept_file = "${ACCEPT_FILE}".`);
}

/** `accept_file` as the settings file sets it in `table`, or null when it doesn't. */
export function readAcceptFile(toml: string, table: string | null, path: string): string | null {
	const lines = toml.split(/\r?\n/);
	const range = tableLines(lines, table);
	if (!range) return null;
	for (let i = range.from; i < range.to; i++) {
		const value = KEY.exec(lines[i] ?? "")?.[1];
		if (value !== undefined) return tomlString(value.trim(), path);
	}
	return null;
}

/**
 * The settings file with `accept_file` set to `name` in `table`. The line goes after the table's last line, before
 * any blank lines, so it never lands in another table or inside a value that spans lines. The file's line endings
 * are kept.
 */
export function withAcceptFile(toml: string, table: string | null, name: string): string {
	const eol = toml.includes("\r\n") ? "\r\n" : "\n";
	const lines = toml.split(/\r?\n/);
	const line = `accept_file = ${JSON.stringify(name)}`;
	const range = tableLines(lines, table);
	if (!range) throw new Error(`No [${table ?? ""}] table to add accept_file to.`);
	let at = range.to;
	while (at > range.from && (lines[at - 1] ?? "").trim() === "") at--;
	lines.splice(at, 0, line);
	return lines.join(eol);
}

/**
 * A vault-relative path from `accept_file`, which prosefix reads relative to the settings file's folder: the vault
 * root here. Throws for a path outside the vault, which prosefix refuses too.
 */
export function vaultPath(name: string, settingsPath: string): string {
	const parts: string[] = [];
	for (const part of name.replace(/\\/g, "/").split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") {
			if (parts.pop() === undefined) parts.push("..");
		} else parts.push(part);
	}
	if (name.startsWith("/") || /^[A-Za-z]:/.test(name) || parts.length === 0 || parts.includes("..")) {
		throw new Error(`accept_file in ${settingsPath} must be a file inside the vault, not "${name}".`);
	}
	return parts.join("/");
}

/** The vault's accept file: reading it, writing it, and adding a word, with the settings file set up as needed. */
export class AcceptedWords {
	/** Writes one at a time, so two quick adds don't lose a word. */
	private queue: Promise<unknown> = Promise.resolve();

	constructor(private files: Files) {}

	/**
	 * The vault's settings file, chosen as prosefix chooses a folder's: prosefix.toml, then .prosefix.toml, then
	 * pyproject.toml with a [tool.prosefix] table. Null when there is none.
	 */
	private async settingsFile(): Promise<SettingsFile | null> {
		for (const path of ["prosefix.toml", ".prosefix.toml"]) {
			if (await this.files.exists(path)) return { path, table: null };
		}
		if (!(await this.files.exists("pyproject.toml"))) return null;
		const toml = await this.files.read("pyproject.toml");
		if (tableLines(toml.split(/\r?\n/), "tool.prosefix")) return { path: "pyproject.toml", table: "tool.prosefix" };
		// A new prosefix.toml would hide prosefix settings written another way, such as a dotted key.
		if (/^\s*(?:tool\s*\.\s*)?prosefix\s*[.=]/m.test(toml)) {
			throw new Error(`pyproject.toml sets prosefix's settings in a way the plugin can't edit. Add accept_file = "${ACCEPT_FILE}" there by hand.`);
		}
		return null;
	}

	/** The accept file's vault path, or null when no settings file names one yet. */
	private async find(): Promise<string | null> {
		const file = await this.settingsFile();
		if (!file) return null;
		const name = readAcceptFile(await this.files.read(file.path), file.table, file.path);
		return name === null ? null : vaultPath(name, file.path);
	}

	/**
	 * The accept file's vault path, naming one first when needed: a settings file without `accept_file` gets it, and
	 * a vault without one gets prosefix.toml.
	 */
	private async ensure(): Promise<string> {
		const found = await this.find();
		if (found !== null) return found;
		const file = await this.settingsFile();
		const toml = file ? await this.files.read(file.path) : "";
		await this.files.write(file?.path ?? NEW_SETTINGS_FILE, withAcceptFile(toml, file?.table ?? null, ACCEPT_FILE));
		return ACCEPT_FILE;
	}

	/** The accept file's text, or "" when there is none yet. */
	async read(): Promise<string> {
		const path = await this.find();
		return path !== null && (await this.files.exists(path)) ? this.files.read(path) : "";
	}

	/** Replaces the accept file's text. Empty text with no file yet creates nothing. */
	write(text: string): Promise<void> {
		return this.serial(async () => {
			if (text.trim() === "" && (await this.read()) === "") return;
			await this.save(await this.ensure(), text === "" || text.endsWith("\n") ? text : `${text}\n`);
		});
	}

	/** Adds a word on a line of its own. False when the file already lists it. */
	add(word: string): Promise<boolean> {
		return this.serial(async () => {
			const path = await this.ensure();
			const text = (await this.files.exists(path)) ? await this.files.read(path) : "";
			if (acceptEntries(text).includes(word)) return false;
			const eol = text.includes("\r\n") ? "\r\n" : "\n";
			await this.save(path, `${text === "" || text.endsWith("\n") ? text : text + eol}${word}${eol}`);
			return true;
		});
	}

	private async save(path: string, text: string): Promise<void> {
		const parts = path.split("/").slice(0, -1);
		for (let i = 1; i <= parts.length; i++) {
			const dir = parts.slice(0, i).join("/");
			if (!(await this.files.exists(dir))) await this.files.mkdir(dir);
		}
		await this.files.write(path, text);
	}

	private serial<T>(work: () => Promise<T>): Promise<T> {
		const next = this.queue.then(work, work);
		this.queue = next.catch(() => undefined);
		return next;
	}
}
