// The data a run keeps. It is saved as JSON, so it holds only plain values.
import type { RunOptions } from "../prosefix/args";
import type { Change, ReviewItem, Skipped } from "../prosefix/contract";

export type NoteStatus = "changed" | "unchanged" | "skipped" | "error" | "conflict";

export interface NoteState {
	/** The vault path. */
	path: string;
	status: NoteStatus;
	reason: string;
	changes: Change[];
	questions: ReviewItem[];
	notes: ReviewItem[];
	/** Indexes into `notes`. */
	dismissed: number[];
	/** The note as last written or read. */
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
	error: { message: string; details: string } | null;
}

export function appliedCount(run: Run): number {
	return run.notes.reduce((sum, n) => sum + n.changes.length, 0);
}

export function openQuestions(run: Run): Array<{ note: NoteState; item: ReviewItem }> {
	return run.notes.flatMap((note) => note.questions.map((item) => ({ note, item })));
}
