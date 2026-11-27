import { describe, expect, it } from "vitest";
import type { Run } from "../../src/runs/model";
import { count, noteLabel, scopeLabel } from "../../src/ui/labels";

function run(scope: string, isFolder: boolean, total = 1): Run {
	return { scope, isFolder, total } as Run;
}

describe("scopeLabel", () => {
	it("names a folder with its note count", () => {
		expect(scopeLabel(run("Drafts", true, 1350), "vault")).toBe("Drafts/, 1,350 notes");
		expect(scopeLabel(run("Drafts", true, 1), "vault")).toBe("Drafts/, 1 note");
	});

	it("names the root folder after the vault, and a note by its file name", () => {
		expect(scopeLabel(run("/", true, 3), "My vault")).toBe("My vault/, 3 notes");
		expect(scopeLabel(run("Drafts/essay.md", false), "vault")).toBe("essay.md");
	});
});

describe("noteLabel", () => {
	it("gives the path within the run's folder", () => {
		expect(noteLabel(run("Drafts", true), "Drafts/sub/essay.md")).toBe("sub/essay.md");
		expect(noteLabel(run("/", true), "Drafts/essay.md")).toBe("Drafts/essay.md");
		expect(noteLabel(run("Drafts/essay.md", false), "Drafts/essay.md")).toBe("essay.md");
	});
});

describe("count", () => {
	it("words one and many", () => {
		expect(count(1, "note", "notes")).toBe("1 note");
		expect(count(1350, "change", "changes")).toBe("1,350 changes");
	});
});
