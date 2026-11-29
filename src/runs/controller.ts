// Runs prosefix on notes and applies what it returns. It writes each note after a hash check, keeps snapshots for
// undo, sends answers to `--decide` in batches and re-runs the note from the cache. The panel reads `runs` and
// listens for "change".
import { dictionaryWord } from "../accepted-words";
import { runArgs, settingsArgs, type RunOptions } from "../prosefix/args";
import { PLAIN_MESSAGES, ProsefixError, type Prosefix } from "../prosefix/cli";
import { isQuestion, KEEP, type Choice, type FileLine, type Forget, type ReviewItem, type SettingsReport } from "../prosefix/contract";
import { answeredPlace, editorHolds, editorLineEnds, editorOffset, fileOffset, sha256 } from "../text";
import { findFlag, moveFlag, placeFlag } from "./flags";
import { alikeIn, openQuestions, type AppliedChange, type Flag, type NoteState, type Run, type Span } from "./model";
import type { NoteIO } from "./notes-io";
import { appliedOnly, carry, flipOne, holds, outputPlaces, setPlaces, shiftPast, shown, throughChanges } from "./places";
import { newRunId, type RunStore } from "./store";

export interface Answer {
	note: string;
	key: string;
	choice: Choice;
}

/** The design keeps the last 10 runs. */
const KEEP_RUNS = 10;
/** Answers to one note within 500 ms of each other go in one batch. The design's choice: it hides the re-run time. */
const BATCH_MS = 500;
/**
 * Changes that write no note are saved at most once a second. run.json is written whole, so saving after every
 * note of a big folder would rewrite it hundreds of times. A write is saved at once, for its undo record.
 */
const SAVE_MS = 1000;
/**
 * How long `--decide` or a cached re-run may take before it is stopped. Neither calls the language model, so they
 * take seconds even on a long note. Two minutes leaves room for a slow Mac, and stops a hung prosefix before it
 * holds up every later answer (re-runs go one at a time).
 */
const RERUN_TIMEOUT_MS = 120_000;
/** The plugin's own reasons for a note's status. They are plain words already. */
export const CONFLICT = "Changed during the run. Run again.";
export const MISSING = "The note was moved or deleted during the run.";
export const RESTORED = "Restored.";
export const APPLY_FAILED = "Applying prosefix's results failed. Run again.";
export const QUESTIONS_CHANGED = "Some questions changed. Run again to see them.";
/**
 * What undoing or redoing one change did. "moved": the change's text isn't where the plugin left it, because the note
 * was edited there. "busy": answers to the note are still being applied.
 */
export type ChangeUndo = "undone" | "redone" | "moved" | "busy" | "conflict" | "missing" | "nothing";

/** What undoing a note did. "unforgotten": it was restored, but prosefix couldn't be told to forget its decisions. */
export type NoteUndo = "restored" | "unforgotten" | "conflict" | "nothing";
export const ANSWER_NOT_APPLIED = "prosefix didn't make the change you chose. Show details lists it; edit the note by hand.";

function plainError(e: unknown): NonNullable<Run["error"]> {
	if (e instanceof ProsefixError) return { message: PLAIN_MESSAGES[e.kind], details: e.details, kind: e.kind };
	const details = e instanceof Error ? (e.stack ?? e.message) : String(e);
	return { message: APPLY_FAILED, details };
}

/** Answers waiting to be sent for one note. Each keeps its question, to put back if sending fails. */
interface Batch {
	runId: string;
	path: string;
	/**
	 * Each answer with its question, the question's word and the note's text, taken when it was answered: a re-run
	 * replaces all three. The question's offsets point into that text.
	 */
	items: Array<{ answer: Answer; item: ReviewItem; word: string; text: string }>;
	timer: number | null;
}

/** Two runs may hold the same note, so a batch belongs to a run and a note. */
function batchKey(runId: string, path: string): string {
	return JSON.stringify([runId, path]);
}

/** Notes have no key, so a dismissed note is recognised by what it says and where. */
function sameNote(a: ReviewItem, b: ReviewItem): boolean {
	return a.pass === b.pass && a.check === b.check && a.message === b.message && a.line === b.line;
}

function newNote(path: string): NoteState {
	return {
		path, status: "unchanged", reason: "", changes: [], questions: [], notes: [], dismissed: [], text: "",
		written: null, editedSinceWrite: false, hasSnapshot: false, busy: false, pendingKeys: [],
	};
}

export class RunController {
	/** Newest first. */
	runs: Run[] = [];
	private listeners = new Set<() => void>();
	private aborts = new Map<string, AbortController>();
	private batches = new Map<string, Batch>();
	/** The re-run or restore in flight for each note, by batch key. Work on one note goes one at a time. */
	private inFlight = new Map<string, Promise<void>>();
	/** The last store write for each run. RunStore checks for a folder, then makes it, so writes go one at a time. */
	private saves = new Map<string, Promise<void>>();
	/** The notes changesIn has read, as the plugin last wrote them, by batch key (keepWritten). */
	private written = new Map<string, string>();
	/** The timer of each run's waiting save, by run id. */
	private dirty = new Map<string, { run: Run; timer: number }>();
	/**
	 * The last re-run's prosefix work. Re-runs call prosefix one at a time. prosefix's cache locks and merges, so
	 * this isn't needed for correctness. It keeps "Accept all without reviewing" on a big folder from starting
	 * prosefix for every note at once.
	 */
	private cacheWork: Promise<unknown> = Promise.resolve();
	private batchMs: number;
	private saveMs: number;
	private rerunTimeoutMs: number;
	/** Aborted by `destroy`. It stops re-runs in flight, and later calls do nothing. */
	private unload = new AbortController();
	private markReady: () => void = () => undefined;
	/**
	 * Resolves once `load` has read the saved runs, or failed to, or the controller is destroyed. Commands that read
	 * `runs` wait for it, so they don't answer from an empty list.
	 */
	readonly ready = new Promise<void>((resolve) => {
		this.markReady = resolve;
	});

