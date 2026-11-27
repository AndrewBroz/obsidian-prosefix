// Reads and writes notes through Obsidian. A note open in an editor is written through the editor, so the user's
// cursor and undo history survive; any other note is written with Vault.process.
import { isAbsolute, relative, sep } from "node:path";
import { type App, type Editor, FileSystemAdapter, MarkdownView, normalizePath, TFile, Vault } from "obsidian";
import { minimalEdit, sha256 } from "../text";
import type { NoteIO } from "./notes-io";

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
			if (sha256(current) !== expectedSha) return "conflict";
			const edit = minimalEdit(current, text);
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

	openEditorText(path: string): string | null {
		return this.editor(path)?.getValue() ?? null;
	}

	listNotes(folder: string): string[] {
		const vault = this.app.vault;
		if (folder === ROOT) return vault.getMarkdownFiles().map((f) => f.path);
		const root = vault.getFolderByPath(folder);
		if (!root) return [];
		const paths: string[] = [];
		Vault.recurseChildren(root, (f) => {
			if (f instanceof TFile && f.extension === "md") paths.push(f.path);
		});
		return paths;
	}
}
