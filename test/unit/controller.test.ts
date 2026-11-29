import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DataAdapter } from "obsidian";
import { describe, expect, it } from "vitest";
import type { RunOptions } from "../../src/prosefix/args";
import { PLAIN_MESSAGES, Prosefix, ProsefixError } from "../../src/prosefix/cli";
import type { Answer, Decision, ReviewItem } from "../../src/prosefix/contract";
import { ANSWER_NOT_APPLIED, QUESTIONS_CHANGED, RunController } from "../../src/runs/controller";
import type { Run } from "../../src/runs/model";
import { alikeIn, appliedCount, openQuestions, undoneCount } from "../../src/runs/model";
import type { NoteIO } from "../../src/runs/notes-io";
import { RunStore } from "../../src/runs/store";
import { editorHolds, editorLineEnds, sha256 } from "../../src/text";
import { MemoryAdapter } from "./memory-adapter";

const FAKE_DIR = resolve(__dirname, "../fixtures/fake-prosefix");
const FAKE = join(FAKE_DIR, "prosefix");
const opts: RunOptions = { english: "detect", style: "", model: "auto", skip: [], keyboardCharacters: false, conventions: {}, jobs: null, timeout: null };
const NAMES = ["broken", "essay", "notes", "off"];
const ESSAY = "Drafts/essay.md";
const NOTES = "Drafts/notes.md";
const CONFLICT = "Changed during the run. Run again.";

interface Fixture {
	original?: string;
	output?: string;
	changes?: unknown[];
}

function fixture(name: string): Fixture {
	return JSON.parse(readFileSync(join(FAKE_DIR, "notes", `${name}.json`), "utf8")) as Fixture;
}

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "controller-test-"));
}

/** Notes in a Map, mirrored to a temp folder so the fake prosefix can read them. */
class MemoryIO implements NoteIO {
	notes = new Map<string, string>();
	/** Notes open in an editor, with the editor's text. */
	editors = new Map<string, string>();
	constructor(public root: string) {}

	set(path: string, text: string): void {
		this.notes.set(path, text);
		const full = this.fullPath(path);
		mkdirSync(dirname(full), { recursive: true });
		writeFileSync(full, text);
	}

	read(path: string): Promise<string> {
		const text = this.notes.get(path);
		return text === undefined ? Promise.reject(new Error(`no note ${path}`)) : Promise.resolve(text);
	}

	/** Like ObsidianNoteIO: an editor holds "\n" line endings, and the note is saved with them. */
	write(path: string, expectedSha: string, text: string): Promise<"written" | "conflict" | "missing"> {
		const file = this.notes.get(path);
		if (file === undefined) return Promise.resolve("missing");
		const editor = this.editors.get(path);
		if (editor === undefined ? sha256(file) !== expectedSha : !editorHolds(editor, expectedSha, file)) {
			return Promise.resolve("conflict");
		}
		if (editor !== undefined) this.editors.set(path, editorLineEnds(text));
		this.set(path, editor === undefined ? text : editorLineEnds(text));
		return Promise.resolve("written");
	}

	fullPath(path: string): string {
		return join(this.root, path);
	}

	vaultPath(full: string): string | null {
		const rel = relative(this.root, full);
		return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel.split(sep).join("/");
	}

	/** The editor's text is the note's text here, so there is nothing to save. */
	save(): Promise<void> {
		return Promise.resolve();
	}

	openEditorText(path: string): string | null {
		return this.editors.get(path) ?? null;
	}

	listNotes(folder: string): string[] {
		return [...this.notes.keys()].filter((p) => p.startsWith(`${folder}/`));
	}
}

/** A store that keeps a copy of each run it saves. */
class CountingStore extends RunStore {
	saved: Run[] = [];
	override saveRun(run: Run): Promise<void> {
		this.saved.push(JSON.parse(JSON.stringify(run)) as Run);
		return super.saveRun(run);
	}
}

interface Setup {
	io: MemoryIO;
	store: CountingStore;
	ctl: RunController;
	state: string;
}

function setup(
	o: {
		io?: MemoryIO; env?: Record<string, string>; prosefix?: () => Promise<Prosefix>; saveMs?: number; rerunTimeoutMs?: number;
	} = {},
): Setup {
	const io = o.io ?? new MemoryIO(tempDir());
	for (const name of NAMES) io.set(`Drafts/${name}.md`, fixture(name).original ?? "Some text.\n");
	const adapter = new MemoryAdapter();
	adapter.dirs.add(".obsidian/plugins/prosefix");
	const store = new CountingStore(adapter as unknown as DataAdapter, ".obsidian/plugins/prosefix/runs");
	const state = tempDir();
	const pf = new Prosefix(FAKE, { ...process.env, FAKE_PROSEFIX_STATE: state, ...o.env });
	const prosefix = o.prosefix ?? (() => Promise.resolve(pf));
	return { io, store, state, ctl: new RunController({
		io, store, prosefix, batchMs: 20, saveMs: o.saveMs, rerunTimeoutMs: o.rerunTimeoutMs,
	}) };
}

function note(run: Run, path: string): Run["notes"][number] {
	const found = run.notes.find((n) => n.path === path);
	if (!found) throw new Error(`no note ${path}`);
	return found;
}

function question(run: Run, path: string, word: string): ReviewItem {
	const found = note(run, path).questions.find((q) => q.message.includes(word));
	if (!found?.key) throw new Error(`no question about ${word}`);
	return found;
}

/** Every finished call of the fake. A killed call logs nothing. */
function calls(state: string): Array<{ argv: string[]; stdin: string }> {
	if (!existsSync(join(state, "calls.log"))) return [];
	return readFileSync(join(state, "calls.log"), "utf8").trim().split("\n")
		.map((l) => JSON.parse(l) as { argv: string[]; stdin: string });
}

/** Every decision the fake was sent. */
function decisions(state: string): Decision[] {
	return calls(state).filter((c) => c.argv.includes("--decide"))
		.flatMap((c) => (JSON.parse(c.stdin) as { decisions: Decision[] }).decisions);
}

/** The answers the fake was sent. */
function decided(state: string): Answer[] {
	return decisions(state).filter((d): d is Answer => "key" in d);
}

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function script(body: string): string {
	const path = join(tempDir(), "prosefix");
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
	return path;
}

