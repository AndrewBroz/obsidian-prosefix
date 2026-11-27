// One open question as a card: where it is, the question, the sentence with the words marked, the model's
// suggestion, and the answers. Number keys pick the numbered options, so each option shows its number.
// Also the names the panel and Review all give notes and runs.
import type { Choice, ReviewItem } from "../prosefix/contract";
import type { NoteState, Run } from "../runs/model";
import { questionContext } from "../text";

/** prosefix's choice for leaving the text as it is. */
export const KEEP = "KEEP";
/** Shown when prosefix sends a question without a message. */
const FALLBACK_QUESTION = "Which is right here?";
/** Options past the ninth have no number key. */
export const MAX_KEYED = 9;

export interface CardActions {
	pick: (choice: Choice) => void;
	edit: () => void;
	/** Opens the note and marks the words. */
	open: () => void;
}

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

/** "Suggested: licence (noun sense, 62% sure)", or null without a suggestion. */
export function suggestionText(item: ReviewItem): string | null {
	if (item.suggestion == null) return null;
	if (item.suggestion === KEEP) return "Suggested: keep it as it is";
	const why = [item.reason, item.confidence == null ? "" : `${Math.round(item.confidence * 100)}% sure`]
		.filter(Boolean)
		.join(", ");
	return why ? `Suggested: ${item.suggestion} (${why})` : `Suggested: ${item.suggestion}`;
}

export function renderCard(
	parent: HTMLElement,
	note: NoteState,
	item: ReviewItem,
	state: { id: string; leaving: boolean },
	actions: CardActions,
): HTMLElement {
	const card = parent.createDiv({ cls: "prosefix-card", attr: { "data-card": state.id } });
	card.toggleClass("is-leaving", state.leaving);
	card.toggleClass("is-busy", note.busy);
	card.addEventListener("click", (event) => {
		if (!(event.target as Element).closest("button")) actions.open();
	});

	const meta = card.createDiv({ cls: "prosefix-card-meta" });
	meta.createSpan({ text: `${fileName(note.path)}:${item.line}` });
	if (note.busy) meta.createSpan({ cls: "prosefix-card-busy", text: "Updating…" });

	const question = item.message.trim() || FALLBACK_QUESTION;
	card.createDiv({ cls: "prosefix-card-question", text: question });

	if (item.start !== undefined && item.end !== undefined) {
		const { before, span, after } = questionContext(note.text, item.start, item.end);
		const excerpt = card.createDiv({ cls: "prosefix-excerpt" });
		excerpt.appendText(before);
		excerpt.createEl("mark", { text: span });
		excerpt.appendText(after);
	}

	const suggestion = suggestionText(item);
	if (suggestion) card.createDiv({ cls: "prosefix-card-suggestion", text: suggestion });

	const answers = card.createDiv({ cls: "prosefix-answers" });
	(item.options ?? []).forEach((option, i) => {
		const suggested = option === item.suggestion;
		// Obsidian shows an aria-label as a tooltip, so only the suggested option has one.
		const button = answers.createEl("button", { cls: "prosefix-option" });
		if (suggested) {
			button.addClass("mod-suggested");
			button.setAttr("aria-label", `${option}, suggested`);
		}
		if (i < MAX_KEYED) button.createSpan({ cls: "prosefix-key", text: String(i + 1) });
		button.createSpan({ text: option });
		button.addEventListener("click", () => actions.pick(option));
	});
	const quiet = answers.createDiv({ cls: "prosefix-answers-quiet" });
	const keep = quiet.createEl("button", {
		cls: "prosefix-quiet",
		text: "Keep",
		attr: { "aria-label": item.suggestion === KEEP ? "Keep it as it is, suggested (K)" : "Keep it as it is (K)" },
	});
	keep.toggleClass("mod-suggested", item.suggestion === KEEP);
	keep.addEventListener("click", () => actions.pick(KEEP));
	const edit = quiet.createEl("button", { cls: "prosefix-quiet", text: "Edit…", attr: { "aria-label": "Write it your way (E)" } });
	edit.addEventListener("click", () => actions.edit());
	return card;
}
