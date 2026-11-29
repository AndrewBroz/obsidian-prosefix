import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import type { AppliedChange } from "../../src/runs/model";
import { mapMarks, type ChangeMark } from "../../src/ui/marks";

const DOC = "I’ve been up – I think it’s late and I’m very awake.";

function mark(text: string, after = text): ChangeMark {
	const from = DOC.indexOf(text);
	return { kind: "change", from, to: from + after.length, runId: "r", path: "n.md", change: {} as AppliedChange, undone: false };
}

/** The marks after replacing `from`–`to` with `insert`, as the text each covers then. */
function after(marks: ChangeMark[], from: number, to: number, insert: string): string[] {
	const tr = EditorState.create({ doc: DOC }).update({ changes: { from, to, insert } });
	return mapMarks(marks, tr).map((m) => `${tr.newDoc.sliceString(m.from, m.to)}@${m.from}`);
}

describe("mapMarks", () => {
	const awake = mark("awake");
	const dash = mark("–");

	it("moves marks after an edit and keeps marks before it", () => {
		const at = DOC.indexOf("been");
		expect(after([dash, awake], at, at, "not ")).toEqual([`–@${dash.from + 4}`, `awake@${awake.from + 4}`]);
	});

	it("drops a mark whose text was edited", () => {
		const at = DOC.indexOf("awake") + 2;
		expect(after([dash, awake], at, at + 1, "o")).toEqual([`–@${dash.from}`]);
	});

	it("keeps a mark when typing right after it", () => {
		const at = awake.to;
		expect(after([awake], at, at, "!")).toEqual([`awake@${awake.from}`]);
	});

	it("drops a deletion's mark when typing where the text was", () => {
		const at = DOC.indexOf(" and");
		const deletion = { ...awake, from: at, to: at };
		expect(after([deletion], at, at, ",")).toEqual([]);
		expect(after([deletion], 0, 1, "We")).toEqual([`@${at + 1}`]);
	});
});

describe("mapMarks across spacing", () => {
	const TABLE = "| a | it works—mostly |\n| --- | --- |\n| b | recieve |\n";
	const state = EditorState.create({ doc: TABLE });
	const at = (text: string): ChangeMark =>
		({ kind: "change", from: TABLE.indexOf(text), to: TABLE.indexOf(text) + text.length, runId: "r", path: "n.md", change: {} as AppliedChange, undone: false });

	it("keeps marks when a table's columns are padded in one rewrite", () => {
		const padded = "| a   | it works—mostly |\n| --- | --------------- |\n| b   | recieve         |\n";
		const tr = state.update({ changes: { from: 0, to: TABLE.length, insert: padded } });
		expect(mapMarks([at("—"), at("recieve")], tr).map((m) => tr.newDoc.sliceString(m.from, m.to))).toEqual(["—", "recieve"]);
	});

	it("drops a mark when a space is typed inside its words", () => {
		const where = TABLE.indexOf("recieve") + 3;
		const tr = state.update({ changes: { from: where, to: where, insert: " " } });
		expect(mapMarks([at("recieve")], tr)).toEqual([]);
	});
});