	constructor(
		private deps: {
			io: NoteIO; store: RunStore; prosefix: () => Promise<Prosefix>; batchMs?: number; saveMs?: number; rerunTimeoutMs?: number;
		},
	) {
		this.batchMs = deps.batchMs ?? BATCH_MS;
		this.saveMs = deps.saveMs ?? SAVE_MS;
		this.rerunTimeoutMs = deps.rerunTimeoutMs ?? RERUN_TIMEOUT_MS;
	}

	on(event: "change", cb: () => void): () => void {
		this.listeners.add(cb);
		return () => this.off(event, cb);
	}

	off(_event: "change", cb: () => void): void {
		this.listeners.delete(cb);
	}

	/**
	 * For the plugin's unload: stops runs and re-runs, drops unsent answers, and makes later calls do nothing.
	 * Waiting saves are written first. Nothing is saved after unload, so a reloaded plugin's files are never
	 * overwritten.
	 */
	destroy(): void {
		for (const { run } of [...this.dirty.values()]) {
			// A run pruned meanwhile isn't saved, which would bring its folder back.
			if (this.runs.includes(run)) this.saveRun(run).catch(() => undefined);
		}
		this.unload.abort();
		this.markReady();
		for (const batch of this.batches.values()) if (batch.timer) window.clearTimeout(batch.timer);
		this.batches.clear();
		for (const abort of this.aborts.values()) abort.abort();
	}

	private emit(): void {
		for (const cb of [...this.listeners]) cb();
	}

	/** Adds the saved runs. A run started while they load stays. `ready` resolves when it ends, even on failure. */
	async load(): Promise<void> {
		try {
			const saved = await this.deps.store.loadRuns();
			const ids = new Set(this.runs.map((r) => r.id));
			this.runs = [...this.runs, ...saved.filter((r) => !ids.has(r.id))].slice(0, KEEP_RUNS);
			this.emit();
		} finally {
			this.markReady();
		}
	}

	private find(runId: string, path?: string): { run?: Run; note?: NoteState } {
		const run = this.runs.find((r) => r.id === runId);
		return { run, note: path === undefined ? undefined : run?.notes.find((n) => n.path === path) };
	}

	private persist(runId: string, write: () => Promise<void>): Promise<void> {
		const next = (this.saves.get(runId) ?? Promise.resolve()).then(write);
		this.saves.set(runId, next.catch(() => undefined));
		return next;
	}

	/** Saves the run now. A waiting save is then not needed. After unload it saves nothing. */
	private saveRun(run: Run): Promise<void> {
		const waiting = this.dirty.get(run.id);
		if (waiting) window.clearTimeout(waiting.timer);
		this.dirty.delete(run.id);
		if (this.unload.signal.aborted) return Promise.resolve();
		return this.persist(run.id, () => this.deps.store.saveRun(run));
	}

	/**
	 * Saves the run within `saveMs`, together with any other change in that time. A run pruned meanwhile isn't saved,
	 * which would bring its folder back.
	 */
	private saveSoon(run: Run): void {
		if (this.dirty.has(run.id) || this.unload.signal.aborted) return;
		const timer = window.setTimeout(() => {
			this.dirty.delete(run.id);
			// A failed save is retried with the run's next save.
			if (this.runs.includes(run)) this.saveRun(run).catch(() => undefined);
		}, this.saveMs);
		this.dirty.set(run.id, { run, timer });
	}

	/** A note open in an editor runs on stdin with the editor's text, so unsaved edits count. */
	private target(path: string, stdinText: string | null): { paths: string[] } | { stdinFilename: string } {
		const full = this.deps.io.fullPath(path);
		return stdinText === null ? { paths: [full] } : { stdinFilename: full };
	}

