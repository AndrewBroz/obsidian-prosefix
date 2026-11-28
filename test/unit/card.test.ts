import { describe, expect, it } from "vitest";
import type { ReviewItem } from "../../src/prosefix/contract";
import { cardText, isLogMessage, optionLabel, suggestionText } from "../../src/ui/card";

function question(over: Partial<ReviewItem>): ReviewItem {
	return { pass: "stylefix", line: 2, kind: "undecided", check: "ambiguous", message: "licence or license?", ...over };
}

describe("suggestionText", () => {
	it("gives the suggestion with its reason and confidence", () => {
		expect(suggestionText(question({ suggestion: "licence", reason: "noun sense", confidence: 0.62 }), ""))
			.toBe("Suggested: licence (noun sense, 62% sure)");
	});

	it("leaves out what is missing", () => {
		expect(suggestionText(question({ suggestion: "licence", reason: "", confidence: null }), "")).toBe("Suggested: licence");
		expect(suggestionText(question({ suggestion: "licence", confidence: 0.5 }), "")).toBe("Suggested: licence (50% sure)");
	});

	it("never shows why no model answered as the suggestion's reason", () => {
		for (const reason of ["no model configured", "model error"]) {
			expect(suggestionText(question({ suggestion: "licence", reason, confidence: null }), "")).toBe("Suggested: licence");
			expect(suggestionText(question({ suggestion: null, reason, confidence: null }), "")).toBeNull();
		}
	});

	it("words KEEP plainly, with its reason", () => {
		expect(suggestionText(question({ suggestion: "KEEP", reason: "noun sense", confidence: null }), ""))
			.toBe("Suggested: keep it as it is (noun sense)");
		expect(suggestionText(question({ suggestion: "KEEP", reason: "", confidence: null }), ""))
			.toBe("Suggested: keep it as it is");
	});

	it("shows a short suggestion in place, like its chip", () => {
		const text = "She called it \u201cthe best weekend\u201d, and meant it.";
		const start = text.indexOf("\u201d,");
		const item = question({ start, end: start + 2, suggestion: "\u201d,", reason: "not part of the quote", confidence: 0.74 });
		expect(suggestionText(item, text)).toBe("Suggested: \u2026weekend\u201d, and\u2026 (not part of the quote, 74% sure)");
		expect(suggestionText({ ...item, suggestion: "KEEP" }, text)).toBe("Suggested: keep it as it is (not part of the quote, 74% sure)");
		const word = text.indexOf("best");
		expect(suggestionText(question({ start: word, end: word + 4, suggestion: "finest" }), text)).toBe("Suggested: finest");
	});

	it("drops the full stop a model puts at the end of its reason", () => {
		expect(suggestionText(question({ suggestion: "programme", reason: "Theatre programme.", confidence: 0.5 }), ""))
			.toBe("Suggested: programme (Theatre programme, 50% sure)");
	});

	it("is null without a suggestion", () => {
		expect(suggestionText(question({ suggestion: null }), "")).toBeNull();
	});
});

