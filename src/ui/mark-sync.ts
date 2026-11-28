// Keeps the change marks (marks.ts) of every open note in step with the runs: after each change to the runs, when a
// note opens, and when the setting changes. A note's marks are its newest run's changes, found in the editor's text.
import { MarkdownView, Notice, type Plugin } from "obsidian";
import type { ChangeUndo, RunController } from "../runs/controller";
import type { NoteState, Run } from "../runs/model";
import { editorView } from "./highlight";
import { NOT_UNDONE } from "./labels";
import { setMarks, type ChangeMark, type MarkActions } from "./marks";

/** The newest run that holds the note. Its marks are the only ones shown, even when it has no changes left. */
export function newestRunOf(runs: Run[], path: string): Run | undefined {
	return runs.find((run) => run.notes.some((n) => n.path === path));
}

/** Says why a click on a mark's Undo or Redo did nothing. */
function say(result: ChangeUndo): void {
	const message = NOT_UNDONE[result];
	if (message) new Notice(message);
}

export class MarkSync implements MarkActions {
	/** Each editor's latest refresh. A refresh that finishes after a newer one started is dropped. */
	private latest = new WeakMap<object, number>();
	private counter = 0;

	constructor(private plugin: Plugin, private controller: RunController, private enabled: () => boolean) {}

	/** Refreshes the marks of every open Markdown editor. */
	refresh(): void {
		for (const leaf of this.plugin.app.workspace.getLeavesOfType("markdown")) {
			if (leaf.view instanceof MarkdownView) void this.refreshView(leaf.view);
		}
	}

	private async refreshView(view: MarkdownView): Promise<void> {
		const path = view.file?.path;
		const cm = editorView(view);
		const id = ++this.counter;
		this.latest.set(cm, id);
		let marks: ChangeMark[] = [];
		const run = path === undefined || !this.enabled() ? undefined : newestRunOf(this.controller.runs, path);
		if (run && path !== undefined) {
			const text = cm.state.doc.toString();
			const found = await this.controller.changesIn(run.id, path, text);
			if (this.latest.get(cm) !== id) return;
			// The user typed meanwhile, so the places are for older text: find them again.
			if (cm.state.doc.toString() !== text) return this.refreshView(view);
			marks = found.filter(({ change }) => !change.hidden)
				.map(({ change, span }) => ({ from: span.start, to: span.end, runId: run.id, path, change, undone: change.undone ?? false }));
		}
		if (this.latest.get(cm) === id) cm.dispatch({ effects: setMarks.of(marks) });
	}

	undo(mark: ChangeMark): void {
		void this.controller.undoChange(mark.runId, mark.path, mark.change).then(say);
	}

	redo(mark: ChangeMark): void {
		void this.controller.redoChange(mark.runId, mark.path, mark.change).then(say);
	}

	hide(mark: ChangeMark): void {
		this.controller.hideMarks(mark.runId, mark.path, [mark.change]);
	}

	hideAll(mark: ChangeMark): void {
		const run = this.controller.runs.find((r) => r.id === mark.runId);
		const note = run?.notes.find((n) => n.path === mark.path);
		if (run && note) this.hideNote(run, note);
	}

	/** Whether the note shows this run's marks: the setting is on, the run is the note's newest, and some aren't hidden. */
	canHide(run: Run, note: NoteState): boolean {
		return this.enabled() && newestRunOf(this.controller.runs, note.path) === run && note.changes.some((c) => !c.hidden);
	}

	/** Hides all the marks of the run's changes in the note. */
	hideNote(run: Run, note: NoteState): void {
		this.controller.hideMarks(run.id, note.path, note.changes);
	}
}
