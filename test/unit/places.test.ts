import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { Change } from "../../src/prosefix/contract";
import type { AppliedChange } from "../../src/runs/model";
import {
	appliedOnly, carry, flipOne, outputPlaces, setPlaces, shiftPast, surroundings, throughChanges,
} from "../../src/runs/places";

const LATE = JSON.parse(readFileSync(join(resolve(__dirname, "../fixtures/fake-prosefix/notes"), "late.json"), "utf8")) as {
	original: string; output: string; changes: Change[];
};

function change(start: number, before: string, after: string, extra: Partial<Change> = {}): Change {
	return {
		id: `c${start}`, pass: "stylefix", check: "", start, end: start + before.length, line: 1, before, after,
		reason: "", decided_by: "rule", confidence: 1, depends_on: [], ...extra,
	};
}

/** The fixture's applied changes, placed in its output as the controller places them. */
function placedLate(): AppliedChange[] {
	const changes: AppliedChange[] = appliedOnly(LATE.changes).map((c) => ({ ...c }));
	setPlaces(changes, outputPlaces(changes, LATE.output), LATE.output);
	return changes;
}

/**
 * Undoes the applied changes with these `before → after` labels one at a time, as the controller does, or with
 * `undo` false redoes undone ones.
 */
function flipAll(text: string, changes: AppliedChange[], labels: string[], undo = true): string {
	let written = text;
	for (const label of labels) {
		const at = changes.findIndex((c) => `${c.before}→${c.after}` === label && (c.undone ?? false) !== undo);
		const flipped = flipOne(written, written, changes, at);
		const change = changes[at];
		if (!flipped || !change) throw new Error(`can't flip ${label}`);
		change.undone = !change.undone;
		setPlaces(changes, flipped.places, flipped.text);
		written = flipped.text;
	}
	return written;
}

describe("appliedOnly", () => {
	it("leaves out the changes a merged change supersedes", () => {
		expect(appliedOnly(LATE.changes).map((c) => c.id)).toEqual(["s1", "s2", "p1", "s3", "p2", "p3", "p4"]);
	});
});

describe("outputPlaces", () => {
	it("places each change by what the changes before it added", () => {
		const changes = appliedOnly(LATE.changes);
		const places = outputPlaces(changes, LATE.output);
		changes.forEach((c, i) => {
			const place = places[i];
			expect(place && LATE.output.slice(place.start, place.end)).toBe(c.after);
		});
	});

	it("places a deletion as an empty span", () => {
		const changes = appliedOnly(LATE.changes);
		const comma = changes.findIndex((c) => c.before === ",");
		const at = LATE.output.indexOf("late and") + "late".length;
		expect(outputPlaces(changes, LATE.output)[comma]).toEqual({ start: at, end: at });
	});

	it("has no place for a change whose text isn't there", () => {
		expect(outputPlaces([change(0, "a", "b")], "c")).toEqual([null]);
	});
});

describe("carry", () => {
	const written = "One two three.\nFour five.\n";

	it("keeps a span before an edit and moves one after it", () => {
		const edited = "One two three.\nFour and a half five.\n";
		expect(carry(written, edited, { start: 4, end: 7 })).toEqual({ start: 4, end: 7 });
		const five = written.indexOf("five");
		expect(carry(written, edited, { start: five, end: five + 4 })).toEqual({ start: five + 11, end: five + 15 });
	});

	it("loses a span the edit touches", () => {
		expect(carry(written, "One too three.\nFour five.\n", { start: 4, end: 7 })).toBeNull();
		// A deletion's place, right where text was typed.
		expect(carry("ab", "aXb", { start: 1, end: 1 })).toBeNull();
	});

	it("moves across line endings an editor changed", () => {
		const crlf = "One\r\ntwo\r\nthree\r\n";
		const lf = "One\ntwo\nthree\n";
		expect(carry(crlf, lf, { start: 10, end: 15 })).toEqual({ start: 8, end: 13 });
		expect(carry(lf, crlf, { start: 8, end: 13 })).toEqual({ start: 10, end: 15 });
	});
});

describe("throughChanges", () => {
	it("moves a span past a re-run's changes before it, and loses one a change overlaps", () => {
		const changes = [change(0, "a", "aaa"), change(10, "xyz", "q")];
		expect(throughChanges({ start: 4, end: 6 }, changes)).toEqual({ start: 6, end: 8 });
		expect(throughChanges({ start: 12, end: 14 }, changes)).toBeNull();
		expect(throughChanges({ start: 13, end: 14 }, changes)).toEqual({ start: 13, end: 14 });
	});
});

describe("shiftPast", () => {
	it("moves spans after the replaced text and keeps those before it", () => {
		expect(shiftPast({ start: 0, end: 2 }, { start: 2, end: 3 }, 5)).toEqual({ start: 0, end: 2 });
		expect(shiftPast({ start: 3, end: 4 }, { start: 2, end: 3 }, 5)).toEqual({ start: 7, end: 8 });
		expect(shiftPast({ start: 1, end: 3 }, { start: 2, end: 4 }, 0)).toBeNull();
	});
});