describe("cardText", () => {
	const RULE = "In British English, ‘licence’ is the noun (a driving licence) and ‘license’ is the verb (licensed to sell).";

	it("shows the question and its rule", () => {
		expect(cardText(question({ explain: RULE }), "")).toEqual({ question: "licence or license?", explain: RULE });
		expect(cardText(question({ explain: `  ${RULE}\n` }), "").explain).toBe(RULE);
	});

	it("falls back to the message, with the generic question above it", () => {
		const fallback = { question: "Which is right here?", explain: "licence or license?" };
		expect(cardText(question({}), "")).toEqual(fallback);
		expect(cardText(question({ explain: "  " }), "")).toEqual(fallback);
	});

	it("doesn't show the same text twice", () => {
		expect(cardText(question({ explain: "licence or license?" }), "")).toEqual({
			question: "Which is right here?", explain: "licence or license?",
		});
	});

	it("has no rule block when there is nothing to say", () => {
		expect(cardText(question({ message: " ", explain: "" }), "")).toEqual({ question: "Which is right here?", explain: null });
		expect(cardText(question({ message: "", explain: RULE }), "")).toEqual({ question: "Which is right here?", explain: RULE });
	});
	// Messages as prosefix 0.3.0 writes them: notes for a log, never a card's question.
	const text = "The team received the license on monday, and we packed tents, stoves and maps.";
	const at = (word: string) => ({ start: text.indexOf(word), end: text.indexOf(word) + word.length });

	it("never shows a log message as the question", () => {
		const down = "'license': model error: custom returned HTTP 500: {\"error\":{\"message\":\"litellm\"}}";
		const rule = "license must be spelled with a 'c' when used as a noun in British English. Use 'licence'.";
		expect(cardText(question({ ...at("license"), message: down, options: ["licence"], explain: rule }), text))
			.toEqual({ question: "Change \u201clicense\u201d to \u201clicence\u201d?", explain: rule });
		expect(cardText(question({ ...at("license"), message: "'license': no model configured", options: ["licence"] }), text))
			.toEqual({ question: "Change \u201clicense\u201d to \u201clicence\u201d?", explain: null });
	});

	it("builds the question from the words", () => {
		const two = question({ ...at("license"), message: "'license': no model configured", options: ["license", "licence"] });
		expect(cardText(two, text).question).toBe("\u201clicense\u201d or \u201clicence\u201d?");
		const many = question({ ...at("monday"), message: "'monday': no model configured", options: ["Monday", "Mondays", "money", "today"] });
		expect(cardText(many, text).question).toBe("Which word fits here?");
		const phrase = question({ ...at("tents, stoves and maps"), message: "x: no model configured", options: ["tents, stoves, and maps"] });
		expect(cardText(phrase, text).question).toBe("Which is right here?");
	});

	it("builds prosefix 0.3.1's word question itself, so both versions' cards read alike", () => {
		const two = question({ ...at("license"), message: "Keep 'license', or change it to 'licence'?", options: ["licence", "license"] });
		expect(cardText(two, text)).toEqual({ question: "\u201clicence\u201d or \u201clicense\u201d?", explain: null });
		const comma = question({
			...at("tents, stoves and maps"), message: "Keep 'tents, stoves and maps', or change it to 'tents, stoves, and maps'?",
			options: ["tents, stoves, and maps"], explain: RULE,
		});
		expect(cardText(comma, text)).toEqual({ question: "Which is right here?", explain: RULE });
	});

	it("tells log messages from questions", () => {
		expect(isLogMessage("'monday': no model configured")).toBe(true);
		expect(isLogMessage("'license': model error: custom returned HTTP 500")).toBe(true);
		expect(isLogMessage("licence or license?")).toBe(false);
	});
});

describe("optionLabel", () => {
	const text = "We packed tents.\nShe called it \u201cthe best weekend\u201d, and meant it.\nThe the guide met us.\n";
	const quote = text.indexOf("\u201d,");
	const doubled = text.indexOf("The the");

	it("shows a punctuation option in place, with a word on each side", () => {
		expect(optionLabel(text, quote, quote + 2, "\u201d,")).toBe("\u2026weekend\u201d, and\u2026");
		expect(optionLabel(text, quote, quote + 2, ",\u201d")).toBe("\u2026weekend,\u201d and\u2026");
	});

	it("shows a short word option in place, without crossing the line", () => {
		expect(optionLabel(text, doubled, doubled + 7, "The")).toBe("The guide\u2026");
	});

	it("leaves word options as they are", () => {
		const start = text.indexOf("tents");
		expect(optionLabel(text, start, start + 5, "tent\u2019s")).toBe("tent\u2019s");
		expect(optionLabel(text, start, start + 5, "licence")).toBe("licence");
	});

	it("leaves the option bare without a span", () => {
		expect(optionLabel(text, undefined, undefined, "\u201d,")).toBe("\u201d,");
	});

	it("doesn't cut an emoji next to the span", () => {
		const emoji = "A \ud83c\udf89, b.";
		const comma = emoji.indexOf(",");
		expect(optionLabel(emoji, comma, comma + 1, ";")).toBe("\u2026\ud83c\udf89; b.");
	});
});