	/** Resolves when the run ends. The panel follows its progress through "change". */
	async start(target: { path: string; isFolder: boolean }, options: RunOptions): Promise<Run> {
		const { io, store } = this.deps;
		const run: Run = {
			id: newRunId(), scope: target.path, isFolder: target.isFolder, started: Date.now(), options,
			state: "running", total: target.isFolder ? io.listNotes(target.path).length : 1, done: 0, notes: [],
			skipped: [], hasModel: false, error: null,
		};
		if (this.unload.signal.aborted) return { ...run, state: "cancelled" };
		this.runs.unshift(run);
		const abort = new AbortController();
		this.aborts.set(run.id, abort);
		this.emit();

		// Lines arrive faster than notes are written, so they are applied one after another. A failure stops prosefix,
		// skips the lines after it, and is the run's error.
		let applying = Promise.resolve();
		const failures: unknown[] = [];
		let hasEndpoint = false;
		try {
			const prosefix = await this.deps.prosefix();
			const stdinText = target.isFolder ? null : io.openEditorText(target.path);
			const summary = await prosefix.run(
				runArgs(options, this.target(target.path, stdinText)),
				(line) => {
					applying = applying
						.then(() => (failures.length === 0 ? this.applyLine(run, line, stdinText) : undefined))
						.catch((e: unknown) => {
							failures.push(e);
							abort.abort();
						});
				},
				{ stdin: stdinText ?? undefined, signal: abort.signal },
			);
			await applying;
			if (failures.length > 0) throw failures[0];
			run.skipped = summary.skipped;
			hasEndpoint = summary.endpoint !== null;
			run.modelError = summary.endpoint?.error ?? null;
			run.state = "done";
		} catch (e) {
			await applying;
			const cause = failures[0] ?? e;
			if (cause instanceof ProsefixError && cause.kind === "cancelled") {
				run.state = "cancelled";
			} else {
				run.state = "failed";
				run.error = plainError(cause);
			}
		} finally {
			this.aborts.delete(run.id);
		}
		run.hasModel = hasEndpoint || openQuestions(run).some(({ item }) => item.suggestion != null);
		this.runs.splice(KEEP_RUNS);
		try {
			await this.saveRun(run);
			await store.prune(KEEP_RUNS, this.runs.map((r) => r.id));
		} finally {
			this.emit();
		}
		return run;
	}

	cancel(runId: string): void {
		this.aborts.get(runId)?.abort();
	}

	private async applyLine(run: Run, line: FileLine, stdinText: string | null): Promise<void> {
		const path = this.deps.io.vaultPath(line.path);
		if (path !== null) {
			let note = run.notes.find((n) => n.path === path);
			if (!note) {
				note = newNote(path);
				run.notes.push(note);
			}
			const written = note.written;
			await this.applyTo(run, note, line, stdinText, null);
			run.done++;
			if (note.written !== written) await this.saveRun(run);
			else this.saveSoon(run);
		} else {
			run.done++;
			this.saveSoon(run);
		}
		this.emit();
	}

	/**
	 * Applies a file line to a note: writes a changed note and takes its questions and notes. On a re-run the new
	 * changes add to the old ones; `rerun` then holds the text prosefix re-ran on, if the plugin read it.
	 */
	private async applyTo(
		run: Run, note: NoteState, line: FileLine, stdinText: string | null, rerun: { input: string | null } | null,
	): Promise<void> {
		delete note.details;
		if (line.status === "error" || line.status === "skipped") {
			Object.assign(note, { status: line.status, reason: line.reason, questions: [], notes: [], dismissed: [], text: "" });
			return;
		}
		if (line.output === undefined || line.input_sha256 === undefined) {
			throw new ProsefixError("bad-output", "A file line has no output.", JSON.stringify(line));
		}
		if (line.status === "changed") {
			const { store } = this.deps;
			const before = rerun && note.changes.some((c) => c.place) ? await store.readWritten(run.id, note.path) : null;
			const written = await this.write(run, note, line.output, line.input_sha256, stdinText);
			if (written === null) return;
			this.placeChanges(note, line, written, rerun && { ...rerun, before });
			await this.keepWritten(run, note, written);
		}
		// A note the plugin has written stays changed, even when a re-run changes nothing more.
		note.status = note.written === null ? line.status : "changed";
		note.reason = line.reason;

		const review = line.review ?? [];
		// A question answered after the batch went out is still pending, so it must not come back.
		note.questions = review.filter((r) => isQuestion(r) && !note.pendingKeys.includes(r.key ?? ""));
		// Only questions read the text, for their words and sentence. run.json holds every note, so the text is kept only
		// while the note has questions, open or waiting to be sent (a failed send puts them back).
		note.text = note.questions.length > 0 || note.pendingKeys.length > 0 ? line.output : "";
		const dismissed = note.dismissed.flatMap((i) => note.notes[i] ?? []);
		note.notes = review.filter((r) => !isQuestion(r)).map((r) => placeFlag(line.output ?? "", r));
		note.dismissed = note.notes.flatMap((n, i) => (dismissed.some((d) => sameNote(d, n)) ? [i] : []));
	}

	/**
	 * Takes the file line's changes into the note, with their places in `written`, the note as the plugin just wrote
	 * it. On a re-run the earlier changes move from `before`, the note as the plugin wrote it before, through `input`,
	 * the text prosefix re-ran on, to the output. A change the user edited, or the re-run rewrote, loses its place.
	 */
	private placeChanges(
		note: NoteState, line: FileLine, written: string, rerun: { input: string | null; before: string | null } | null,
	): void {
		const output = line.output ?? "";
		const added: AppliedChange[] = appliedOnly(line.changes ?? []).map((c) => ({ ...c }));
		if (rerun) {
			const { input, before } = rerun;
			const known = before !== null && input !== null && sha256(input) === line.input_sha256;
			setPlaces(note.changes, note.changes.map((c) => {
				if (!c.place) return c.place;
				const inInput = known ? carry(before, input, c.place) : null;
				const inOutput = inInput && throughChanges(inInput, added);
				return inOutput && carry(output, written, inOutput);
			}), written);
		}
		setPlaces(added, outputPlaces(added, output).map((p) => p && carry(output, written, p)), written);
		note.changes = rerun ? [...note.changes, ...added] : added;
	}

