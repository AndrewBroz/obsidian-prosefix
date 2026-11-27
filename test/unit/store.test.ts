import type { DataAdapter } from "obsidian";
import { describe, expect, it } from "vitest";
import type { Run } from "../../src/runs/model";
import { appliedCount, openQuestions } from "../../src/runs/model";
import { newRunId, RunStore } from "../../src/runs/store";
import { sha256 } from "../../src/text";

/** An in-memory stand-in for the parts of DataAdapter the store uses. Paths are vault-relative. */
class MemoryAdapter {
	files = new Map<string, string>();
	dirs = new Set<string>();
	exists(p: string): Promise<boolean> {
		return Promise.resolve(this.files.has(p) || this.dirs.has(p));
	}
	mkdir(p: string): Promise<void> {
		this.dirs.add(p);
		return Promise.resolve();
	}
	read(p: string): Promise<string> {
		const v = this.files.get(p);
		return v === undefined ? Promise.reject(new Error(`ENOENT ${p}`)) : Promise.resolve(v);
	}
	write(p: string, data: string): Promise<void> {
		const parent = p.slice(0, p.lastIndexOf("/"));
		if (!this.dirs.has(parent)) return Promise.reject(new Error(`no folder ${parent}`));
		this.files.set(p, data);
		return Promise.resolve();
	}
	list(p: string): Promise<{ files: string[]; folders: string[] }> {
		const prefix = `${p}/`;
		const direct = (x: string): boolean => x.startsWith(prefix) && !x.slice(prefix.length).includes("/");
		return Promise.resolve({ files: [...this.files.keys()].filter(direct), folders: [...this.dirs].filter(direct) });
	}
	rmdir(p: string): Promise<void> {
		const prefix = `${p}/`;
		for (const f of [...this.files.keys()]) if (f.startsWith(prefix)) this.files.delete(f);
		for (const d of [...this.dirs]) if (d === p || d.startsWith(prefix)) this.dirs.delete(d);
		return Promise.resolve();
	}
}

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
		options: { english: "detect", style: "", model: "auto", skip: [], jobs: null, timeout: null },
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