describe("RunController", () => {
	it("applies confident changes and lists questions", async () => {
		const { io, store, ctl } = setup();
		let changes = 0;
		ctl.on("change", () => changes++);
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);

		expect(ctl.runs[0]).toBe(run);
		expect(run).toMatchObject({ state: "done", total: 4, done: 4, error: null, hasModel: true });
		expect(changes).toBeGreaterThan(4);
		expect(io.notes.get(ESSAY)).toBe(fixture("essay").output);
		expect(io.notes.get(NOTES)).toBe(fixture("notes").output);
		expect(note(run, "Drafts/broken.md").status).toBe("error");
		expect(note(run, "Drafts/off.md").status).toBe("skipped");
		expect(appliedCount(run)).toBe((fixture("essay").changes?.length ?? 0) + (fixture("notes").changes?.length ?? 0));
		expect(note(run, ESSAY).questions).toHaveLength(2);
		expect(note(run, ESSAY).notes).toHaveLength(1);
		expect(note(run, ESSAY).written).toBe(sha256(fixture("essay").output ?? ""));
		expect(await store.readSnapshot(run.id, ESSAY)).toBe(fixture("essay").original);
		expect(await store.readSnapshot(run.id, NOTES)).toBe(fixture("notes").original);
		expect((await store.loadRuns())[0]?.id).toBe(run.id);
	});

	it("skips a note that changed during the run", async () => {
		const edited = `${fixture("essay").original ?? ""}Edited.\n`;
		class EditingIO extends MemoryIO {
			override write(path: string, expectedSha: string, text: string): ReturnType<MemoryIO["write"]> {
				if (path === ESSAY) this.set(path, edited);
				return super.write(path, expectedSha, text);
			}
		}
		const { io, ctl } = setup({ io: new EditingIO(tempDir()) });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		expect(note(run, ESSAY)).toMatchObject({ status: "conflict", reason: CONFLICT, questions: [], written: null });
		expect(io.notes.get(ESSAY)).toBe(edited);
		expect(note(run, NOTES).status).toBe("changed");
	});

	it("runs an open note on the editor's text", async () => {
		const { io, state, ctl } = setup();
		io.editors.set(ESSAY, fixture("essay").original ?? "");
		const run = await ctl.start({ path: ESSAY, isFolder: false }, opts);
		expect(run.total).toBe(1);
		expect(calls(state)[0]?.argv).toContain("-");
		expect(calls(state)[0]?.stdin).toBe(fixture("essay").original);
		expect(io.editors.get(ESSAY)).toBe(fixture("essay").output);
	});

	it("writes a CRLF note open in an editor, which holds it with LF line endings", async () => {
		const { io, state, ctl } = setup();
		const crlf = "Line one teh.\r\nLine two.\r\n";
		io.set(ESSAY, crlf);
		io.editors.set(ESSAY, editorLineEnds(crlf));
		// The fake serves essay.json for any note named essay; a note that isn't its original gets one change.
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		expect(note(run, ESSAY).status).toBe("changed");
		expect(io.editors.get(ESSAY)).toBe(editorLineEnds(fixture("essay").output ?? ""));
		expect(note(run, ESSAY).written).toBe(sha256(io.editors.get(ESSAY) ?? ""));
		expect(await ctl.undoNote(run.id, ESSAY)).toBe("restored");
		expect(calls(state).length).toBeGreaterThan(0);
	});

	it("remembers what the editor holds after writing output with CRLF line endings", async () => {
		const io = new MemoryIO(tempDir());
		const crlf = "Line one teh.\r\nLine two.\r\n";
		const output = "Line one the.\r\nLine two.\r\n";
		const line = {
			type: "file", path: io.fullPath(ESSAY), status: "changed", reason: "", input_sha256: sha256(crlf),
			settings: {}, changes: [], review: [], output,
		};
		const summary = { type: "summary", schema: 1, prosefix: "0.4.0", endpoint: null, skipped: [] };
		// printf, as sh's echo would turn the JSON's "\\r" into a carriage return.
		const exe = script(`cat > /dev/null\nprintf '%s\\n' '${JSON.stringify(line)}' '${JSON.stringify(summary)}'`);
		const { ctl } = setup({ io, prosefix: () => Promise.resolve(new Prosefix(exe, process.env)) });
		io.set(ESSAY, crlf);
		io.editors.set(ESSAY, editorLineEnds(crlf));
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		expect(io.editors.get(ESSAY)).toBe("Line one the.\nLine two.\n");
		expect(note(run, ESSAY).written).toBe(sha256("Line one the.\nLine two.\n"));
	});

	it("doesn't take a CRLF note opened after its write for an edited one", async () => {
		const { io, state, ctl } = setup();
		const path = "CRLF/crlf.md";
		io.set(path, fixture("crlf").original ?? "");
		// The note is closed during the run, so the file gets the CRLF output.
		const run = await ctl.start({ path: "CRLF", isFolder: true }, opts);
		expect(io.notes.get(path)).toBe(fixture("crlf").output);
		// Opened afterwards: the editor holds it with "\n" line endings.
		io.editors.set(path, editorLineEnds(io.notes.get(path) ?? ""));
		const q = question(run, path, "licence");
		ctl.answer(run.id, { note: path, key: q.key ?? "", choice: "licence" });
		await ctl.flush();
		expect(io.editors.get(path)).toContain("has a licence here");
		expect(note(run, path).editedSinceWrite).toBe(false);
		// The decision's offsets point into the editor's text, which prosefix re-ran on.
		const lf = editorLineEnds(fixture("crlf").output ?? "");
		expect(decided(state).map((d) => lf.slice(d.start, d.end))).toEqual(["license"]);
		expect(await ctl.undoNote(run.id, path)).toBe("restored");
	});

	it("still finds a conflict in a CRLF note edited in its editor", async () => {
		const { io, ctl } = setup();
		const crlf = "Line one teh.\r\nLine two.\r\n";
		io.set(ESSAY, crlf);
		io.editors.set(ESSAY, "Line one teh.\nLine two, edited.\n");
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		expect(note(run, ESSAY)).toMatchObject({ status: "conflict", reason: CONFLICT });
		expect(io.notes.get(ESSAY)).toBe(crlf);
	});

	it("answering re-runs the note with the choice applied", async () => {
		const { io, state, ctl } = setup();
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const licence = question(run, ESSAY, "licence");
		const practise = question(run, ESSAY, "practise");
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "licence" });
		expect(note(run, ESSAY).questions.map((q) => q.key)).toEqual([practise.key]);
		expect(note(run, ESSAY).pendingKeys).toEqual([licence.key]);
		await ctl.flush();

		const text = io.notes.get(ESSAY) ?? "";
		expect(text).toContain("needed a licence for");
		const left = note(run, ESSAY).questions;
		expect(left.map((q) => q.key)).toEqual([practise.key]);
		expect(text.slice(left[0]?.start, left[0]?.end)).toBe("practise");
		expect(note(run, ESSAY)).toMatchObject({ busy: false, pendingKeys: [], written: sha256(text) });
		expect(decided(state)).toEqual([{
			path: io.fullPath(ESSAY), key: licence.key, choice: "licence", word: "license", options: ["licence", "license"],
			start: licence.start, end: licence.end,
		}]);
		expect(calls(state).at(-1)?.argv).toEqual(expect.arrayContaining(["--llm", "cached"]));
	});

	// prosefix asks a question again when it can't place its answer; then the re-run changes nothing.
	it("says so when prosefix leaves an answer unapplied", async () => {
		const { io, ctl } = setup({ env: { FAKE_PROSEFIX_IGNORE_KEYS: "3b9e0c1d2a4f5e6a7b8c9d0e" } });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const before = io.notes.get(ESSAY);
		const licence = question(run, ESSAY, "licence");
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "licence" });
		await ctl.flush();
		expect(io.notes.get(ESSAY)).toBe(before);
		expect(note(run, ESSAY)).toMatchObject({
			status: "error", reason: ANSWER_NOT_APPLIED, details: "license \u2192 licence",
		});
	});

	it("names only the answers prosefix dropped", async () => {
		const practiseKey = "7a1d4c8e2b6f9a0c3e5d7b91";
		const { io, ctl } = setup({ env: { FAKE_PROSEFIX_IGNORE_KEYS: practiseKey } });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const licence = question(run, ESSAY, "licence");
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "licence" });
		ctl.answer(run.id, { note: ESSAY, key: practiseKey, choice: "practice" });
		await ctl.flush();
		expect(io.notes.get(ESSAY)).toContain("needed a licence for");
		expect(note(run, ESSAY)).toMatchObject({ status: "error", reason: ANSWER_NOT_APPLIED, details: "practise \u2192 practice" });
	});

	it("doesn't take another question on the same words for the answered one", async () => {
		const { io, ctl } = setup();
		const path = "Drafts/twice.md";
		io.set(path, "One license here, one license there.\n");
		const run = await ctl.start({ path, isFolder: false }, opts);
		const [firstQ, secondQ] = note(run, path).questions;
		ctl.answer(run.id, { note: path, key: firstQ?.key ?? "", choice: "licence" });
		await ctl.flush();
		expect(io.notes.get(path)).toBe("One licence here, one license there.\n");
		// The second question, on the same words and line, stays open with its own key.
		expect(note(run, path).questions.map((q) => q.key)).toEqual([secondQ?.key]);
		expect(note(run, path).status).toBe("changed");
	});

	it("places an answer in a CRLF file when its question came from the editor's text", async () => {
		const { io, state, ctl } = setup();
		const output = fixture("essay").output ?? "";
		const crlf = output.replace(/\n/g, "\r\n");
		// The note is open with nothing to change, so nothing is written and the file keeps its CRLF line endings.
		io.set(ESSAY, crlf);
		io.editors.set(ESSAY, output);
		const run = await ctl.start({ path: ESSAY, isFolder: false }, opts);
		expect(io.notes.get(ESSAY)).toBe(crlf);
		const licence = question(run, ESSAY, "licence");
		// Closed before the answer, so the re-run reads the file.
		io.editors.delete(ESSAY);
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "KEEP" });
		await ctl.flush();
		expect(decided(state).map((d) => crlf.slice(d.start, d.end))).toEqual(["license"]);
	});

	it("gives an answer no place when its word has moved, as prosefix does", async () => {
		const io = new MemoryIO(tempDir());
		const text = "a license b license.\n";
		const typed = `xxxx${text}`;
		const q = (start: number, key: string) => ({
			pass: "stylefix", line: 1, kind: "undecided", check: "ambiguous", message: "licence or license?",
			start, end: start + 7, options: ["licence", "license"], key,
		});
		const file = (input: string, output: string, review: unknown[], changes: unknown[]) => JSON.stringify({
			type: "file", path: io.fullPath(ESSAY), status: input === output ? "unchanged" : "changed", reason: "",
			input_sha256: sha256(input), settings: {}, changes, review, output,
		});
		const summary = JSON.stringify({ type: "summary", schema: 1, prosefix: "0.4.0", endpoint: null, skipped: [] });
		// The first run asks about both words. The re-run reads the text with "xxxx" typed in front, applies the
		// answer to the second word, and asks about the first again, now at 6.
		const after = `xxxxa license b licence.\n`;
		const change = { id: "u1", pass: "adjudicate", check: "decision", start: 16, end: 23, line: 1, before: "license",
			after: "licence", reason: "", decided_by: "user", confidence: 1, depends_on: [] };
		const exe = script([
			`case "$*" in`,
			`*--decide*) cat > /dev/null; echo '{"written":1,"caches":[]}' ;;`,
			`*cached*) cat > /dev/null; printf '%s\\n' '${file(typed, after, [q(6, "k1-moved")], [change])}' '${summary}' ;;`,
			`*) cat > /dev/null; printf '%s\\n' '${file(text, text, [q(2, "k1"), q(12, "k2")], [])}' '${summary}' ;;`,
			"esac",
		].join("\n"));
		const { ctl } = setup({ io, prosefix: () => Promise.resolve(new Prosefix(exe, process.env)) });
		io.set(ESSAY, text);
		io.editors.set(ESSAY, text);
		const run = await ctl.start({ path: ESSAY, isFolder: false }, opts);
		ctl.answer(run.id, { note: ESSAY, key: "k2", choice: "licence" });
		// Typed before the answer goes out, so the answer's offsets no longer hold its word.
		io.editors.set(ESSAY, typed);
		await ctl.flush();
		expect(io.editors.get(ESSAY)).toBe(after);
		// Followed from offsets that hold other words, the place would take in the first question.
		expect(note(run, ESSAY).status).toBe("changed");
	});

	it("places an answer from CRLF question text in a file that is now LF", async () => {
		const { io, state, ctl } = setup();
		const path = "CRLF/crlf.md";
		io.set(path, fixture("crlf").original ?? "");
		const run = await ctl.start({ path: "CRLF", isFolder: true }, opts);
		const q = question(run, path, "licence");
		// Saved with "\n" line endings since, as Obsidian does after any edit.
		const lf = editorLineEnds(io.notes.get(path) ?? "");
		io.set(path, lf);
		ctl.answer(run.id, { note: path, key: q.key ?? "", choice: "KEEP" });
		await ctl.flush();
		expect(decided(state).map((d) => lf.slice(d.start, d.end))).toEqual(["license"]);
	});

	it("trusts an applied answer that prosefix merged with a later change", async () => {
		const { io, ctl } = setup({ env: { FAKE_PROSEFIX_DECIDED_BY: "typos" } });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const licence = question(run, ESSAY, "licence");
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: { text: "permit" } });
		await ctl.flush();
		expect(io.notes.get(ESSAY)).toContain("needed a permit for");
		expect(note(run, ESSAY).status).toBe("changed");
	});

	it("doesn't flag a Keep, which changes nothing", async () => {
		const { ctl } = setup();
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const licence = question(run, ESSAY, "licence");
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "KEEP" });
		await ctl.flush();
		expect(note(run, ESSAY).status).not.toBe("error");
	});

	it("queues answers given during a re-run", async () => {
		const { io, state, ctl } = setup();
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const licence = question(run, ESSAY, "licence");
		const practise = question(run, ESSAY, "practise");
		let reappeared = false;
		let answeredSecond = false;
		ctl.on("change", () => {
			if (answeredSecond && note(run, ESSAY).questions.some((q) => q.key === practise.key)) reappeared = true;
		});

		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "licence" });
		const first = ctl.flush();
		expect(note(run, ESSAY).busy).toBe(true);
		ctl.answer(run.id, { note: ESSAY, key: practise.key ?? "", choice: "practice" });
		answeredSecond = true;
		await first;
		await ctl.flush();

		const text = io.notes.get(ESSAY) ?? "";
		expect(text).toContain("needed a licence for");
		expect(text).toContain("Please practice the speech");
		expect(reappeared).toBe(false);
		expect(note(run, ESSAY).questions).toEqual([]);
		expect(decided(state).map((d) => d.key).sort()).toEqual([licence.key, practise.key].sort());
	});

	it("a failed re-run puts its questions back", async () => {
		const good = new Prosefix(FAKE, { ...process.env, FAKE_PROSEFIX_STATE: tempDir() });
		const broken = new Prosefix(script("exit 2"), process.env);
		let current = good;
		const { io, ctl } = setup({ prosefix: () => Promise.resolve(current) });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const licence = question(run, ESSAY, "licence");

		current = broken;
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "licence" });
		await ctl.flush();
		expect(note(run, ESSAY)).toMatchObject({ status: "error", reason: PLAIN_MESSAGES.failed, pendingKeys: [] });
		expect(note(run, ESSAY).details).toContain("Exit code: 2");
		expect(note(run, ESSAY).questions.map((q) => q.key)).toContain(licence.key);
		expect(io.notes.get(ESSAY)).toBe(fixture("essay").output);

		current = good;
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "licence" });
		await ctl.flush();
		expect(note(run, ESSAY)).toMatchObject({ status: "changed", reason: "" });
		expect(note(run, ESSAY).details).toBeUndefined();
		expect(io.notes.get(ESSAY)).toContain("needed a licence for");
	});

	it("sends each answer with the question's word and options", async () => {
		const { io, state, ctl } = setup();
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const licence = question(run, ESSAY, "licence");
		const practise = question(run, ESSAY, "practise");
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "KEEP" });
		ctl.answer(run.id, { note: ESSAY, key: practise.key ?? "", choice: { text: "rehearse" } });
		await ctl.flush();
		const full = io.fullPath(ESSAY);
		expect(decided(state)).toEqual([
			{
				path: full, key: licence.key, choice: "KEEP", word: "license", options: ["licence", "license"],
				start: licence.start, end: licence.end,
			},
			{
				path: full, key: practise.key, choice: { text: "rehearse" }, word: "practise", options: ["practice", "practise"],
				start: practise.start, end: practise.end,
			},
		]);
	});

	it("accept without reviewing sends the word and options too", async () => {
		const { io, state, ctl } = setup();
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		ctl.acceptSuggestions(run.id);
		await ctl.flush();
		const sent = decided(state).find((d) => d.path === io.fullPath(ESSAY));
		expect(sent).toMatchObject({ choice: "licence", word: "license", options: ["licence", "license"] });
		for (const d of decided(state)) {
			expect(typeof d.word).toBe("string");
			expect(Array.isArray(d.options)).toBe(true);
		}
	});

	it("accept without reviewing uses suggestions only", async () => {
		const { io, ctl } = setup();
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const withSuggestion = openQuestions(run).filter((q) => q.item.suggestion != null).length;
		expect(ctl.acceptSuggestions(run.id)).toEqual({ sent: withSuggestion, withoutSuggestion: 1 });
		await ctl.flush();
		expect(openQuestions(run).map((q) => q.item.message)).toEqual(["Keep 'practise', or change it to 'practice'?"]);
		expect(io.notes.get(ESSAY)).toContain("needed a licence for");
		expect(io.notes.get(NOTES)).toBe(fixture("notes").output);
	});

	it("undo run restores every unedited note", async () => {
		const { io, ctl } = setup();
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const result = await ctl.undoRun(run.id);
		expect(result.restored.sort()).toEqual([ESSAY, NOTES]);
		expect(result.conflicts).toEqual([]);
		expect(io.notes.get(ESSAY)).toBe(fixture("essay").original);
		expect(io.notes.get(NOTES)).toBe(fixture("notes").original);
		expect(note(run, ESSAY)).toMatchObject({ status: "unchanged", reason: "Restored.", written: null, questions: [], notes: [] });
		expect(appliedCount(run)).toBe(0);
	});

	it("undo leaves an edited note unless forced", async () => {
		const { io, ctl } = setup();
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const edited = `${io.notes.get(ESSAY) ?? ""}One more line.\n`;
		io.set(ESSAY, edited);

		expect(await ctl.undoRun(run.id)).toEqual({ restored: [NOTES], conflicts: [ESSAY], forgotten: true });
		expect(io.notes.get(ESSAY)).toBe(edited);
		expect(note(run, ESSAY).written).not.toBeNull();

		expect(await ctl.undoRun(run.id, [ESSAY])).toEqual({ restored: [ESSAY], conflicts: [], forgotten: true });
		expect(io.notes.get(ESSAY)).toBe(fixture("essay").original);
	});

	it("undo this note restores one note", async () => {
		const { io, ctl } = setup();
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		expect(await ctl.undoNote(run.id, ESSAY)).toBe("restored");
		expect(io.notes.get(ESSAY)).toBe(fixture("essay").original);
		expect(io.notes.get(NOTES)).toBe(fixture("notes").output);
		expect(await ctl.undoNote(run.id, ESSAY)).toBe("nothing");
	});

	it("undo keeps edits a re-run wrote over unless forced", async () => {
		const { io, ctl } = setup();
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const licence = question(run, ESSAY, "licence");
		io.set(ESSAY, `${io.notes.get(ESSAY) ?? ""}One more line.\n`);
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "licence" });
		await ctl.flush();
		const afterReRun = io.notes.get(ESSAY);
		expect(afterReRun).toContain("needed a licence for");
		expect(note(run, ESSAY).editedSinceWrite).toBe(true);

		expect(await ctl.undoRun(run.id)).toEqual({ restored: [NOTES], conflicts: [ESSAY], forgotten: true });
		expect(io.notes.get(ESSAY)).toBe(afterReRun);
		expect(await ctl.undoRun(run.id, [ESSAY])).toEqual({ restored: [ESSAY], conflicts: [], forgotten: true });
		expect(io.notes.get(ESSAY)).toBe(fixture("essay").original);
		expect(note(run, ESSAY).editedSinceWrite).toBe(false);
	});

	it("drops answers queued for a note that turned out to conflict", async () => {
		let editOnWrite = false;
		class EditingIO extends MemoryIO {
			override write(path: string, expectedSha: string, text: string): ReturnType<MemoryIO["write"]> {
				if (editOnWrite) this.set(path, "Edited by hand.\n");
				return super.write(path, expectedSha, text);
			}
		}
		const { io, state, ctl } = setup({ io: new EditingIO(tempDir()) });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const licence = question(run, ESSAY, "licence");
		const practise = question(run, ESSAY, "practise");
		editOnWrite = true;
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "licence" });
		const first = ctl.flush();
		ctl.answer(run.id, { note: ESSAY, key: practise.key ?? "", choice: "practice" });
		await first;
		await ctl.flush();
		expect(note(run, ESSAY)).toMatchObject({ status: "conflict", reason: CONFLICT, questions: [], pendingKeys: [] });
		expect(io.notes.get(ESSAY)).toBe("Edited by hand.\n");
		expect(decided(state).map((d) => d.key)).toEqual([licence.key]);
	});

	it("stops a hung re-run, so later answers still go out", async () => {
		const good = new Prosefix(FAKE, { ...process.env, FAKE_PROSEFIX_STATE: tempDir() });
		const hung = new Prosefix(script("cat > /dev/null\nwhile true; do sleep 0.1; done"), process.env);
		let current = good;
		const { io, ctl } = setup({ prosefix: () => Promise.resolve(current), rerunTimeoutMs: 300 });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const licence = question(run, ESSAY, "licence");

		current = hung;
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "licence" });
		await ctl.flush();
		expect(note(run, ESSAY)).toMatchObject({ status: "error", reason: PLAIN_MESSAGES["timed-out"], pendingKeys: [] });
		expect(note(run, ESSAY).details).toContain("No answer after 0.3 s");
		expect(note(run, ESSAY).questions.map((q) => q.key)).toContain(licence.key);

		current = good;
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "licence" });
		await ctl.flush();
		expect(io.notes.get(ESSAY)).toContain("needed a licence for");
	});

	it("a re-run without a file line puts its questions back", async () => {
		const good = new Prosefix(FAKE, { ...process.env, FAKE_PROSEFIX_STATE: tempDir() });
		const silent = new Prosefix(script([
			`case "$*" in`,
			`*--decide*) cat > /dev/null; echo '{"written":1,"caches":[]}' ;;`,
			`*) echo '{"type":"summary","schema":1,"prosefix":"0.4.0","endpoint":null,"skipped":[]}' ;;`,
			"esac",
		].join("\n")), process.env);
		let current = good;
		const { ctl } = setup({ prosefix: () => Promise.resolve(current) });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const licence = question(run, ESSAY, "licence");
		current = silent;
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "licence" });
		await ctl.flush();
		expect(note(run, ESSAY)).toMatchObject({ status: "error", pendingKeys: [] });
		expect(note(run, ESSAY).reason).toBe("prosefix sent something the plugin doesn't understand. It may need an update.");
		expect(note(run, ESSAY).questions.map((q) => q.key)).toContain(licence.key);
	});

	it("a failure while applying a line stops the run", async () => {
		class FailingIO extends MemoryIO {
			override write(): ReturnType<MemoryIO["write"]> {
				return Promise.reject(new Error("disk full"));
			}
		}
		// 300 ms before each file line, so prosefix is still running when the write fails.
		const { ctl } = setup({ io: new FailingIO(tempDir()), env: { FAKE_PROSEFIX_DELAY_MS: "300" } });
		const began = Date.now();
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		// The essay is the second of four lines: stopping there takes about 600 ms, and finishing about 1200 ms.
		expect(Date.now() - began).toBeLessThan(1000);
		expect(run.state).toBe("failed");
		expect(run.error?.message).toBe("Applying prosefix's results failed. Run again.");
		expect(run.error?.details).toContain("disk full");
		expect(run.done).toBeLessThan(4);
	});

	it("destroy stops runs and ignores later calls", async () => {
		const { state, ctl } = setup({ env: { FAKE_PROSEFIX_DELAY_MS: "300" } });
		const first = ctl.start({ path: "Drafts", isFolder: true }, opts);
		ctl.on("change", () => {
			const run = ctl.runs[0];
			if (run?.state === "running" && run.notes.some((n) => n.questions.length > 0)) {
				const q = run.notes.flatMap((n) => n.questions.map((item) => ({ n, item })))[0];
				if (q?.item.key) ctl.answer(run.id, { note: q.n.path, key: q.item.key, choice: "KEEP" });
				ctl.destroy();
			}
		});
		const run = await first;
		expect(run.state).toBe("cancelled");
		await ctl.flush();
		expect(decided(state)).toEqual([]);

		const before = JSON.stringify(run);
		const q = openQuestions(run)[0];
		ctl.answer(run.id, { note: q?.note.path ?? "", key: q?.item.key ?? "", choice: "KEEP" });
		expect(JSON.stringify(run)).toBe(before);
		const later = await ctl.start({ path: ESSAY, isFolder: false }, opts);
		expect(later.state).toBe("cancelled");
		expect(ctl.runs).not.toContain(later);
	});

	it("cancel stops the run", async () => {
		// 300 ms before each file line leaves time to cancel after the first note is written.
		const { store, ctl } = setup({ env: { FAKE_PROSEFIX_DELAY_MS: "300" } });
		ctl.on("change", () => {
			const run = ctl.runs[0];
			if (run?.state === "running" && run.notes.some((n) => n.written)) ctl.cancel(run.id);
		});
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		expect(run.state).toBe("cancelled");
		expect(run.error).toBeNull();
		expect(run.done).toBeLessThan(4);
		expect(note(run, ESSAY).hasSnapshot).toBe(true);
		expect(await store.readSnapshot(run.id, ESSAY)).toBe(fixture("essay").original);
	});

	it("keeps the summary's model error", async () => {
		const failing = await setup({ env: { FAKE_PROSEFIX_MODEL_ERROR: "Cannot connect" } }).ctl.start({ path: ESSAY, isFolder: false }, opts);
		expect(failing.modelError).toBe("custom returned HTTP 500: Cannot connect");
		const fine = await setup().ctl.start({ path: ESSAY, isFolder: false }, opts);
		expect(fine.modelError).toBeNull();
	});

	it("a failed run has a plain message and details", async () => {
		const exe = script(`echo 'Traceback (most recent call last):' >&2\necho 'ValueError: boom' >&2\nexit 2`);
		const { ctl } = setup({ prosefix: () => Promise.resolve(new Prosefix(exe, process.env)) });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		expect(run.state).toBe("failed");
		expect(run.error).toMatchObject({ message: PLAIN_MESSAGES.failed, kind: "failed" });
		expect(run.error?.details).toContain("ValueError: boom");

		const missing = setup({ prosefix: () => Promise.reject(new ProsefixError("not-found", "prosefix was not found.")) });
		const run2 = await missing.ctl.start({ path: ESSAY, isFolder: false }, opts);
		expect(run2.error).toMatchObject({ message: "prosefix isn't installed, or the plugin can't find it.", kind: "not-found" });
	});
	it("saves the run at once after each write, and once at the end", async () => {
		const { store, ctl } = setup({ saveMs: 60_000 });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		// essay and notes are written; broken and off only wait for the next save.
		expect(store.saved.map((r) => r.notes.filter((n) => n.written !== null).map((n) => n.path))).toEqual([
			[ESSAY], [ESSAY, NOTES], [ESSAY, NOTES],
		]);
		expect(store.saved.at(-1)).toMatchObject({ state: "done", done: 4 });
		expect(run.state).toBe("done");
	});

	it("coalesces saves of notes it didn't write", async () => {
		class ConflictingIO extends MemoryIO {
			override write(): ReturnType<MemoryIO["write"]> {
				return Promise.resolve("conflict");
			}
		}
		const { store, ctl } = setup({ io: new ConflictingIO(tempDir()), saveMs: 60_000 });
		await ctl.start({ path: "Drafts", isFolder: true }, opts);
		expect(store.saved).toHaveLength(1);
	});

	it("saves a change without a write within saveMs", async () => {
		const { store, ctl } = setup({ saveMs: 20 });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const before = store.saved.length;
		ctl.dismissNote(run.id, ESSAY, 0);
		expect(store.saved).toHaveLength(before);
		await wait(100);
		expect(store.saved).toHaveLength(before + 1);
		expect(store.saved.at(-1)?.notes.find((n) => n.path === ESSAY)?.dismissed).toEqual([0]);
	});

	it("destroy saves what is waiting", async () => {
		const { store, ctl } = setup({ saveMs: 60_000 });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const before = store.saved.length;
		ctl.dismissNote(run.id, ESSAY, 0);
		ctl.destroy();
		await wait(0);
		expect(store.saved).toHaveLength(before + 1);
	});

	it("keeps a note's text only while it has questions", async () => {
		const { store, ctl } = setup({ saveMs: 20 });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		expect(note(run, ESSAY).text).toBe(fixture("essay").output);
		expect(note(run, NOTES).text).toBe(fixture("notes").output);
		expect(note(run, "Drafts/broken.md").text).toBe("");
		expect(note(run, "Drafts/off.md").text).toBe("");

		const licence = question(run, NOTES, "licence");
		ctl.answer(run.id, { note: NOTES, key: licence.key ?? "", choice: "KEEP" });
		await ctl.flush();
		expect(note(run, NOTES)).toMatchObject({ questions: [], text: "" });
		await wait(100);
		const saved = (await store.loadRuns())[0];
		expect(saved?.notes.find((n) => n.path === NOTES)?.text).toBe("");
		// The undo record doesn't need the text.
		expect(await ctl.undoNote(run.id, NOTES)).toBe("restored");
	});

	it("keeps the text for an answer waiting behind a re-run", async () => {
		const good = new Prosefix(FAKE, { ...process.env, FAKE_PROSEFIX_STATE: tempDir() });
		const broken = new Prosefix(script("exit 2"), process.env);
		// The run and the first re-run get a working prosefix; the second re-run fails and puts its question back.
		let calls = 0;
		const { ctl } = setup({ prosefix: () => Promise.resolve(++calls <= 2 ? good : broken) });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const licence = question(run, ESSAY, "licence");
		const practise = question(run, ESSAY, "practise");
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "licence" });
		const first = ctl.flush();
		ctl.answer(run.id, { note: ESSAY, key: practise.key ?? "", choice: "practice" });
		await first;
		await ctl.flush();
		const back = note(run, ESSAY).questions;
		expect(back.map((q) => q.key)).toEqual([practise.key]);
		expect(note(run, ESSAY).text.slice(back[0]?.start, back[0]?.end)).toBe("practise");
	});

	it("saves nothing after unload", async () => {
		// 300 ms before each file line, so the re-run is still in flight at unload.
		const { store, ctl } = setup({ env: { FAKE_PROSEFIX_DELAY_MS: "300" }, saveMs: 20 });
		const run = await ctl.start({ path: ESSAY, isFolder: false }, opts);
		const licence = question(run, ESSAY, "licence");
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: "licence" });
		const flushed = ctl.flush();
		await wait(100);
		ctl.destroy();
		const saves = store.saved.length;
		await flushed;
		await wait(100);
		expect(note(run, ESSAY).busy).toBe(false);
		expect(store.saved).toHaveLength(saves);
	});

	it("destroy doesn't save a run that was pruned", async () => {
		const { store, ctl } = setup({ saveMs: 60_000 });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const before = store.saved.length;
		ctl.dismissNote(run.id, ESSAY, 0);
		ctl.runs.length = 0;
		ctl.destroy();
		await wait(0);
		expect(store.saved).toHaveLength(before);
	});

	it("drops questions whose words moved when a re-run fails", async () => {
		const good = new Prosefix(FAKE, { ...process.env, FAKE_PROSEFIX_STATE: tempDir() });
		const broken = new Prosefix(script("exit 2"), process.env);
		// The run and the first re-run get a working prosefix; the second re-run fails.
		let calls = 0;
		const { ctl } = setup({ prosefix: () => Promise.resolve(++calls <= 2 ? good : broken) });
		const run = await ctl.start({ path: "Drafts", isFolder: true }, opts);
		const licence = question(run, ESSAY, "licence");
		const practise = question(run, ESSAY, "practise");
		// "permit" is a character shorter than "license", so the practise question's offsets move.
		ctl.answer(run.id, { note: ESSAY, key: licence.key ?? "", choice: { text: "permit" } });
		const first = ctl.flush();
		ctl.answer(run.id, { note: ESSAY, key: practise.key ?? "", choice: "practice" });
		await first;
		await ctl.flush();
		expect(note(run, ESSAY)).toMatchObject({ status: "error", reason: QUESTIONS_CHANGED, questions: [] });
		expect(note(run, ESSAY).details).toContain("Exit code: 2");
	});

	it("is ready once the saved runs have loaded, or failed to", async () => {
		const { store, ctl } = setup();
		const run = await ctl.start({ path: ESSAY, isFolder: false }, opts);
		const fresh = new RunController({ io: new MemoryIO(tempDir()), store, prosefix: () => Promise.reject(new Error("unused")) });
		let ready = false;
		void fresh.ready.then(() => (ready = true));
		await wait(10);
		expect(ready).toBe(false);
		void fresh.load();
		await fresh.ready;
		expect(fresh.runs.map((r) => r.id)).toEqual([run.id]);

		const failing = new RunController({
			io: new MemoryIO(tempDir()), store: { loadRuns: () => Promise.reject(new Error("EACCES")) } as unknown as RunStore,
			prosefix: () => Promise.reject(new Error("unused")),
		});
		await expect(failing.load()).rejects.toThrow("EACCES");
		await failing.ready;
	});

	it("loading keeps a run that started before it", async () => {
		const { ctl } = setup();
		const loading = ctl.load();
		const run = await ctl.start({ path: ESSAY, isFolder: false }, opts);
		await loading;
		expect(ctl.runs.filter((r) => r.id === run.id)).toEqual([run]);
	});
});

