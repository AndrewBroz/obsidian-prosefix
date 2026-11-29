import { describe, expect, it } from "vitest";
import type { Run } from "../../src/runs/model";
import { alikeSaid, appliedSummary, count, doneLine, noteLabel, scopeLabel, UNDONE } from "../../src/ui/labels";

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

describe("doneLine", () => {
	it("says when open flags still need a look", () => {
		expect(doneLine(20, 0)).toBe("No questions. All changes applied.");
		expect(doneLine(20, 3)).toBe("No questions. All changes applied. 3 flags still to look at.");
		expect(doneLine(0, 1)).toBe("No questions. 1 flag still to look at.");
	});
});

describe("appliedSummary", () => {
	const note = (changes: number, questions: number, status = "unchanged", reason = ""): Run["notes"][number] =>
		({
			status, reason,
			changes: Array.from({ length: changes }, () => ({})), questions: Array.from({ length: questions }, () => ({})),
		}) as Run["notes"][number];
	const done = (...notes: Run["notes"]): Run => ({ state: "done", notes } as Run);

	it("counts applied changes", () => {
		expect(appliedSummary(done(note(2, 1), note(1, 0)))).toBe("3 changes applied");
	});

	it("says no changes applied yet while questions are open", () => {
		expect(appliedSummary(done(note(0, 2)))).toBe("No changes applied yet");
	});

	it("says no changes needed only without open questions", () => {
		expect(appliedSummary(done(note(0, 0)))).toBe("No changes needed");
		expect(appliedSummary({ state: "cancelled", notes: [note(0, 0)] } as unknown as Run)).toBe("");
	});

	it("claims nothing when a note failed or none was checked", () => {
		expect(appliedSummary(done(note(0, 0, "error")))).toBe("");
		expect(appliedSummary(done(note(0, 0), note(0, 0, "conflict")))).toBe("");
		expect(appliedSummary(done(note(0, 0, "skipped")))).toBe("");
		expect(appliedSummary(done(note(0, 0), note(0, 0, "skipped")))).toBe("No changes needed");
	});

	it("says a run was undone, not that it needed nothing", () => {
		expect(appliedSummary(done(note(0, 0, "unchanged", "Restored.")))).toBe(UNDONE);
		expect(appliedSummary(done(note(0, 0, "unchanged", "Restored."), note(0, 0)))).toBe(UNDONE);
	});
});

describe("alikeSaid", () => {
	it("counts the changes flipped, and says why one was left", () => {
		expect(alikeSaid(true, ["undone", "undone"])).toBe("Undid 2 changes.");
		expect(alikeSaid(false, ["redone"])).toBe("Redid 1 change.");
		expect(alikeSaid(true, ["undone", "moved", "undone"])).toMatch(/^Undid 2 of 3 changes\. This part of the note has changed/);
	});
});
