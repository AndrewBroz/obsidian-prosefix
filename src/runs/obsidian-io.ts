// Reads and writes notes through Obsidian. A note open in an editor is written through the editor, so the user's
// cursor and undo history survive; any other note is written with Vault.process.
import { isAbsolute, relative, sep } from "node:path";
import { type App, type Editor, FileSystemAdapter, MarkdownView, normalizePath } from "obsidian";
import { editorHolds, editorLineEnds, minimalEdit, sha256 } from "../text";
import { walkedByProsefix, type NoteIO } from "./notes-io";

/** Obsidian's path for the vault's root folder. */
const ROOT = "/";

export class ObsidianNoteIO implements NoteIO {
	constructor(private app: App) {}

	/** The plugin is desktop only, so the vault is always on the file system. */
	private get adapter(): FileSystemAdapter {
		const adapter = this.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) throw new Error("The vault is not on the file system.");
		return adapter;
	}

	/** The editor of a loaded Markdown view showing the note. A deferred view has no editor, and its note isn't open. */
	private editor(path: string): Editor | null {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file?.path === path) return view.editor;
		}
		return null;
	}

	read(path: string): Promise<string> {
		const file = this.app.vault.getFileByPath(path);
		if (!file) return Promise.reject(new Error(`${path} was not found.`));
		return this.app.vault.read(file);
	}

	async write(path: string, expectedSha: string, text: string): Promise<"written" | "conflict" | "missing"> {
		const file = this.app.vault.getFileByPath(path);
		if (!file) return "missing";
		const editor = this.editor(path);
		if (editor) {
			const current = editor.getValue();
			// The file is read only when the editor's text doesn't match, which is a CRLF note or a real conflict.
			const matches = sha256(current) === expectedSha || editorHolds(current, expectedSha, await this.app.vault.read(file));
			if (!matches || editor.getValue() !== current) return "conflict";
			// The editor holds "\n" line endings. Diffing against the output with them keeps an edit from starting
			// between a "\r" and its "\n", which the editor would read as two line breaks.
			const edit = minimalEdit(current, editorLineEnds(text));
			if (edit) editor.replaceRange(edit.text, editor.offsetToPos(edit.from), editor.offsetToPos(edit.to));
			return "written";
		}
		const check = { matched: false };
		await this.app.vault.process(file, (data) => {
			check.matched = sha256(data) === expectedSha;
			return check.matched ? text : data;
		});
		return check.matched ? "written" : "conflict";
	}

	fullPath(path: string): string {
		const adapter = this.adapter;
		return path === ROOT ? adapter.getBasePath() : adapter.getFullPath(normalizePath(path));
	}

	vaultPath(full: string): string | null {
		const rel = relative(this.adapter.getBasePath(), full);
		// A root file may be named "..notes.md", so only ".." as a whole segment leaves the vault.
		if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
		return normalizePath(rel);
	}

	async save(path: string): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file?.path === path) await view.save();
		}
	}

	openEditorText(path: string): string | null {
		return this.editor(path)?.getValue() ?? null;
	}

	listNotes(folder: string): string[] {
		return this.app.vault.getFiles().map((f) => f.path).filter((path) => walkedByProsefix(path, folder));
	}
}
