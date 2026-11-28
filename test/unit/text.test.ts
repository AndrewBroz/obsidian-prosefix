import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	answeredPlace, editorHolds, editorLineEnds, editorOffset, fileOffset, minimalEdit, questionContext, sha256,
} from "../../src/text";

describe("sha256", () => {
	it("hashes UTF-8 text", () => {
		const expected = createHash("sha256").update(Buffer.from("é")).digest("hex");
		expect(sha256("é")).toBe(expected);
		expect(sha256("é")).not.toBe(createHash("sha256").update(Buffer.from("é", "latin1")).digest("hex"));
	});
});

describe("minimalEdit", () => {
	function apply(before: string, e: { from: number; to: number; text: string }): string {
		return before.slice(0, e.from) + e.text + before.slice(e.to);
	}

	it("returns null for equal text", () => {
		expect(minimalEdit("same", "same")).toBeNull();
	});

	it("trims the common prefix and suffix", () => {
		expect(minimalEdit("a colour here", "a color here")).toEqual({ from: 6, to: 7, text: "" });
	});

	it("handles an insertion at the end and a deletion at the start", () => {
		expect(minimalEdit("abc", "abcd")).toEqual({ from: 3, to: 3, text: "d" });
		expect(minimalEdit("xabc", "abc")).toEqual({ from: 0, to: 1, text: "" });
	});

	it("handles repeated characters without overlapping prefix and suffix", () => {
		const e = minimalEdit("aa", "aaa");
		expect(e && apply("aa", e)).toBe("aaa");
	});

	it("keeps a surrogate pair whole when a change is inside an emoji", () => {
		const before = "x 😀 y";
		const after = "x 😁 y";
		const e = minimalEdit(before, after);
		expect(e).toEqual({ from: 2, to: 4, text: "😁" });
		expect(e && apply(before, e)).toBe(after);
	});

	it("keeps a pair whole when the suffix would start inside it", () => {
		// U+1F600 and U+1F200 share their low surrogate (DE00) and differ in the high one, so the common suffix
		// would start inside the pair.
		const before = "a\u{1F600}";
		const after = "a\u{1F200}";
		expect(before.charCodeAt(2)).toBe(after.charCodeAt(2));
		const e = minimalEdit(before, after);
		expect(e).toEqual({ from: 1, to: 3, text: "\u{1F200}" });
		expect(e && apply(before, e)).toBe(after);
	});
});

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

describe("answeredPlace", () => {
	const change = (start: number, end: number, after: string) => ({ start, end, after });

	it("moves the place by the growth of changes before it", () => {
		expect(answeredPlace(10, 17, [change(0, 3, "abcdef")])).toEqual({ start: 13, end: 20 });
	});

	it("takes in a change that overlaps the place, or is inserted at it", () => {
		expect(answeredPlace(10, 17, [change(10, 17, "licence!")])).toEqual({ start: 10, end: 18 });
		expect(answeredPlace(10, 17, [change(8, 12, "xy")])).toEqual({ start: 8, end: 15 });
		expect(answeredPlace(10, 17, [change(10, 10, "a ")])).toEqual({ start: 10, end: 19 });
	});

	it("leaves out changes after the place", () => {
		expect(answeredPlace(10, 17, [change(20, 21, "zzz")])).toEqual({ start: 10, end: 17 });
	});
});

describe("fileOffset", () => {
	it("is the inverse of editorOffset for a CRLF file", () => {
		const file = "One teh.\r\nTwo teh.\nThree teh.";
		const editor = editorLineEnds(file);
		for (let pos = 0; pos <= editor.length; pos++) expect(editorOffset(file, fileOffset(file, pos))).toBe(pos);
		const at = editor.lastIndexOf("teh");
		expect(file.slice(fileOffset(file, at), fileOffset(file, at + 3))).toBe("teh");
	});
});

describe("editorOffset", () => {
	it("moves offsets past each CRLF back by one", () => {
		const text = "One teh.\r\nTwo teh.\r\nThree teh.";
		const start = text.lastIndexOf("teh");
		const editor = editorLineEnds(text);
		expect(editor.slice(editorOffset(text, start), editorOffset(text, start + 3))).toBe("teh");
		expect(editorOffset(text, text.indexOf("teh"))).toBe(4);
		expect(editorOffset(text, text.indexOf("Two"))).toBe(text.indexOf("Two") - 1);
	});

	it("leaves LF text alone", () => {
		expect(editorOffset("a\nb\nc", 4)).toBe(4);
	});
});

describe("questionContext", () => {
	const text = "Intro 😀 here. The licence was old. Next one.";

	it("extracts context with UTF-16 offsets", () => {
		const start = text.indexOf("licence");
		const ctx = questionContext(text, start, start + "licence".length);
		expect(ctx.span).toBe("licence");
		expect(ctx.before).toBe("The ");
		expect(ctx.after).toBe(" was old.");
	});

	it("stops at newlines", () => {
		const t = "First line\nthe word here\nlast";
		const start = t.indexOf("word");
		expect(questionContext(t, start, start + 4)).toEqual({ before: "the ", span: "word", after: " here" });
	});

	it("trims long context with ellipses to max characters", () => {
		const t = `${"a".repeat(300)} word ${"b".repeat(300)}`;
		const start = t.indexOf("word");
		const ctx = questionContext(t, start, start + 4, 60);
		expect(ctx.before.startsWith("…")).toBe(true);
		expect(ctx.after.endsWith("…")).toBe(true);
		expect(ctx.before.length + ctx.span.length + ctx.after.length).toBeLessThanOrEqual(60);
	});
});