	/**
	 * Saves a snapshot of what prosefix read, unless the note has one, then writes `output` if the note still hashes
	 * to `expectedSha`. Returns the text the note then holds, or null when it didn't write; the note is then marked.
	 */
	private async write(
		run: Run, note: NoteState, output: string, expectedSha: string, stdinText: string | null,
	): Promise<string | null> {
		const { io, store } = this.deps;
		const drop = (status: "conflict" | "error", reason: string): null => {
			Object.assign(note, { status, reason, questions: [], notes: [], dismissed: [], text: "" });
			return null;
		};
		if (!note.hasSnapshot) {
			const read = stdinText ?? (await io.read(note.path).catch(() => null));
			if (read === null) return drop("error", MISSING);
			// Other text than prosefix read means the note changed since, and would be a wrong snapshot.
			if (sha256(read) !== expectedSha) return drop("conflict", CONFLICT);
			await this.persist(run.id, () => store.saveSnapshot(run.id, note.path, read));
			note.hasSnapshot = true;
		}
		const result = await io.write(note.path, expectedSha, output);
		if (result === "conflict") return drop("conflict", CONFLICT);
		if (result === "missing") return drop("error", MISSING);
		// An editor turns "\r\n" into "\n", so what the note holds is the editor's text when it is open.
		const written = io.openEditorText(note.path) ?? output;
		note.written = sha256(written);
		return written;
	}

	/**
	 * Saves the note as the plugin wrote it, where its changes' places point. A copy changesIn has read is kept in
	 * memory up to date; others stay on disk only, since a folder run may write thousands of notes.
	 */
	private async keepWritten(run: Run, note: NoteState, written: string): Promise<void> {
		const k = batchKey(run.id, note.path);
		if (this.written.has(k)) this.written.set(k, written);
		await this.persist(run.id, () => this.deps.store.saveWritten(run.id, note.path, written));
	}

	/** The note as the plugin last wrote it, from memory or the run store. Null when the plugin hasn't written it. */
	private async writtenText(run: Run, note: NoteState): Promise<string | null> {
		if (note.written === null) return null;
		const k = batchKey(run.id, note.path);
		// A copy being saved is read once it is on disk.
		if (!this.written.has(k)) await this.saves.get(run.id);
		const known = this.written.get(k) ?? (await this.deps.store.readWritten(run.id, note.path));
		if (known === null) return null;
		this.written.set(k, known);
		return known;
	}

	/**
	 * Where the note's changes are in `text`, the note as it is now (an editor's text, say). A change is left out when
	 * it has no place, or an edit since touched it (carry). For marking changes and showing one in the note.
	 */
	async changesIn(runId: string, notePath: string, text: string): Promise<Array<{ change: AppliedChange; span: Span }>> {
		const { run, note } = this.find(runId, notePath);
		if (!run || !note || note.changes.length === 0) return [];
		const written = await this.writtenText(run, note);
		if (written === null) return [];
		return note.changes.flatMap((change) => {
			const span = change.place ? carry(written, text, change.place) : null;
			return span && holds(text, span, change) ? [{ change, span }] : [];
		});
	}

	/**
	 * Where the note's open flags are in `text`, the note as it is now, with their indexes in `notes`. A flag is left
	 * out when its words aren't there any more. For marking flags and showing one in the note.
	 */
	flagsIn(runId: string, notePath: string, text: string): Array<{ flag: Flag; index: number; span: Span }> {
		const { note } = this.find(runId, notePath);
		if (!note) return [];
		const editor = editorLineEnds(text);
		return note.notes.flatMap((flag, index) => {
			if (note.dismissed.includes(index)) return [];
			const span = findFlag(editor, flag);
			return span ? [{ flag, index, span }] : [];
		});
	}

	/** The settings a run with these options would use on the note or folder, from prosefix, without running. */
	async settingsFor(path: string, options: RunOptions): Promise<SettingsReport> {
		const prosefix = await this.deps.prosefix();
		return prosefix.settings(settingsArgs(options, [this.deps.io.fullPath(path)]));
	}

	/** Hides the marks of these changes and flags in the note, or with `hidden` false, shows them again. They stay listed. */
	hideMarks(runId: string, notePath: string, changes: AppliedChange[], flags: Flag[] = [], hidden = true): void {
		const { run, note } = this.find(runId, notePath);
		if (!run || !note) return;
		const known = new Set<AppliedChange | Flag>([...note.changes, ...note.notes]);
		for (const item of [...changes, ...flags]) {
			if (!known.has(item)) continue;
			if (hidden) item.hidden = true;
			else delete item.hidden;
		}
		this.saveSoon(run);
		this.emit();
	}

