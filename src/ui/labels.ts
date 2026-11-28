// The names the panel, Review all and the run dialog give notes and runs, and counts in words.
import { RESTORED } from "../runs/controller";
import { appliedCount, openQuestions, type Run } from "../runs/model";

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
 * The line under a finished run: "3 changes applied", "No changes applied yet" while questions are open (an answer
 * may still change the note), "No changes needed" for a run that checked its notes and found nothing to change, and
 * UNDONE once Undo restored its notes. Empty otherwise, such as when a note failed: its own line says what happened.
 */
export function appliedSummary(run: Run): string {
	const applied = appliedCount(run);
	if (applied > 0) return `${count(applied, "change", "changes")} applied`;
	if (run.state !== "done") return "";
	if (run.notes.some((n) => n.reason === RESTORED)) return UNDONE;
	if (openQuestions(run).length > 0) return "No changes applied yet";
	// "Needed" is a claim about every note: none may have failed, and at least one must have been checked.
	const failed = run.notes.some((n) => n.status === "error" || n.status === "conflict");
	const checked = run.notes.some((n) => n.status === "changed" || n.status === "unchanged");
	return !failed && checked ? "No changes needed" : "";
}
