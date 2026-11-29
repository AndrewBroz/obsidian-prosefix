import type { DataAdapter } from "obsidian";
import { describe, expect, it } from "vitest";
import type { Run } from "../../src/runs/model";
import { appliedCount, lazyTarget, openQuestions } from "../../src/runs/model";
import { newRunId, RunStore } from "../../src/runs/store";
import { sha256 } from "../../src/text";
import { MemoryAdapter } from "./memory-adapter";

const DIR = ".obsidian/plugins/prosefix/runs";

function setup(): { adapter: MemoryAdapter; store: RunStore } {
	const adapter = new MemoryAdapter();
	adapter.dirs.add(".obsidian/plugins/prosefix");
	return { adapter, store: new RunStore(adapter as unknown as DataAdapter, DIR) };
}

function makeRun(id: string, state: Run["state"] = "done"): Run {
	return {
		id,
		scope: "Drafts",
		isFolder: true,
		started: 1,
		options: { english: "detect", style: "", model: "auto", skip: [], keyboardCharacters: false, conventions: {}, jobs: null, timeout: null },
		state,
		total: 1,
		done: 1,
		notes: [
			{
				path: "Drafts/a.md",
				status: "changed",
				reason: "",
				changes: [],
				questions: [],
				notes: [],
				dismissed: [],
				text: "x",
				written: null,
				editedSinceWrite: false,
				hasSnapshot: true,
				busy: true,
				pendingKeys: ["k"],
			},
		],
		skipped: [],
		hasModel: false,
		error: null,
	};
}

describe("RunStore", () => {
	it("round-trips a snapshot", async () => {
		const { adapter, store } = setup();
		expect(await store.readSnapshot("r1", "Drafts/a.md")).toBeNull();
		await store.saveSnapshot("r1", "Drafts/a.md", "before 😀\n");
		expect(await store.readSnapshot("r1", "Drafts/a.md")).toBe("before 😀\n");
		expect([...adapter.files.keys()]).toEqual([`${DIR}/r1/snapshots/${sha256("Drafts/a.md")}.md`]);
	});

	it("round-trips a run, resetting transient state and cancelling a running run", async () => {
		const { store } = setup();
		await store.saveRun(makeRun("r1", "running"));
		await store.saveRun(makeRun("r2", "done"));
		const runs = await store.loadRuns();
		expect(runs.map((r) => [r.id, r.state])).toEqual([["r2", "done"], ["r1", "cancelled"]]);
		expect(runs[0]?.notes[0]).toMatchObject({ busy: false, pendingKeys: [], text: "x" });
	});

	it("loads nothing when there is no folder, and skips unreadable runs", async () => {
		const { adapter, store } = setup();
		expect(await store.loadRuns()).toEqual([]);
		await store.saveRun(makeRun("r1"));
		adapter.files.set(`${DIR}/r1/run.json`, "{ not json");
		adapter.dirs.add(`${DIR}/r2`);
		expect(await store.loadRuns()).toEqual([]);
	});

	it("prunes to the newest runs", async () => {
		const { adapter, store } = setup();
		const ids: string[] = [];
		for (let i = 0; i < 12; i++) {
			const id = `r${String(i).padStart(2, "0")}`;
			ids.push(id);
			await store.saveRun(makeRun(id));
			await store.saveSnapshot(id, "Drafts/a.md", "t");
		}
		await store.prune(10);
		const runs = await store.loadRuns();
		expect(runs.map((r) => r.id)).toEqual(ids.slice(2).reverse());
		expect([...adapter.files.keys()].some((f) => f.includes("/r00/"))).toBe(false);
	});

	it("prunes by runs that load, and deletes folders that don't", async () => {
		const { adapter, store } = setup();
		const ids: string[] = [];
		for (let i = 0; i < 12; i++) {
			const id = `r${String(i).padStart(2, "0")}`;
			ids.push(id);
			await store.saveRun(makeRun(id));
		}
		// Two of the newest folders have no readable run.json; one belongs to a run in progress.
		await store.saveSnapshot("r12", "Drafts/a.md", "t");
		await store.saveSnapshot("r13", "Drafts/a.md", "t");
		adapter.files.set(`${DIR}/r11/run.json`, "{not json");
		await store.prune(10, ["r13"]);
		const left = [...adapter.dirs].filter((d) => /\/r\d+$/.test(d)).map((d) => d.slice(-3)).sort();
		expect(left).toEqual(["r02", "r03", "r04", "r05", "r06", "r07", "r08", "r09", "r10", "r13"]);
		expect((await store.loadRuns()).map((r) => r.id)).toEqual(ids.slice(2, 11).reverse());
	});

	it("accepts a folder another write made between its check and its mkdir", async () => {
		const { adapter, store } = setup();
		const mkdir = adapter.mkdir.bind(adapter);
		adapter.mkdir = async (p: string): Promise<void> => {
			await mkdir(p);
			throw new Error(`EEXIST ${p}`);
		};
		await store.saveSnapshot("r1", "Drafts/a.md", "t");
		expect(await store.readSnapshot("r1", "Drafts/a.md")).toBe("t");
		adapter.mkdir = (p: string): Promise<void> => Promise.reject(new Error(`EACCES ${p}`));
		await expect(store.saveRun(makeRun("r2"))).rejects.toThrow("EACCES");
	});

	it("makes ids that sort by time", () => {
		const a = newRunId(1_000_000);
		const b = newRunId(2_000_000);
		expect(a < b).toBe(true);
		expect(newRunId(5)).not.toBe(newRunId(5));
	});
});

describe("run helpers", () => {
	it("counts applied changes and lists open questions", () => {
		const run = makeRun("r1");
		const note = run.notes[0];
		if (!note) throw new Error("no note");
		const change = { id: "s1" } as Run["notes"][number]["changes"][number];
		note.changes = [change, change];
		const q = { pass: "stylefix", line: 1, kind: "undecided", check: "c", message: "m", options: ["a", "b"], key: "k" };
		note.questions = [q];
		expect(appliedCount(run)).toBe(2);
		expect(openQuestions(run)).toEqual([{ note, item: q }]);
	});
});

describe("lazyTarget", () => {
	function withQuestion(id: string, suggestion: string | null): Run {
		const run = makeRun(id);
		const q = { pass: "stylefix", line: 1, kind: "undecided", check: "c", message: "m", options: ["a", "b"], key: "k", suggestion };
		if (run.notes[0]) run.notes[0].questions = [q];
		return run;
	}

	it("is the newest run with an open question that has a suggestion", () => {
		const newest = withQuestion("r3", null);
		const middle = withQuestion("r2", "a");
		const oldest = withQuestion("r1", "b");
		expect(lazyTarget([newest, middle, oldest])).toBe(middle);
		expect(lazyTarget([makeRun("r4"), newest])).toBeUndefined();
	});
});