	/** Takes the question off the note at once and sends it with the note's next batch. */
	answer(runId: string, a: Answer): void {
		const { run, note } = this.find(runId, a.note);
		if (!run || !note || this.unload.signal.aborted) return;
		const k = batchKey(runId, a.note);
		const batch = this.batches.get(k);
		const index = note.questions.findIndex((q) => q.key === a.key);
		const item = note.questions[index];
		if (item) {
			note.questions.splice(index, 1);
			note.pendingKeys.push(a.key);
			const word = note.text.slice(item.start, item.end);
			const items = [...(batch?.items ?? []), { answer: a, item, word, text: note.text }];
			this.batches.set(k, { runId, path: a.note, items, timer: batch?.timer ?? null });
		} else {
			// A second answer to a question that hasn't been sent yet replaces the first.
			const queued = batch?.items.find((p) => p.answer.key === a.key);
			if (!queued) return;
			queued.answer = a;
		}
		this.schedule(k);
		this.emit();
	}

	/** Sends the batch `batchMs` after the last answer. While the note is busy, the batch waits for it instead. */
	private schedule(k: string): void {
		const batch = this.batches.get(k);
		if (!batch) return;
		if (batch.timer) window.clearTimeout(batch.timer);
		batch.timer = this.inFlight.has(k) ? null : window.setTimeout(() => this.send(k), this.batchMs);
	}

	private send(k: string): void {
		const batch = this.batches.get(k);
		if (!batch || this.inFlight.has(k) || this.unload.signal.aborted) return;
		if (batch.timer) window.clearTimeout(batch.timer);
		this.batches.delete(k);
		void this.exclusive(k, () => this.reRun(batch));
	}

	/**
	 * Runs `work` once nothing else is in flight for the note, then sends any answers that waited. With nothing in
	 * flight it registers `work` before returning, so `flush` sees it.
	 */
	private async exclusive<T>(k: string, work: () => Promise<T>): Promise<T> {
		for (let busy = this.inFlight.get(k); busy; busy = this.inFlight.get(k)) await busy;
		const result = work();
		const settled = result.then(() => undefined, () => undefined);
		this.inFlight.set(k, settled.finally(() => {
			this.inFlight.delete(k);
			this.send(k);
		}));
		return result;
	}

	/** Sends the answers to `--decide`, then re-runs the note from the cache and writes the result. Never rejects. */
	private async reRun(batch: Batch): Promise<void> {
		const { run, note } = this.find(batch.runId, batch.path);
		if (!run || !note) return;
		const { io } = this.deps;
		const keys = batch.items.map((p) => p.answer.key);
		const unpend = (): void => {
			note.pendingKeys = note.pendingKeys.filter((k) => !keys.includes(k));
		};
		// The note changed under an earlier re-run. Its questions are gone, and a re-run would write over the user's text.
		if (note.status === "conflict") {
			unpend();
			this.emit();
			return;
		}
		const written = note.written;
		note.busy = true;
		this.emit();
		try {
			const work = this.cacheWork.then(async () => {
				const prosefix = await this.deps.prosefix();
				const full = io.fullPath(note.path);
				const stdinText = io.openEditorText(note.path);
				const file = stdinText === null ? await io.read(note.path).catch(() => null) : null;
				// prosefix places an answer by its offsets in the text it re-runs on: the editor's text when the note is
				// open, or else the file. Either may differ from the question's text in "\r\n" against "\n". The offset
				// goes to editor positions, then into that text, past each "\r\n" in it.
				const input = stdinText ?? file;
				const place = (text: string, offset: number | undefined): number | undefined => {
					if (offset === undefined) return undefined;
					const position = editorOffset(text, offset);
					return input?.includes("\r\n") ? fileOffset(input, position) : position;
				};
				const placed = batch.items.map(({ item, text }) => ({ start: place(text, item.start), end: place(text, item.end) }));
				await prosefix.decide(batch.items.map(({ answer, item, word }, i) => ({
					path: full, key: answer.key, choice: answer.choice, word, options: item.options, ...placed[i],
				})), { timeoutMs: this.rerunTimeoutMs });
				// The answers are the run's decisions now: undoing the note or the run forgets them.
				note.answered = [...new Set([...(note.answered ?? []), ...keys])];
				const lines: FileLine[] = [];
				await prosefix.run(
					runArgs(run.options, this.target(note.path, stdinText), "cached"),
					(line) => lines.push(line),
					{ stdin: stdinText ?? undefined, signal: this.unload.signal, timeoutMs: this.rerunTimeoutMs },
				);
				return { line: lines[0], stdinText, placed, input };
			});
			this.cacheWork = work.catch(() => undefined);
			const { line, stdinText, placed, input } = await work;
			if (!line) throw new ProsefixError("bad-output", "The re-run returned no file line.");
			unpend();
			await this.checkEdited(note, line, stdinText);
			await this.applyTo(run, note, line, stdinText, { input });
			this.checkApplied(note, batch, line, placed, input);
		} catch (e) {
			// The answers weren't applied. Their questions come back, with the reason on the note. A re-run since they
			// were answered may have moved their words; such a question is dropped, as its next answer would send the
			// wrong word.
			unpend();
			const back = batch.items.filter(({ item, word }) =>
				item.start === undefined || item.end === undefined || note.text.slice(item.start, item.end) === word);
			note.questions = [...note.questions, ...back.map((p) => p.item)]
				.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
			const { message, details } = plainError(e);
			note.status = "error";
			note.reason = back.length < batch.items.length ? QUESTIONS_CHANGED : message;
			note.details = details;
		} finally {
			note.busy = false;
			// A failed save is retried with the run's next save.
			if (note.written !== written) await this.saveRun(run).catch(() => undefined);
			else this.saveSoon(run);
			this.emit();
		}
	}