describe("undoing one change", () => {
	const LATE = "Drafts/late.md";

	async function lateRun(o: { editor?: boolean } = {}): Promise<Setup & { run: Run }> {
		const s = setup();
		s.io.set(LATE, fixture("late").original ?? "");
		if (o.editor) s.io.editors.set(LATE, fixture("late").original ?? "");
		const run = await s.ctl.start({ path: LATE, isFolder: false }, opts);
		return { ...s, run };
	}

	function byAfter(run: Run, path: string, after: string): Run["notes"][number]["changes"][number] {
		const found = note(run, path).changes.find((c) => c.after === after);
		if (!found) throw new Error(`no change to ${after}`);
		return found;
	}

	it("lists the changes in the note, without those a merged change supersedes", async () => {
		const { run } = await lateRun();
		expect(note(run, LATE).changes.map((c) => `${c.before}→${c.after}`))
			.toEqual(["'→’", "—→–", "i→I", "'→’", ",→", "i'm→I’m", "awke→awake"]);
	});

	it("undoes one change on a line of several and keeps the others", async () => {
		const { io, ctl, run } = await lateRun();
		expect(await ctl.undoChange(run.id, LATE, byAfter(run, LATE, "awake"))).toBe("undone");
		expect(io.notes.get(LATE)).toBe(fixture("late").output?.replace("awake", "awke"));
		expect(await ctl.undoChange(run.id, LATE, byAfter(run, LATE, "–"))).toBe("undone");
		expect(io.notes.get(LATE)).toBe(fixture("late").output?.replace("awake", "awke").replace("–", "—"));
		expect(appliedCount(run)).toBe(5);
		// The whole note still goes back to how it was.
		expect(await ctl.undoNote(run.id, LATE)).toBe("restored");
		expect(io.notes.get(LATE)).toBe(fixture("late").original);
	});

	it("undoes every change alike to one, and redoes them", async () => {
		const { io, ctl, run } = await lateRun();
		const apostrophe = byAfter(run, LATE, "’");
		expect(alikeIn(run, apostrophe)).toHaveLength(2);
		expect(await ctl.flipAlike(run.id, apostrophe)).toEqual(["undone", "undone"]);
		expect(note(run, LATE).changes.filter((c) => c.undone).map((c) => c.after)).toEqual(["’", "’"]);
		expect(io.notes.get(LATE)).not.toContain("’ ");
		expect(appliedCount(run)).toBe(5);
		expect(await ctl.flipAlike(run.id, apostrophe)).toEqual(["redone", "redone"]);
		expect(io.notes.get(LATE)).toBe(fixture("late").output);
	});

	it("undoes a change in a note open in an editor", async () => {
		const { io, ctl, run } = await lateRun({ editor: true });
		expect(await ctl.undoChange(run.id, LATE, byAfter(run, LATE, ""))).toBe("undone");
		expect(io.editors.get(LATE)).toBe(fixture("late").output?.replace("late and", "late, and"));
	});

	it("keeps every change listed as undone, back to the original text", async () => {
		const { io, ctl, run } = await lateRun();
		for (const change of [...note(run, LATE).changes]) expect(await ctl.undoChange(run.id, LATE, change)).toBe("undone");
		expect(io.notes.get(LATE)).toBe(fixture("late").original);
		expect(note(run, LATE).changes.every((c) => c.undone)).toBe(true);
		expect(appliedCount(run)).toBe(0);
		expect(undoneCount(run)).toBe(7);
	});

	it("leaves a change the user edited since, and says so", async () => {
		const { io, ctl, run } = await lateRun();
		const edited = (io.notes.get(LATE) ?? "").replace("very awake", "very awoke");
		io.set(LATE, edited);
		expect(await ctl.undoChange(run.id, LATE, byAfter(run, LATE, "awake"))).toBe("moved");
		expect(io.notes.get(LATE)).toBe(edited);
		expect(appliedCount(run)).toBe(7);
	});

	it("undoes a change after edits elsewhere, and Undo this note then asks first", async () => {
		const { io, ctl, run } = await lateRun();
		const edited = `Added at the top.\n${io.notes.get(LATE) ?? ""}And at the end.\n`;
		io.set(LATE, edited);
		expect(await ctl.undoChange(run.id, LATE, byAfter(run, LATE, "I’m"))).toBe("undone");
		expect(io.notes.get(LATE)).toBe(edited.replace("I’m", "i'm"));
		expect(await ctl.undoNote(run.id, LATE)).toBe("conflict");
	});

	it("keeps the open questions on their words", async () => {
		const { io, ctl, run } = await lateRun();
		expect(await ctl.undoChange(run.id, LATE, byAfter(run, LATE, "awake"))).toBe("undone");
		const practise = question(run, LATE, "practise");
		expect(note(run, LATE).text.slice(practise.start, practise.end)).toBe("practise");
		ctl.answer(run.id, { note: LATE, key: practise.key ?? "", choice: "practice" });
		await ctl.flush();
		expect(io.notes.get(LATE)).toContain("Please practice the speech.");
	});

	it("finds earlier changes after a re-run, and undoes the re-run's own", async () => {
		const { io, ctl, run } = await lateRun();
		await ctl.start({ path: ESSAY, isFolder: false }, opts);
		const essayRun = ctl.runs[0];
		if (!essayRun) throw new Error("no run");
		const licence = question(essayRun, ESSAY, "licence");
		ctl.answer(essayRun.id, { note: ESSAY, key: licence.key ?? "", choice: "licence" });
		await ctl.flush();
		expect(io.notes.get(ESSAY)).toContain("a licence for");
		expect(await ctl.undoChange(essayRun.id, ESSAY, byAfter(essayRun, ESSAY, "receive"))).toBe("undone");
		// The fake's change for an answer is the letters that differ.
		expect(await ctl.undoChange(essayRun.id, ESSAY, byAfter(essayRun, ESSAY, "c"))).toBe("undone");
		expect(io.notes.get(ESSAY)).toBe(fixture("essay").output?.replace("receive", "recieve"));
		expect(run.notes).toHaveLength(1);
	});
});

