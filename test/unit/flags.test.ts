import { describe, expect, it } from "vitest";
import type { ReviewItem } from "../../src/prosefix/contract";
import { findFlag, lineWords, moveFlag, placeFlag } from "../../src/runs/flags";

const item = (line: number, extra: Partial<ReviewItem> = {}): ReviewItem =>
	({ pass: "proofix", line, kind: "alert", check: "X", message: "m", ...extra });

describe("lineWords", () => {
	const text = "# Title\n\n- [ ] Buy milk.  \n> Quoted words\n1. First\n";

	it("takes a line's words without its markers or trailing spaces", () => {
		const words = (line: number) => {
			const span = lineWords(text, line);
			return span && text.slice(span.start, span.end);
		};
		expect(words(1)).toBe("Title");
		expect(words(3)).toBe("Buy milk.");
		expect(words(4)).toBe("Quoted words");
		expect(words(5)).toBe("First");
	});

	it("has nothing for a blank line or one past the end", () => {
		expect(lineWords(text, 2)).toBeNull();
		expect(lineWords(text, 9)).toBeNull();
	});
});

describe("placeFlag", () => {
	it("marks the line prosefix names, in the editor's line endings", () => {
		const flag = placeFlag("One.\r\nTwo words.\r\n", item(2));
		expect(flag.quote).toBe("Two words.");
		expect(flag.place).toEqual({ start: 5, end: 15 });
	});

	it("uses the flag's span when prosefix reports one", () => {
		const flag = placeFlag("One.\r\nTwo words.\r\n", item(2, { start: 10, end: 15 }));
		expect(flag.quote).toBe("words");
	});

	it("has no place for a line it can't find", () => {
		expect(placeFlag("One.\n", item(7)).place).toBeUndefined();
	});
});

describe("findFlag", () => {
	it("finds the words nearest where they were", () => {
		const flag = placeFlag("Same.\nSame.\nSame.\n", item(2));
		expect(findFlag("New line.\nSame.\nSame.\nSame.\n", flag)).toEqual({ start: 16, end: 21 });
	});

	it("finds nothing once the words were edited", () => {
		expect(findFlag("Two wordz.\n", placeFlag("Two words.\n", item(1)))).toBeNull();
	});
});

describe("moveFlag", () => {
	const before = "Intro here.\nEveryone will receive it.\n";

	it("takes a change inside its words", () => {
		const flag = placeFlag(before, item(2));
		const after = before.replace("receive", "recieve");
		const at = { start: before.indexOf("receive"), end: before.indexOf("receive") + 7 };
		moveFlag(flag, before, after, at, 7);
		expect(flag.quote).toBe("Everyone will recieve it.");
		expect(findFlag(after, flag)).not.toBeNull();
	});

	it("moves past a change before it", () => {
		const flag = placeFlag(before, item(2));
		const after = before.replace("Intro", "The intro");
		moveFlag(flag, before, after, { start: 0, end: 5 }, 9);
		expect(flag.place).toEqual({ start: 16, end: 41 });
		expect(after.slice(16, 41)).toBe("Everyone will receive it.");
	});
});
