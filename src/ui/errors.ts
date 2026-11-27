// Errors in plain words. The message says what happened and what to do; stderr and exit codes sit behind
// "Show details".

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
