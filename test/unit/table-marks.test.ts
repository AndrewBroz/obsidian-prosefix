import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { tableCells } from "../../src/ui/table-marks";

const words = (doc: Text, rows: ReturnType<typeof tableCells>): string[][] =>
	rows.map((row) => row.map((c) => doc.sliceString(c.from, c.to)));

describe("tableCells", () => {
	it("gives the header and body rows' cells, trimmed, without the delimiter row", () => {
		const doc = Text.of(["Intro.", "", "| Term | Meaning |", "| --- | :---: |", "| colour | a \\| b |", "|  | empty first |", "", "After."]);
		expect(words(doc, tableCells(doc, doc.line(3).from)))
			.toEqual([["Term", "Meaning"], ["colour", "a \\| b"], ["", "empty first"]]);
	});

	it("reads rows without outer pipes", () => {
		const doc = Text.of(["a | b", "--- | ---", "c | d"]);
		expect(words(doc, tableCells(doc, 0))).toEqual([["a", "b"], ["c", "d"]]);
	});
});
