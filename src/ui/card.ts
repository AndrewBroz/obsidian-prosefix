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

/**
 * "Suggested: licence (noun sense, 62% sure)", "Suggested: keep it as it is (already correct)", or null without a
 * suggestion. The parentheses are left out when there is neither a reason nor a confidence.
 */
export function suggestionText(item: ReviewItem): string | null {
	if (item.suggestion == null) return null;
	const what = item.suggestion === KEEP ? "keep it as it is" : item.suggestion;
	const why = [item.reason?.trim(), item.confidence == null ? "" : `${Math.round(item.confidence * 100)}% sure`]
		.filter(Boolean)
		.join(", ");
	return why ? `Suggested: ${what} (${why})` : `Suggested: ${what}`;
}

export function renderCard(
	parent: HTMLElement,
	note: NoteState,
	item: ReviewItem,
	state: { id: string },
	actions: CardActions,
): HTMLElement {
	const card = parent.createDiv({ cls: "prosefix-card", attr: { "data-card": state.id } });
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

	// One wrapping row: options, then Keep and Edit…. Each accessible name ends with its key.
	const answers = card.createDiv({ cls: "prosefix-answers" });
	(item.options ?? []).forEach((option, i) => {
		const suggested = option === item.suggestion;
		const key = i < MAX_KEYED ? ` (${i + 1})` : "";
		const button = answers.createEl("button", {
			cls: suggested ? "prosefix-option mod-suggested" : "prosefix-option",
			attr: { "aria-label": `${option}${suggested ? ", suggested" : ""}${key}` },
		});
		if (key) button.createSpan({ cls: "prosefix-key", text: String(i + 1) });
		button.createSpan({ text: option });
		button.addEventListener("click", () => actions.pick(option));
	});
	const keepSuggested = item.suggestion === KEEP;
	const keep = answers.createEl("button", {
		cls: keepSuggested ? "prosefix-quiet mod-suggested" : "prosefix-quiet",
		text: "Keep",
		attr: { "aria-label": `Keep it as it is${keepSuggested ? ", suggested" : ""} (K)` },
	});
	keep.addEventListener("click", () => actions.pick(KEEP));
	answers.createEl("button", { cls: "prosefix-quiet", text: "Edit…", attr: { "aria-label": "Write it your way (E)" } })
		.addEventListener("click", () => actions.edit());
	return card;
}
