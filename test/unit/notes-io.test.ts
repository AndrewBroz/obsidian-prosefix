import { describe, expect, it } from "vitest";
import { walkedByProsefix } from "../../src/runs/notes-io";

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