	/**
	 * Marks the note edited when the re-run read other text than the plugin last wrote. An editor holds a CRLF note
	 * with "\n" line endings, so the rule is the write's (editorHolds): the editor's text, or the file's text when the
	 * editor shows exactly it. When the editor holds what the plugin wrote, `written` becomes the editor's hash.
	 */
	private async checkEdited(note: NoteState, line: FileLine, stdinText: string | null): Promise<void> {
		const read = line.input_sha256;
		if (note.written === null || read === undefined || read === note.written) return;
		if (stdinText !== null && sha256(stdinText) === read) {
			const file = await this.deps.io.read(note.path).catch(() => null);
			if (editorHolds(stdinText, note.written, file)) {
				note.written = read;
				return;
			}
		}
		note.editedSinceWrite = true;
	}

	/**
	 * An answer that differs from its word must change the note. The note says so when prosefix dropped such answers
	 * rather than look settled. It judges by what the contract guarantees, not by `decided_by`, which prosefix loses
	 * when it merges an answer with a later change in the same place:
	 * - prosefix's output is settled, so a cached re-run of the plugin's own text changes it only through answers. A
	 *   re-run that changed nothing dropped every answer that changes the text.
	 * - An answer whose question comes back open was dropped: the same key, or a question with the same word and
	 *   options at the answer's place in the output (answeredPlace). Another question on the same words elsewhere
	 *   doesn't count.
	 * The details list only the dropped answers. `placed` holds each answer's offsets in `input`, the text prosefix
	 * re-ran on. An answer whose word isn't at those offsets has no place, as in prosefix.
	 */
	private checkApplied(
		note: NoteState, batch: Batch, line: FileLine, placed: Array<{ start?: number; end?: number }>, input: string | null,
	): void {
		if (note.status === "conflict" || note.status === "error") return;
		const choiceText = (choice: Choice): string => (typeof choice === "string" ? choice : choice.text);
		const wanted = batch.items.filter(({ answer, word }) => {
			const choice = choiceText(answer.choice);
			return choice !== KEEP && choice !== word;
		});
		const reopened = (i: number): boolean => {
			const { answer, item, word } = batch.items[i] ?? {};
			const { start, end } = placed[i] ?? {};
			const known = start !== undefined && end !== undefined && input?.slice(start, end) === word;
			const place = known ? answeredPlace(start, end, line.changes ?? []) : null;
			return note.questions.some((q) => q.key === answer?.key || (place !== null && q.start !== undefined &&
				q.end !== undefined && q.start < place.end && place.start < q.end &&
				JSON.stringify(q.options) === JSON.stringify(item?.options) && note.text.slice(q.start, q.end) === word));
		};
		const dropped = wanted.filter((p) => line.status !== "changed" || reopened(batch.items.indexOf(p)));
		if (dropped.length === 0) return;
		note.status = "error";
		note.reason = ANSWER_NOT_APPLIED;
		note.details = dropped.map(({ answer, word }) => `${word} \u2192 ${choiceText(answer.choice)}`).join("\n");
	}

	/** Sends every open question that has a suggestion. Questions without one stay open. */
	acceptSuggestions(runId: string): { sent: number; withoutSuggestion: number } {
		const { run } = this.find(runId);
		if (!run) return { sent: 0, withoutSuggestion: 0 };
		let sent = 0;
		for (const { note, item } of openQuestions(run)) {
			if (item.suggestion == null || !item.key) continue;
			this.answer(runId, { note: note.path, key: item.key, choice: item.suggestion });
			sent++;
		}
		return { sent, withoutSuggestion: openQuestions(run).length };
	}

	dismissNote(runId: string, notePath: string, index: number): void {
		const { run, note } = this.find(runId, notePath);
		if (!run || !note?.notes[index] || note.dismissed.includes(index)) return;
		note.dismissed.push(index);
		this.saveSoon(run);
		this.emit();
	}

	/**
	 * Settles everything about `word` once it is in the dictionary. Spelling changes from it are undone in each note's
	 * newest run, the only run whose changes are still in the note. Its spelling flags are dismissed and its spelling
	 * questions answered Keep, in every run. Later runs don't raise them, since prosefix reads the same list. Returns
	 * what happened to each change.
	 */
	async settleWord(word: string): Promise<ChangeUndo[]> {
		const undo: Array<{ runId: string; path: string; change: AppliedChange }> = [];
		const seen = new Set<string>();
		for (const run of this.runs) {
			for (const note of run.notes) {
				if (seen.has(note.path)) continue;
				seen.add(note.path);
				for (const change of note.changes) {
					if (!change.undone && dictionaryWord(change, change.before) === word) undo.push({ runId: run.id, path: note.path, change });
				}
			}
		}
		for (const run of this.runs) {
			let dismissed = false;
			for (const note of run.notes) {
				note.notes.forEach((flag, index) => {
					if (note.dismissed.includes(index) || dictionaryWord(flag, flag.quote) !== word) return;
					note.dismissed.push(index);
					dismissed = true;
				});
				for (const q of [...note.questions]) {
					const words = q.start !== undefined && q.end !== undefined ? note.text.slice(q.start, q.end) : undefined;
					if (q.key && dictionaryWord(q, words) === word) this.answer(run.id, { note: note.path, key: q.key, choice: KEEP });
				}
			}
			if (dismissed) this.saveSoon(run);
		}
		this.emit();
		const results: ChangeUndo[] = [];
		for (const { runId, path, change } of undo) results.push(await this.undoChange(runId, path, change));
		return results;
	}

