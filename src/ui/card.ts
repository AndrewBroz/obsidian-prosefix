// One open question as a card: where it is, the question, the sentence with the words marked, the rule that
// settles it, the model's suggestion, and the answers. Number keys pick the numbered options, so each option shows its number.
import type { Choice, ReviewItem } from "../prosefix/contract";
import type { NoteState } from "../runs/model";
import { questionContext } from "../text";
import { fileName } from "./labels";

/** prosefix's choice for leaving the text as it is. */
export const KEEP = "KEEP";
/** The question line when the message is missing or is shown as the rule. */
const FALLBACK_QUESTION = "Which is right here?";
/** Options past the ninth have no number key. */
export const MAX_KEYED = 9;

export interface CardActions {
	pick: (choice: Choice) => void;
	edit: () => void;
	/** Opens the note and marks the words. */
	open: () => void;
}

/**
 * The card's question line and its rule. The rule is prosefix's `explain`, or the message when there is none; then
 * the question line is the generic one, so the same words don't show twice. The rule is null when there is nothing
 * to say.
 */
export function cardText(item: ReviewItem): { question: string; explain: string | null } {
	const message = item.message.trim();
	const explain = item.explain?.trim() || message;
	if (!explain) return { question: FALLBACK_QUESTION, explain: null };
	return { question: !message || explain === message ? FALLBACK_QUESTION : message, explain };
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

	const { question, explain } = cardText(item);
	card.createDiv({ cls: "prosefix-card-question", text: question });

	if (item.start !== undefined && item.end !== undefined) {
		const { before, span, after } = questionContext(note.text, item.start, item.end);
		const excerpt = card.createDiv({ cls: "prosefix-excerpt" });
		excerpt.appendText(before);
		excerpt.createEl("mark", { text: span });
		excerpt.appendText(after);
	}
	if (explain) card.createDiv({ cls: "prosefix-card-explain", text: explain });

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
