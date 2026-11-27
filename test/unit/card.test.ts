import { describe, expect, it } from "vitest";
import type { ReviewItem } from "../../src/prosefix/contract";
import type { Run } from "../../src/runs/model";
import { noteLabel, scopeLabel, suggestionText } from "../../src/ui/card";

function question(over: Partial<ReviewItem>): ReviewItem {
	return { pass: "stylefix", line: 2, kind: "undecided", check: "ambiguous", message: "licence or license?", ...over };
}

function run(scope: string, isFolder: boolean, total = 1): Run {
	return { scope, isFolder, total } as Run;
}

describe("suggestionText", () => {
	it("gives the suggestion with its reason and confidence", () => {
		expect(suggestionText(question({ suggestion: "licence", reason: "noun sense", confidence: 0.62 })))
			.toBe("Suggested: licence (noun sense, 62% sure)");
	});

	it("leaves out what is missing", () => {
		expect(suggestionText(question({ suggestion: "licence", reason: "", confidence: null }))).toBe("Suggested: licence");
		expect(suggestionText(question({ suggestion: "licence", confidence: 0.5 }))).toBe("Suggested: licence (50% sure)");
	});

	it("words KEEP plainly, with its reason", () => {
		expect(suggestionText(question({ suggestion: "KEEP", reason: "noun sense", confidence: null })))
			.toBe("Suggested: keep it as it is (noun sense)");
		expect(suggestionText(question({ suggestion: "KEEP", reason: "", confidence: null })))
			.toBe("Suggested: keep it as it is");
	});

	it("is null without a suggestion", () => {
		expect(suggestionText(question({ suggestion: null }))).toBeNull();
	});
});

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