	/** Sends pending batches now and waits until no re-run is in flight. For tests. */
	async flush(): Promise<void> {
		while (this.batches.size > 0 || this.inFlight.size > 0) {
			for (const k of [...this.batches.keys()]) this.send(k);
			await Promise.all(this.inFlight.values());
		}
	}

	/** Restores every note the run wrote. A note edited since is a conflict, unless its path is in `force`. */
	/**
	 * Restores every note the run wrote, and tells prosefix to forget the decisions made in the run for those notes.
	 * A note edited since is a conflict, unless its path is in `force`. `forgotten` is false when prosefix couldn't
	 * be told.
	 */
	async undoRun(
		runId: string, force: string[] = [],
	): Promise<{ restored: string[]; conflicts: string[]; forgotten: boolean }> {
		const restored: string[] = [];
		const conflicts: string[] = [];
		const forget: Forget[] = [];
		const { run } = this.find(runId);
		if (!run) return { restored, conflicts, forgotten: true };
		for (const note of run.notes) {
			const result = await this.restore(run, note, force.includes(note.path), forget);
			if (result === "restored") restored.push(note.path);
			if (result === "conflict") conflicts.push(note.path);
		}
		const forgotten = await this.forget(forget);
		await this.saveRun(run);
		this.emit();
		return { restored, conflicts, forgotten };
	}

	/** Restores the note, and tells prosefix to forget the decisions made in the run for it. */
	async undoNote(runId: string, notePath: string, force = false): Promise<NoteUndo> {
		const { run, note } = this.find(runId, notePath);
		if (!run || !note) return "nothing";
		const forget: Forget[] = [];
		const result = await this.restore(run, note, force, forget);
		const forgotten = await this.forget(forget);
		await this.saveRun(run);
		this.emit();
		return result === "restored" && !forgotten ? "unforgotten" : result;
	}

	/**
	 * Sends the forgets to prosefix, after any prosefix work in flight. False when prosefix couldn't take them: it
	 * failed, or couldn't be found.
	 */
	private async forget(decisions: Forget[]): Promise<boolean> {
		if (decisions.length === 0) return true;
		const work = this.cacheWork.then(async () => {
			const prosefix = await this.deps.prosefix();
			await prosefix.decide(decisions, { timeoutMs: this.rerunTimeoutMs });
		});
		this.cacheWork = work.catch(() => undefined);
		return work.then(() => true, () => false);
	}

	/**
	 * Writes the snapshot back if the note still equals what the plugin wrote and has no edits a re-run wrote over,
	 * or whatever it holds when `force`. The note's decisions (its answers and its changes' keeps) go into `forget`.
	 * It waits for a re-run in flight, and drops answers not yet sent, which would apply to the restored text.
	 */
	private restore(run: Run, note: NoteState, force: boolean, forget: Forget[]): Promise<"restored" | "conflict" | "nothing"> {
		if (!note.hasSnapshot || note.written === null) return Promise.resolve("nothing");
		const { io, store } = this.deps;
		const k = batchKey(run.id, note.path);
		return this.exclusive(k, async () => {
			const snapshot = await store.readSnapshot(run.id, note.path);
			if (snapshot === null || note.written === null) return "nothing";
			if (note.editedSinceWrite && !force) return "conflict";
			let expected = note.written;
			if (force) {
				const current = io.openEditorText(note.path) ?? (await io.read(note.path).catch(() => null));
				if (current === null) return "nothing";
				expected = sha256(current);
			}
			const result = await io.write(note.path, expected, snapshot);
			if (result !== "written") return result === "conflict" ? "conflict" : "nothing";
			const batch = this.batches.get(k);
			if (batch?.timer) window.clearTimeout(batch.timer);
			this.batches.delete(k);
			const path = io.fullPath(note.path);
			const keys = [...(note.answered ?? []), ...note.changes.flatMap((c) => (c.keep ? [c.keep] : []))];
			forget.push(...keys.map((key) => ({ path, forget: key })));
			markRestored(note);
			return "restored";
		});
	}

	/**
	 * Undoes one change in the note and leaves the others. The change is found by its place (places.ts): it is undone
	 * only when the note holds its `after` text there, carried across any edits since the plugin last wrote the note.
	 * The change stays listed as undone, and prosefix keeps its text so later runs don't make it again.
	 * Answers waiting for the note go first, since they were given on the text as it is.
	 */
	undoChange(runId: string, notePath: string, change: AppliedChange): Promise<ChangeUndo> {
		return this.flip(runId, notePath, change, true);
	}

