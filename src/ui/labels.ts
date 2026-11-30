// The names the panel, Review all and the run dialog give notes and runs, and counts in words.
import { RESTORED, type ChangeUndo } from "../runs/controller";
import { appliedCount, openQuestions, undoneCount, type AppliedChange, type Run } from "../runs/model";

/** The file name of a vault path. */
export function fileName(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

/** A note's path within the run's folder, or its file name for a run on one note. */
export function noteLabel(run: Run, path: string): string {
	if (!run.isFolder) return fileName(path);
	const prefix = run.scope === "/" ? "" : `${run.scope}/`;
	return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** "1 note", "1,350 changes". */
export function count(n: number, one: string, many: string): string {
	return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

/** What a run covered: "Drafts/, 38 notes", the vault's name for the whole vault, or the note's name. */
export function scopeLabel(run: Run, vaultName: string): string {
	if (!run.isFolder) return fileName(run.scope);
	return `${run.scope === "/" ? vaultName : run.scope}/, ${count(run.total, "note", "notes")}`;
}

/** The run line once its notes were restored. It claims nothing, so the panel shows it without a check mark. */
export const UNDONE = "Undone. The notes are as they were before the run.";

/**
 * The line under a finished run: "3 changes applied" (", 1 undone" when the user undid some), "2 changes undone"
 * when every change was undone, "No changes applied yet" while questions are open (an answer
 * may still change the note), "No changes needed" for a run that checked its notes and found nothing to change, and
 * UNDONE once Undo restored its notes. Empty otherwise, such as when a note failed: its own line says what happened.
 */
export function appliedSummary(run: Run): string {
	const applied = appliedCount(run);
	const undone = undoneCount(run);
	if (applied > 0) return `${count(applied, "change", "changes")} applied${undone > 0 ? `, ${undone.toLocaleString()} undone` : ""}`;
	if (undone > 0) return `${count(undone, "change", "changes")} undone`;
	if (run.state !== "done") return "";
	if (run.notes.some((n) => n.reason === RESTORED)) return UNDONE;
	if (openQuestions(run).length > 0) return "No changes applied yet";
	// "Needed" is a claim about every note: none may have failed, and at least one must have been checked.
	const failed = run.notes.some((n) => n.status === "error" || n.status === "conflict");
	const checked = run.notes.some((n) => n.status === "changed" || n.status === "unchanged");
	return !failed && checked ? "No changes needed" : "";
}

/**
 * The text a change's row or mark shows for each side. A punctuation or one-letter change has the words around it,
 * which are the same on both sides.
 */
export function changeText(change: AppliedChange): { before: string; after: string } {
	const lead = change.lead ?? "";
	const trail = change.trail ?? "";
	return { before: `${lead}${change.before}${trail}`, after: `${lead}${change.after}${trail}` };
}

/** Why a change wasn't undone or redone, by what the click did. */
export const NOT_UNDONE: Partial<Record<ChangeUndo, string>> = {
	moved: "This part of the note has changed since the run, so this change can't be undone or redone on its own. Edit the note by hand instead.",
	busy: "Your answers to this note are still being applied. Try again in a moment.",
	conflict: "The note changed meanwhile. Try again.",
	missing: "The note was moved or deleted.",
};

/** The button for every change alike to one (alikeIn): "Undo all 5", or "Redo all 5" when they are undone. */
export function alikeButton(change: AppliedChange, n: number): string {
	return `${change.undone ? "Redo" : "Undo"} all ${n.toLocaleString()}`;
}

/**
 * What flipping the alike changes did: "Undid 5 changes.", or with some left, how many and why the first was.
 * `undo` is what was asked.
 */
export function alikeSaid(undo: boolean, results: ChangeUndo[]): string {
	const done = results.filter((r) => r === "undone" || r === "redone").length;
	const verb = undo ? "Undid" : "Redid";
	const left = results.find((r) => NOT_UNDONE[r]);
	if (!left) return `${verb} ${count(done, "change", "changes")}.`;
	return `${verb} ${done.toLocaleString()} of ${count(results.length, "change", "changes")}. ${NOT_UNDONE[left]}`;
}

/** Hides every mark of a run in one note: on a mark's popover, and in the panel, which shows them again. */
export const HIDE_NOTE_MARKS = "Hide marks in this note";
export const SHOW_NOTE_MARKS = "Show marks in this note";

/**
 * Flags are what prosefix noticed and didn't change: review items with no options, so nothing to answer. They are
 * named for that, beside "questions" and "changes".
 */
export const FLAGS_TITLE = "Flagged, not changed";

/** A note's applied changes in the panel. */
export const CHANGES_TITLE = "Changes";
export const FLAG_TAG = "Flagged";
export const FLAGS_HINT = "prosefix noticed these but changed nothing. There is no fix to accept: edit the note yourself if you agree, or dismiss them.";
/** Adds a spelling item's word to the vault's accept file: on a flag's popover, a flag's row and a question's card. */
export const ADD_WORD = "Add to dictionary";
export const FLAG_HINT = "prosefix changed nothing here. Edit the note yourself if you agree, or dismiss this.";

/** The line under a finished run with no open questions. Open flags still need a look, so it says so. */
export function doneLine(applied: number, flags: number): string {
	const done = applied > 0 ? "No questions. All changes applied." : "No questions.";
	return flags > 0 ? `${done} ${count(flags, "flag", "flags")} still to look at.` : done;
}

/** Under an undone change that prosefix couldn't be told to keep: it failed, or couldn't be found. */
export const NOT_KEPT = "prosefix may make this change again the next time it runs on this note.";

/** After undoing a note or a run when prosefix couldn't be told to forget the answers given in it. */
export const NOT_FORGOTTEN = "prosefix couldn't be told to forget your answers and undos from this run, so later runs may still use them.";
