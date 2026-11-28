// How the run controller reads and writes notes. ObsidianNoteIO (obsidian-io.ts) is the real one; tests use a map.

export interface NoteIO {
	read(path: string): Promise<string>;
	/**
	 * Writes `text` only when the note's current text hashes to `expectedSha` (see editorHolds in text.ts for a note open
	 * in an editor).
	 */
	write(path: string, expectedSha: string, text: string): Promise<"written" | "conflict" | "missing">;
	/** The absolute path prosefix reads. */
	fullPath(path: string): string;
	/** The vault path for an absolute path, or null when it is outside the vault. */
	vaultPath(full: string): string | null;
	/** Saves the note to disk now when an editor holds unsaved edits to it, so another program reads them. */
	save(path: string): Promise<void>;
	/** The editor's text when the note is open in an editor, else null. */
	openEditorText(path: string): string | null;
	/** The vault paths of the notes prosefix fixes in a folder and its subfolders (see walkedByProsefix). */
	listNotes(folder: string): string[];
}

/** The extensions prosefix fixes when it walks a folder (EXTS in prosefix's cli.py). Case matters there too. */
const NOTE_EXTENSIONS = [".md", ".markdown"];

/**
 * Whether prosefix fixes the file at vault path `path` when it walks `folder` ("/" for the vault): a Markdown file
 * with no part of its path inside the folder starting with "." or named node_modules. That is prosefix's rule;
 * .git and the config folder start with ".".
 */
export function walkedByProsefix(path: string, folder: string): boolean {
	const prefix = folder === "/" ? "" : `${folder}/`;
	if (!path.startsWith(prefix) || !NOTE_EXTENSIONS.some((ext) => path.endsWith(ext))) return false;
	return path.slice(prefix.length).split("/").every((part) => !part.startsWith(".") && part !== "node_modules");
}