describe("surroundings", () => {
	it("is the word a punctuation mark sits in", () => {
		const text = "I’ve been up – I think";
		expect(surroundings(text, { start: 1, end: 2 })).toEqual({ lead: "I", trail: "ve" });
	});

	it("reaches past spaces to the next word when the mark touches none", () => {
		const text = "been up – I think";
		const at = text.indexOf("–");
		expect(surroundings(text, { start: at, end: at + 1 })).toEqual({ lead: "up ", trail: " I" });
	});

	it("shows a deletion between its words", () => {
		const text = "late and I";
		expect(surroundings(text, { start: 4, end: 4 })).toEqual({ lead: "late", trail: " and" });
	});

	it("stops at a line break", () => {
		expect(surroundings("one\n’two", { start: 4, end: 5 })).toEqual({ lead: "", trail: "two" });
	});
});

describe("flipOne", () => {
	it("undoes one change on a line of several and leaves the others", () => {
		const changes = placedLate();
		const awake = changes.findIndex((c) => c.after === "awake");
		const undone = flipOne(LATE.output, LATE.output, changes, awake);
		expect(undone?.text).toBe("# Working late\n\nI’ve been up – I think it’s late and I’m very awke.\nPlease practise the speech.\n");
	});

	it("undoes them one after another in any order, back to the original", () => {
		const changes = placedLate();
		const order = ["'→’", ",→", "awke→awake", "i→I", "i'm→I’m", "'→’", "—→–"];
		expect(flipAll(LATE.output, changes, order)).toBe(LATE.original);
		expect(changes.every((c) => c.undone)).toBe(true);
		// Redone in another order, back to prosefix's output.
		expect(flipAll(LATE.original, changes, [...order].reverse(), false)).toBe(LATE.output);
	});

	it("undoes a change beside one undone before it", () => {
		const changes = placedLate();
		const text = flipAll(LATE.output, changes, ["—→–", "i→I"]);
		expect(text).toBe("# Working late\n\nI’ve been up — i think it’s late and I’m very awake.\nPlease practise the speech.\n");
	});

	it("finds a change after edits elsewhere in the note", () => {
		const changes = placedLate();
		const current = `${LATE.output.replace("# Working late", "# Working very late")}A new line.\n`;
		const comma = changes.findIndex((c) => c.before === ",");
		expect(flipOne(LATE.output, current, changes, comma)?.text).toBe(
			"# Working very late\n\nI’ve been up – I think it’s late, and I’m very awake.\nPlease practise the speech.\nA new line.\n",
		);
	});

	it("finds a change below lines added and removed above it", () => {
		const changes = placedLate();
		const current = LATE.output.replace("# Working late\n", "A first line.\nAnother.\n");
		const awake = changes.findIndex((c) => c.after === "awake");
		expect(flipOne(LATE.output, current, changes, awake)?.text).toBe(current.replace("awake", "awke"));
	});

	it("won't revert a change the user edited, even when other text there matches", () => {
		const changes = placedLate();
		// The user rewrote "I’m very awake": the place of the change now holds "awake" from other words.
		const current = LATE.output.replace("I’m very awake", "awake, I’m very");
		const awake = changes.findIndex((c) => c.after === "awake");
		expect(flipOne(LATE.output, current, changes, awake)).toBeNull();
		// A change elsewhere on the line, outside the edit, is still undone.
		const dash = changes.findIndex((c) => c.after === "–");
		expect(flipOne(LATE.output, current, changes, dash)?.text).toBe(current.replace("–", "—"));
	});

	it("loses the places of other changes the edit touches", () => {
		const changes = placedLate();
		const current = LATE.output.replace("I think", "we think");
		const dash = changes.findIndex((c) => c.after === "–");
		const undone = flipOne(LATE.output, current, changes, dash);
		const lost = changes.flatMap((c, i) => (undone?.places[i] === null ? [c.after] : []));
		expect(lost).toEqual(["I"]);
	});

	it("has nothing to undo for a change with no place", () => {
		const changes = placedLate();
		const first = changes[0];
		if (first) first.place = null;
		expect(flipOne(LATE.output, LATE.output, changes, 0)).toBeNull();
	});

	it("undoes a change in a CRLF note that an editor holds with \\n", () => {
		const written = "One\r\nA ‘quote’ here.\r\n";
		const changes: AppliedChange[] = [{ ...change(7, "'", "‘"), place: { start: 7, end: 8 } }];
		const undone = flipOne(written, "One\nA ‘quote’ here.\n", changes, 0);
		expect(undone?.text).toBe("One\nA 'quote’ here.\n");
	});
});

describe("setPlaces", () => {
	it("gives punctuation, spacing and one-letter changes the words around them, and word changes none", () => {
		const rows = placedLate().map((c) => `${c.lead ?? ""}[${c.before}→${c.after}]${c.trail ?? ""}`);
		expect(rows).toEqual([
			"I['→’]ve", "up [—→–] I", "[i→I] think", "it['→’]s", "late[,→] and", "[i'm→I’m]", "[awke→awake]",
		]);
	});
});

describe("carry across table padding", () => {
	const table = "Intro.\n\n| Term | Meaning |\n| --- | --- |\n| colour | a receive here |\n| two | it works—mostly |\n";
	const padded = "Intro.\n\n| Term   | Meaning         |\n| ------ | --------------- |\n| colour | a receive here  |\n| two    | it works—mostly |\n";

	it("carries a span in a table whose columns Obsidian lined up", () => {
		const at = table.indexOf("receive");
		const span = carry(table, padded, { start: at, end: at + "receive".length });
		expect(span && padded.slice(span.start, span.end)).toBe("receive");
	});

	it("still drops a span whose words changed", () => {
		const at = table.indexOf("receive");
		expect(carry(table, padded.replace("receive", "recieve"), { start: at, end: at + 7 })).toBeNull();
	});
});
