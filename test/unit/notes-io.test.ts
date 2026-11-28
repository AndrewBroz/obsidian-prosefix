import { describe, expect, it } from "vitest";
import { editorHolds, editorLineEnds, walkedByProsefix } from "../../src/runs/notes-io";
import { sha256 } from "../../src/text";

describe("editorHolds", () => {
	const crlf = "Line one teh.\r\nLine two.\r\n";

	it("matches an editor that shows the CRLF file with LF line endings", () => {
		expect(editorHolds("Line one teh.\nLine two.\n", sha256(crlf), crlf)).toBe(true);
	});

	it("matches text that hashes to the expected hash, without the file", () => {
		expect(editorHolds("Same.\n", sha256("Same.\n"), null)).toBe(true);
	});

	it("refuses an editor with unsaved edits", () => {
		expect(editorHolds("Line one teh.\nEdited.\n", sha256(crlf), crlf)).toBe(false);
	});

	it("refuses when the file isn't what prosefix read", () => {
		const changed = "Line one teh.\r\nLine two!\r\n";
		expect(editorHolds(editorLineEnds(changed), sha256(crlf), changed)).toBe(false);
	});
});

describe("editorLineEnds", () => {
	it("turns CRLF and a lone CR into LF", () => {
		expect(editorLineEnds("a\r\nb\rc\n")).toBe("a\nb\nc\n");
	});
});

describe("walkedByProsefix", () => {
	it("takes Markdown files in the folder and its subfolders", () => {
		expect(walkedByProsefix("Drafts/essay.md", "Drafts")).toBe(true);
		expect(walkedByProsefix("Drafts/sub/old.markdown", "Drafts")).toBe(true);
		expect(walkedByProsefix("essay.md", "/")).toBe(true);
	});

	it("leaves out other files and other folders", () => {
		expect(walkedByProsefix("Drafts/photo.png", "Drafts")).toBe(false);
		expect(walkedByProsefix("Drafts/essay.MD", "Drafts")).toBe(false);
		expect(walkedByProsefix("Drafts2/essay.md", "Drafts")).toBe(false);
		expect(walkedByProsefix("Other/essay.md", "Drafts")).toBe(false);
	});

	it("skips what prosefix skips: dot folders and files, .git and node_modules", () => {
		expect(walkedByProsefix(".obsidian/notes.md", "/")).toBe(false);
		expect(walkedByProsefix("Drafts/.trash/old.md", "Drafts")).toBe(false);
		expect(walkedByProsefix("Drafts/.hidden.md", "Drafts")).toBe(false);
		expect(walkedByProsefix("Code/node_modules/pkg/README.md", "/")).toBe(false);
		expect(walkedByProsefix("Code/node_modules/pkg/README.md", "Code")).toBe(false);
	});

	it("judges the parts inside the folder only, as prosefix does", () => {
		expect(walkedByProsefix("node_modules/pkg/README.md", "node_modules/pkg")).toBe(true);
	});
});