describe("finding changes in the note", () => {
	it("finds each change in the note's text, and not one the user edited", async () => {
		const { io, ctl } = setup();
		const run = await ctl.start({ path: ESSAY, isFolder: false }, opts);
		const text = `A new first line.\n${io.notes.get(ESSAY) ?? ""}`.replace("receive", "get");
		const found = await ctl.changesIn(run.id, ESSAY, text);
		expect(found.map(({ change, span }) => `${change.after}=${text.slice(span.start, span.end)}`)).toEqual(["colour=colour"]);
	});

	it("hides marks and keeps the changes", async () => {
		const { ctl } = setup();
		const run = await ctl.start({ path: ESSAY, isFolder: false }, opts);
		const [first] = note(run, ESSAY).changes;
		if (!first) throw new Error("no change");
		ctl.hideMarks(run.id, ESSAY, [first]);
		expect(note(run, ESSAY).changes.map((c) => c.hidden ?? false)).toEqual([true, false]);
		expect(appliedCount(run)).toBe(2);
	});
});

describe("decisions prosefix remembers", () => {
	const LATE = "Drafts/late.md";

	async function lateRun(env: Record<string, string> = {}): Promise<Setup & { run: Run }> {
		const s = setup({ env });
		s.io.set(LATE, fixture("late").original ?? "");
		const run = await s.ctl.start({ path: LATE, isFolder: false }, opts);
		return { ...s, run };
	}

	function change(run: Run, after: string): Run["notes"][number]["changes"][number] {
		const found = note(run, LATE).changes.find((c) => c.after === after);
		if (!found) throw new Error(`no change to ${after}`);
		return found;
	}

	/** The keys of the fake's cache for the note. */
	function cached(state: string, io: MemoryIO): string[] {
		const file = join(state, "cache.json");
		if (!existsSync(file)) return [];
		const cache = JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, unknown>>;
		return Object.keys(cache[io.fullPath(LATE)] ?? {});
	}

	async function answerPractise(ctl: RunController, run: Run, choice = "practice"): Promise<string> {
		const practise = question(run, LATE, "practise");
		ctl.answer(run.id, { note: LATE, key: practise.key ?? "", choice });
		await ctl.flush();
		return practise.key ?? "";
	}

	it("keeps an undone change's text, so answering a question doesn't bring it back", async () => {
		const { io, ctl, run, state } = await lateRun();
		const awake = change(run, "awake");
		expect(await ctl.undoChange(run.id, LATE, awake)).toBe("undone");
		const text = io.notes.get(LATE) ?? "";
		const at = text.indexOf("awke");
		expect(decisions(state).at(-1)).toEqual({
			path: io.fullPath(LATE), keep: { check: awake.check, before: "awke", after: "awake", start: at, end: at + 4 },
		});
		expect(awake.keep).toMatch(/^keep-/);
		await answerPractise(ctl, run);
		expect(io.notes.get(LATE)).toBe(fixture("late").output?.replace("awake", "awke").replace("practise", "practice"));
		// Still listed, still undone, and still found in the note.
		expect(awake).toMatchObject({ undone: true });
		expect(await ctl.redoChange(run.id, LATE, awake)).toBe("redone");
		expect(io.notes.get(LATE)).toContain("very awake.");
	});

	it("redo makes the change again and forgets the keep", async () => {
		const { io, ctl, run, state } = await lateRun();
		const dash = change(run, "–");
		await ctl.undoChange(run.id, LATE, dash);
		const key = dash.keep;
		expect(await ctl.redoChange(run.id, LATE, dash)).toBe("redone");
		expect(io.notes.get(LATE)).toBe(fixture("late").output);
		expect(decisions(state).at(-1)).toEqual({ path: io.fullPath(LATE), forget: key });
		expect(dash.keep).toBeUndefined();
		expect(cached(state, io)).toEqual([]);
		expect(appliedCount(run)).toBe(7);
	});

	it("undoing the note forgets the run's answers and keeps", async () => {
		const { io, ctl, run, state } = await lateRun();
		const answer = await answerPractise(ctl, run);
		await ctl.undoChange(run.id, LATE, change(run, "I"));
		expect(cached(state, io)).toHaveLength(2);
		expect(note(run, LATE).answered).toEqual([answer]);
		expect(await ctl.undoNote(run.id, LATE)).toBe("restored");
		expect(io.notes.get(LATE)).toBe(fixture("late").original);
		expect(cached(state, io)).toEqual([]);
	});

	it("when prosefix refuses the keep, undoes the change and says the decisions stay", async () => {
		const { io, ctl, run } = await lateRun({ FAKE_PROSEFIX_REFUSE_KEEPS: "1" });
		await answerPractise(ctl, run);
		const awake = change(run, "awake");
		expect(await ctl.undoChange(run.id, LATE, awake)).toBe("undone");
		expect(io.notes.get(LATE)).toContain("very awke.");
		expect(awake.keep).toBeUndefined();
		expect(await ctl.undoNote(run.id, LATE)).toBe("unforgotten");
		expect(io.notes.get(LATE)).toBe(fixture("late").original);
	});
});

