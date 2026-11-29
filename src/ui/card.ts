// One open question as a card: where it is, the question, the sentence with the words marked, the rule that
// settles it, the model's suggestion, and the answers. A spelling question can also add its word to the dictionary. Number keys pick the numbered options, so each option shows its number.
import { dictionaryWord } from "../accepted-words";
import { KEEP, type Choice, type ReviewItem } from "../prosefix/contract";
import type { NoteState } from "../runs/model";
import { questionContext } from "../text";
import { ADD_WORD, fileName } from "./labels";

/** The question line when the message is missing or is shown as the rule. */
const FALLBACK_QUESTION = "Which is right here?";
/** Options past the ninth have no number key. */
export const MAX_KEYED = 9;

export interface CardActions {
	pick: (choice: Choice) => void;
	edit: () => void;
	/** Opens the note and marks the words. */
	open: () => void;
	/** Adds the question's word to the vault's dictionary. Only spelling questions offer it. */
	addWord: (word: string) => void;
}

/**
 * prosefix's `message` when it is a question of its own. prosefix builds its usual message from the words ("Keep
 * 'license', or change it to 'licence'?"); the card builds that question itself, with curly quotes and a plainer one
 * for punctuation, so it shows only other questions as they are.
 */
export function plainMessage(message: string): string | null {
	const m = message.trim();
	return m.endsWith("?") && !WORDS_QUESTION.test(m) ? m : null;
}

/** prosefix's question built from the word and its options. */
const WORDS_QUESTION = /^Keep '[\s\S]*', or change it to '[\s\S]*'\?$/;

/**
 * prosefix's reasons for a question without a model's answer. They say why no model answered, never why the
 * suggestion is right, so the Suggested line leaves them out.
 */
export const NO_ANSWER_REASONS = new Set(["no model configured", "model error"]);

/** Longer options are phrases (a whole clause for a comma); the question line names single words only. */
const WORD_OPTION = 30;

/**
 * The card's question line and its rule. The question is prosefix's message when that is a plain question, or else
 * built from the words: "“practice” or “practise”?", "Change “license” to “licence”?", "Which word fits here?", or
 * the generic "Which is right here?" for phrases and punctuation. The rule is prosefix's `explain`, or a plain
 * message when there is no rule (then the question is the generic one, so the same words don't show twice). The rule
 * is null when there is nothing to say. `text` is the note's text, which the question's offsets point into.
 */
export function cardText(item: ReviewItem, text: string): { question: string; explain: string | null } {
	const message = plainMessage(item.message);
	const explain = item.explain?.trim() || message;
	if (explain === message && message) return { question: FALLBACK_QUESTION, explain };
	return { question: message ?? builtQuestion(item, text), explain: explain || null };
}

function builtQuestion(item: ReviewItem, text: string): string {
	const options = item.options ?? [];
	const isWord = (o: string): boolean => o.length <= WORD_OPTION && /\p{L}/u.test(o) && !/\s/.test(o.trim());
	if (options.length === 0 || !options.every(isWord)) return FALLBACK_QUESTION;
	const word = item.start !== undefined && item.end !== undefined ? text.slice(item.start, item.end) : "";
	const others = options.filter((o) => o !== word);
	if (options.length === 2) return `\u201c${options[0] ?? ""}\u201d or \u201c${options[1] ?? ""}\u201d?`;
	if (options.length === 1 && others.length === 1 && isWord(word)) {
		return `Change \u201c${word}\u201d to \u201c${others[0] ?? ""}\u201d?`;
	}
	return "Which word fits here?";
}

/** Options this short, or with no letters, are hard to read alone: a punctuation mark, or a word like "The". */
const SHORT_OPTION = 3;

/**
 * An option's chip text. A short option, or one with no letters, is shown in place: the span replaced by it, with
 * about a word of the note on each side, on the same line ("…weekend”, and…"). `…` marks a line that goes on.
 * Other options, or a question without a span, show the option as it is. The option itself is what --decide gets.
 */
export function optionLabel(text: string, start: number | undefined, end: number | undefined, option: string): string {
	if (start === undefined || end === undefined) return option;
	if (option.length > SHORT_OPTION && /\p{L}/u.test(option)) return option;
	const lineStart = text.lastIndexOf("\n", start - 1) + 1;
	const newline = text.indexOf("\n", end);
	const lineEnd = newline < 0 ? text.length : newline;
	const space = (i: number): boolean => /\s/.test(text.charAt(i));
	// Words end at white space, so a surrogate pair is never split.
	let from = start;
	while (from > lineStart && space(from - 1)) from--;
	while (from > lineStart && !space(from - 1)) from--;
	let to = end;
	while (to < lineEnd && space(to)) to++;
	while (to < lineEnd && !space(to)) to++;
	const before = text.slice(from, start);
	const after = text.slice(end, to);
	return `${from > lineStart ? "\u2026" : ""}${before}${option}${after}${to < lineEnd ? "\u2026" : ""}`;
}

/**
 * "Suggested: licence (noun sense, 62% sure)", "Suggested: keep it as it is (already correct)", or null without a
 * suggestion. The parentheses are left out when there is neither a reason nor a confidence. A short suggestion
 * shows in place, as its chip does (optionLabel); `text` is the note's text.
 */
export function suggestionText(item: ReviewItem, text: string): string | null {
	if (item.suggestion == null) return null;
	const what = item.suggestion === KEEP ? "keep it as it is" : optionLabel(text, item.start, item.end, item.suggestion);
	// A model often ends its reason with a full stop, which would sit before the comma: "(noun sense., 50% sure)".
	const reason = (item.reason?.trim() ?? "").replace(/\.+$/, "");
	const why = [NO_ANSWER_REASONS.has(reason) ? "" : reason, item.confidence == null ? "" : `${Math.round(item.confidence * 100)}% sure`]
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

	const { question, explain } = cardText(item, note.text);
	card.createDiv({ cls: "prosefix-card-question", text: question });

	if (item.start !== undefined && item.end !== undefined) {
		const { before, span, after } = questionContext(note.text, item.start, item.end);
		const excerpt = card.createDiv({ cls: "prosefix-excerpt" });
		excerpt.appendText(before);
		excerpt.createEl("mark", { text: span });
		excerpt.appendText(after);
	}
	if (explain) card.createDiv({ cls: "prosefix-card-explain", text: explain });

	const suggestion = suggestionText(item, note.text);
	if (suggestion) card.createDiv({ cls: "prosefix-card-suggestion", text: suggestion });

	// One wrapping row: options, then Keep and Edit…. Each accessible name ends with its key.
	const answers = card.createDiv({ cls: "prosefix-answers" });
	(item.options ?? []).forEach((option, i) => {
		const suggested = option === item.suggestion;
		const key = i < MAX_KEYED ? ` (${i + 1})` : "";
		const label = optionLabel(note.text, item.start, item.end, option);
		const button = answers.createEl("button", {
			cls: suggested ? "prosefix-option mod-suggested" : "prosefix-option",
			attr: { "aria-label": `${label}${suggested ? ", suggested" : ""}${key}` },
		});
		if (key) button.createSpan({ cls: "prosefix-key", text: String(i + 1) });
		button.createSpan({ text: label });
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
	const word = dictionaryWord(item, item.start !== undefined && item.end !== undefined ? note.text.slice(item.start, item.end) : undefined);
	if (word !== null) {
		answers.createEl("button", {
			cls: "prosefix-quiet prosefix-add-word", text: ADD_WORD, attr: { "aria-label": `Add \u201c${word}\u201d to the dictionary` },
		}).addEventListener("click", () => actions.addWord(word));
	}
	return card;
}
