// How the run controller reads and writes notes. ObsidianNoteIO (obsidian-io.ts) is the real one; tests use a map.
import { sha256 } from "../text";

export interface NoteIO {
	read(path: string): Promise<string>;
	/**
	 * Writes `text` only when the note's current text hashes to `expectedSha` (see editorHolds for a note open in an
	 * editor).
	 */
	write(path: string, expectedSha: string, text: string): Promise<"written" | "conflict" | "missing">;
	/** The absolute path prosefix reads. */
	fullPath(path: string): string;
	/** The vault path for an absolute path, or null when it is outside the vault. */
	vaultPath(full: string): string | null;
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

/**
 * Whether a note open in an editor still holds the text prosefix read. The editor's text must hash to
 * `expectedSha`, or be the file's text with the editor's line endings.
 *
 * Obsidian's editor ends every line with "\n", whatever the file uses. A folder run reads a CRLF note from disk, so
 * its hash is of the CRLF text, which the editor never holds. When the editor shows exactly the file with "\n" line
 * endings (no unsaved edits), it holds what prosefix read. The plugin still writes only prosefix's output, and the
 * editor turns its line breaks into "\n" as it does for any text. Obsidian saves the note with "\n" after any
 * edit, so this is the line ending the note ends up with anyway.
 */
export function editorHolds(editorText: string, expectedSha: string, fileText: string | null): boolean {
	if (sha256(editorText) === expectedSha) return true;
	return fileText !== null && sha256(fileText) === expectedSha && editorLineEnds(fileText) === editorText;
}

/** The text with the line breaks an editor gives it: "\r\n" and a lone "\r" become "\n", as CodeMirror splits lines. */
export function editorLineEnds(text: string): string {
	return text.replace(/\r\n?/g, "\n");
}