describe("words added to the dictionary", () => {
	const WORDS = "Drafts/words.md";

	it("dismisses the word's flags and keeps its questions, and leaves other words alone", async () => {
		const { io, ctl, state } = setup();
		io.set(WORDS, fixture("words").original ?? "");
		const run = await ctl.start({ path: WORDS, isFolder: false }, opts);
		expect(note(run, WORDS).notes).toHaveLength(2);
		expect(note(run, WORDS).questions).toHaveLength(1);

		await ctl.settleWord("Zettelkasten");
		expect(note(run, WORDS).dismissed).toEqual([0, 1]);
		expect(note(run, WORDS).questions).toHaveLength(1);

		await ctl.settleWord("Obsidan");
		expect(note(run, WORDS).questions).toHaveLength(0);
		await ctl.flush();
		expect(decided(state)).toMatchObject([{ path: expect.stringContaining("words.md") as string, choice: "KEEP" }]);
		expect(io.notes.get(WORDS)).toBe(fixture("words").output);
	});

	it("undoes the spelling changes made from the word", async () => {
		const { io, ctl } = setup();
		io.set(WORDS, fixture("words").original ?? "");
		const run = await ctl.start({ path: WORDS, isFolder: false }, opts);
		expect(io.notes.get(WORDS)).toContain("Nevin");

		expect(await ctl.settleWord("Neovim")).toEqual(["undone"]);
		expect(note(run, WORDS).changes[0]?.undone).toBe(true);
		expect(io.notes.get(WORDS)).toBe(fixture("words").original);
		expect(await ctl.settleWord("Neovim")).toEqual([]);
	});
});