	/** Makes an undone change again, the same way, and tells prosefix to forget its keep. */
	redoChange(runId: string, notePath: string, change: AppliedChange): Promise<ChangeUndo> {
		return this.flip(runId, notePath, change, false);
	}

	/**
	 * Undoes every change in the run alike to `change` (model.ts), or redoes them when it is undone. Each is flipped as
	 * undoChange or redoChange flips it alone, so one whose text has moved is left. Returns what happened to each.
	 */
	async flipAlike(runId: string, change: AppliedChange): Promise<ChangeUndo[]> {
		const { run } = this.find(runId);
		if (!run) return [];
		const undo = !(change.undone ?? false);
		const results: ChangeUndo[] = [];
		for (const { note, change: c } of alikeIn(run, change)) results.push(await this.flip(run.id, note.path, c, undo));
		return results;
	}

	private async flip(runId: string, notePath: string, change: AppliedChange, undo: boolean): Promise<ChangeUndo> {
		const { run, note } = this.find(runId, notePath);
		if (!run || !note || this.unload.signal.aborted) return "nothing";
		const k = batchKey(run.id, note.path);
		this.send(k);
		const result = await this.exclusive(k, () =>
			(change.undone ?? false) === undo ? Promise.resolve<ChangeUndo>("nothing") : this.flipIn(run, note, change));
		if (result === "undone" || result === "redone") await this.saveRun(run);
		this.emit();
		return result;
	}

	private async flipIn(run: Run, note: NoteState, change: AppliedChange): Promise<ChangeUndo> {
		const { io, store } = this.deps;
		const index = note.changes.indexOf(change);
		if (index < 0 || note.written === null) return "nothing";
		// An answer given meanwhile points into the text as it is, which the flip would move.
		if (this.batches.has(batchKey(run.id, note.path)) || note.pendingKeys.length > 0) return "busy";
		const current = io.openEditorText(note.path) ?? (await io.read(note.path).catch(() => null));
		if (current === null) return "missing";
		const before = await store.readWritten(run.id, note.path);
		const flipped = before === null ? null : flipOne(before, current, note.changes, index);
		if (before === null || flipped === null) return "moved";
		const result = await io.write(note.path, sha256(current), flipped.text);
		if (result !== "written") return result;
		const written = io.openEditorText(note.path) ?? flipped.text;
		change.undone = !change.undone;
		setPlaces(note.changes, flipped.places.map((p) => p && carry(flipped.text, written, p)), written);
		// Flags move with the text, and one around the change takes its new words.
		const at = { start: editorOffset(current, flipped.at.start), end: editorOffset(current, flipped.at.end) };
		const [from, to] = [editorLineEnds(current), editorLineEnds(flipped.text)];
		for (const flag of note.notes) moveFlag(flag, from, to, at, editorLineEnds(shown(change)).length);
		// Open questions move with the text. One whose words the flip or an edit since touched is dropped.
		if (note.text !== "") {
			const text = note.text;
			const length = shown(change).length;
			note.questions = note.questions.flatMap((q) => {
				if (q.start === undefined || q.end === undefined) return [q];
				const here = carry(text, current, { start: q.start, end: q.end });
				const moved = here && shiftPast(here, flipped.at, length);
				return moved ? [{ ...q, ...moved }] : [];
			});
			note.text = flipped.text;
		}
		// The note held edits of the user's, which Undo this note must not write over unasked.
		if (editorLineEnds(current) !== editorLineEnds(before)) note.editedSinceWrite = true;
		note.written = sha256(written);
		await this.keepWritten(run, note, written);
		if (change.undone) await this.keepText(note, change, written);
		else if (change.keep && (await this.forget([{ path: io.fullPath(note.path), forget: change.keep }]))) delete change.keep;
		return change.undone ? "undone" : "redone";
	}

	/**
	 * Asks prosefix to keep an undone change's text, so later runs don't make the change again. prosefix reads the
	 * note from disk, so a note open in an editor is saved first. Without a keep, the change stays undone in the note,
	 * and Review all says prosefix may make it again.
	 */
	private async keepText(note: NoteState, change: AppliedChange, written: string): Promise<void> {
		const { io } = this.deps;
		const work = this.cacheWork.then(async () => {
			await io.save(note.path);
			const file = await io.read(note.path);
			const span = change.place ? carry(written, file, change.place) : null;
			if (!span || file.slice(span.start, span.end) !== change.before) return undefined;
			const prosefix = await this.deps.prosefix();
			const { check, before, after } = change;
			const reply = await prosefix.decide(
				[{ path: io.fullPath(note.path), keep: { check, before, after, start: span.start, end: span.end } }],
				{ timeoutMs: this.rerunTimeoutMs },
			);
			return reply.keys?.[0];
		});
		this.cacheWork = work.catch(() => undefined);
		const key = await work.catch(() => undefined);
		if (key) change.keep = key;
	}
}

/** The note's state once its text is as it was before the run. */
function markRestored(note: NoteState): void {
	Object.assign(note, {
		status: "unchanged", reason: RESTORED, text: "", written: null, editedSinceWrite: false, changes: [],
		questions: [], notes: [], dismissed: [], pendingKeys: [], answered: [],
	});
	delete note.details;
}
