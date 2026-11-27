import { describe, expect, it } from "vitest";
import type { ReviewItem } from "../../src/prosefix/contract";
import { suggestionText } from "../../src/ui/card";

function question(over: Partial<ReviewItem>): ReviewItem {
	return { pass: "stylefix", line: 2, kind: "undecided", check: "ambiguous", message: "licence or license?", ...over };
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
