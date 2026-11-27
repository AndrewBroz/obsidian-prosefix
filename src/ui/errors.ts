// Errors in plain words. The message says what happened and what to do; stderr and exit codes sit behind
// "Show details".
import { ProsefixError } from "../prosefix/cli";

export function renderError(el: HTMLElement, message: string, details?: string): void {
	el.createEl("p", { cls: "prosefix-error", text: message });
	if (details) renderDetails(el, details);
}

/** A folded "Show details" with the text in a <pre>. */
export function renderDetails(el: HTMLElement, details: string): void {
	const box = el.createEl("details", { cls: "prosefix-details" });
	box.createEl("summary", { text: "Show details" });
	box.createEl("pre", { text: details });
}

/** The details of any thrown value: a ProsefixError's own, or the error's message. */
export function errorDetails(e: unknown): string {
	if (e instanceof ProsefixError) return e.details || e.message;
	return e instanceof Error ? e.message : String(e);
}
