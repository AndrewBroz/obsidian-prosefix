// How the run controller reads and writes notes. ObsidianNoteIO (obsidian-io.ts) is the real one; tests use a map.

export interface NoteIO {
	read(path: string): Promise<string>;
	/** Writes `text` only when the note's current text hashes to `expectedSha`. */
	write(path: string, expectedSha: string, text: string): Promise<"written" | "conflict" | "missing">;
	/** The absolute path prosefix reads. */
	fullPath(path: string): string;
	/** The vault path for an absolute path, or null when it is outside the vault. */
	vaultPath(full: string): string | null;
	/** The editor's text when the note is open in an editor, else null. */
	openEditorText(path: string): string | null;
	/** The vault paths of the notes in a folder and its subfolders. */
	listNotes(folder: string): string[];
}
