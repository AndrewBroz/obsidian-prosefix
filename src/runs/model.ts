// The data a run keeps. It is saved as JSON, so it holds only plain values.
import type { RunOptions } from "../prosefix/args";
import type { ProsefixErrorKind } from "../prosefix/cli";
import type { Change, ReviewItem, Skipped } from "../prosefix/contract";

/** A span of text, as UTF-16 offsets. */
export interface Span {
	start: number;
	end: number;
}

/** A change the plugin applied to a note, with where it is now (see places.ts). */
export interface AppliedChange extends Change {
	/**
	 * Where the change's text is in the note as the plugin last wrote it: its `after`, or its `before` once undone.
	 * Null once the plugin can't tell: a
	 * re-run rewrote that text, or the user had edited it before one. Runs saved before per-change undo have none.
	 */
	place?: Span | null;
	/** For a change that says little alone (places.ts), the text just before and after it, so its row reads among its words. */
	lead?: string;
	trail?: string;
	/** True once the user hid the change's mark in the note. */
	hidden?: boolean;
	/** True once the user undid the change. It stays listed, with `place` on its `before` text, so it can be redone. */
	undone?: boolean;
	/**
	 * The key prosefix gave the keep that stops later runs making the change again (prosefix 0.4.0). Missing while
	 * the change is applied, or when prosefix couldn't record the keep.
	 */
	keep?: string;
}

export type NoteStatus = "changed" | "unchanged" | "skipped" | "error" | "conflict";

/**
 * Something prosefix flagged and didn't change, with where it is (flags.ts). `place` is the span of `quote` in the
 * note as prosefix flagged it, or as the plugin last moved it. Runs saved before have neither.
 */
export interface Flag extends ReviewItem {
	place?: Span;
	quote?: string;
	/** Up to 30 characters before `quote`, which tell it apart from the same words elsewhere. */
	lead?: string;
	/** True once the user hid its mark. It stays listed in the panel. */
	hidden?: boolean;
}

export interface NoteState {
	/** The vault path. */
	path: string;
	status: NoteStatus;
	reason: string;
	/** What went wrong in a failed re-run, for "Show details" under its reason. */
	details?: string;
	/** The changes in the note, without the ones a merged change supersedes (appliedOnly). */
	changes: AppliedChange[];
	/**
	 * The keys of the answers given to this note in this run. Undoing the note or the run tells prosefix to forget
	 * them, with the changes' keeps. Missing in runs saved before.
	 */
	answered?: string[];
	questions: ReviewItem[];
	/** The flags: review items without options, which prosefix raised without changing anything. */
	notes: Flag[];
	/** Indexes into `notes`. */
	dismissed: number[];
	/** The note as last written or read, while it has questions; empty otherwise. Questions' offsets point into it. */
	text: string;
	/** The sha256 of what the plugin last wrote. */
	written: string | null;
	/**
	 * True when a re-run found text other than what the plugin last wrote, so the user edited the note in between.
	 * Undo then reports a conflict, because `written` no longer tells the user's edits apart.
	 */
	editedSinceWrite: boolean;
	hasSnapshot: boolean;
	busy: boolean;
	pendingKeys: string[];
}

export interface Run {
	id: string;
	scope: string;
	isFolder: boolean;
	started: number;
	options: RunOptions;
	state: "running" | "done" | "cancelled" | "failed";
	total: number;
	done: number;
	notes: NoteState[];
	skipped: Skipped[];
	hasModel: boolean;
	/**
	 * The run's first model failure, from the summary's `endpoint.error`. Null when the model answered; missing in
	 * runs saved by plugin 0.1.0.
	 */
	modelError?: string | null;
	/** `kind` is the ProsefixError's, so the panel can tell a setup failure. Runs saved before it have none. */
	error: { message: string; details: string; kind?: ProsefixErrorKind } | null;
}

/** Whether two changes are alike: the same check made the same words into the same result, as "vs." into "v". */
export function alike(a: Change, b: Change): boolean {
	return a.check === b.check && a.before === b.before && a.after === b.after;
}

/** The changes in the run alike to `change` and undone or not as it is, `change` among them, with their notes. */
export function alikeIn(run: Run, change: AppliedChange): Array<{ note: NoteState; change: AppliedChange }> {
	const undone = change.undone ?? false;
	return run.notes.flatMap((note) => note.changes
		.filter((c) => alike(c, change) && (c.undone ?? false) === undone && c.place !== undefined)
		.map((c) => ({ note, change: c })));
}

export function appliedCount(run: Run): number {
	return run.notes.reduce((sum, n) => sum + n.changes.filter((c) => !c.undone).length, 0);
}

export function undoneCount(run: Run): number {
	return run.notes.reduce((sum, n) => sum + n.changes.filter((c) => c.undone).length, 0);
}

export function openQuestions(run: Run): Array<{ note: NoteState; item: ReviewItem }> {
	return run.notes.flatMap((note) => note.questions.map((item) => ({ note, item })));
}

/** The run "Accept all without reviewing" acts on: the newest with an open question that has a suggestion. */
export function lazyTarget(runs: Run[]): Run | undefined {
	return runs.find((run) => openQuestions(run).some(({ item }) => item.suggestion != null));
}

/** Why the language model didn't answer, or null. prosefix says so in the summary, which the run keeps. */
export function modelFailure(run: Run): string | null {
	return run.modelError ?? null;
}
