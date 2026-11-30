// The side panel. It shows the guided setup until prosefix is ready, then each run: what it changed, and its open
// questions as cards to answer by mouse or keyboard.
import { ItemView, MarkdownView, Notice, setIcon, type WorkspaceLeaf } from "obsidian";
import { dictionaryWord } from "../accepted-words";
import type ProsefixPlugin from "../main";
import { MACOS_ONLY } from "../platform";
import type { ProsefixErrorKind } from "../prosefix/cli";
import { KEEP, type Choice, type ReviewItem } from "../prosefix/contract";
import { appliedCount, lazyTarget, modelFailure, openQuestions, undoneCount, type AppliedChange, type Flag, type NoteState, type Run } from "../runs/model";
import { MAX_KEYED, NO_ANSWER_REASONS, renderCard } from "./card";
import { renderChanges } from "./change-list";
import { appliedSummary, CHANGES_TITLE, changeText, count, doneLine, FLAGS_HINT, FLAGS_TITLE, HIDE_NOTE_MARKS, NOT_FORGOTTEN, noteLabel, scopeLabel, SHOW_NOTE_MARKS, UNDONE } from "./labels";
import { plainReason } from "../plain-reasons";
import { renderDetails, renderError } from "./errors";
import { editorView, highlightRange } from "./highlight";
import { EditChoiceModal, UndoConflictModal } from "./modals";
import { ReviewAllModal } from "./review-all";
import { SetupWizard } from "./setup";
import { editorLineEnds, editorOffset } from "../text";

export const VIEW_TYPE = "prosefix-panel";

export const LAZY_LABEL = "Accept all without reviewing (may contain errors)";

/**
 * Run failures that mean setup is no longer complete, so the panel shows the guided setup again. A run checks
 * prosefix before it starts, so these come only when prosefix goes away during the run.
 */
const SETUP_FAILURES = new Set<ProsefixErrorKind>(["not-found", "bad-location", "too-old"]);

/** How long an answered card fades before the panel redraws without it. Matches the 120 ms transition in styles.css. */
const LEAVE_MS = 120;

/** Note statuses that get a line under the note's name. */
const NOTE_STATUS: Partial<Record<NoteState["status"], string>> = {
	conflict: "mod-error", error: "mod-error", skipped: "mod-muted",
};

interface CardRef {
	run: Run;
	note: NoteState;
	item: ReviewItem;
}

/** A card's id. Obsidian file names can't contain "|", so the parts can't run together. */
function cardId(run: Run, note: NoteState, item: ReviewItem): string {
	return `${run.id}|${note.path}|${item.key ?? ""}`;
}

function canUndoNote(note: NoteState): boolean {
	return note.hasSnapshot && note.written !== null;
}

/** The fold key of a note's Changes in a run. */
function changesFold(run: Run, path: string): string {
	return `changes:${run.id}|${path}`;
}

export class ProsefixView extends ItemView {
	private wizard: SetupWizard | null = null;
	private showingRuns = false;
	private frame: number | null = null;
	/** The cards drawn last, by id. */
	private cards = new Map<string, CardRef>();
	/** The keyboard's card, and its place, for when that card goes. */
	private current: string | null = null;
	private currentIndex = 0;
	/** Answered cards still fading out, and when the last fade ends. Redraws wait for it. */
	private leaving = new Set<string>();
	private fadeUntil = 0;
	private fadeTimer: number | null = null;
	/** Whether each fold the user touched is open, by id, so a re-render keeps it. */
	private folds = new Map<string, boolean>();
	/** What the last click on a change's buttons in a note's Changes said (change-list.ts). */
	private said = new Map<AppliedChange, string>();
	/** True while an undo runs, with its conflict dialog. */
	private undoing = false;
	/** Failed runs already looked at, so one failure brings setup back only once. */
	private seenFailures = new Set<string>();

	constructor(leaf: WorkspaceLeaf, private plugin: ProsefixPlugin) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return "prosefix";
	}

	override getIcon(): string {
		return "spell-check";
	}

	protected override onOpen(): Promise<void> {
		this.contentEl.addClass("prosefix-panel");
		this.contentEl.tabIndex = 0;
		this.registerDomEvent(this.contentEl, "keydown", (event) => this.onKey(event));
		this.register(this.plugin.controller.on("change", () => this.schedule()));
		this.registerEvent(this.app.workspace.on("file-open", (file) => {
			if (file) this.follow(file.path);
		}));
		if (this.plugin.supported) void this.showSetup();
		else this.contentEl.createEl("p", { cls: "prosefix-faint", text: MACOS_ONLY });
		return Promise.resolve();
	}

	protected override onClose(): Promise<void> {
		this.wizard?.destroy();
		this.wizard = null;
		if (this.frame !== null) window.cancelAnimationFrame(this.frame);
		if (this.fadeTimer !== null) window.clearTimeout(this.fadeTimer);
		return Promise.resolve();
	}

	/**
	 * The guided setup. It goes straight on to the runs when nothing is missing. A wizard on screen checks again.
	 * Resolves once the setup's screen is drawn.
	 */
	showSetup(): Promise<void> {
		if (this.wizard) return this.wizard.render();
		this.showingRuns = false;
		this.contentEl.empty();
		const el = this.contentEl.createDiv();
		el.createDiv({ cls: "prosefix-faint", text: "Checking prosefix…" });
		this.wizard = new SetupWizard(this.plugin, el, () => this.showRuns());
		return this.wizard.render();
	}

	private showRuns(): void {
		this.wizard?.destroy();
		this.wizard = null;
		this.showingRuns = true;
		for (const run of this.plugin.controller.runs) if (run.state === "failed") this.seenFailures.add(run.id);
		this.render();
	}

	/** Changes come in bursts, one per note, so they are drawn once per frame, after any card has faded out. */
	schedule(): void {
		if (this.frame !== null || this.fadeTimer !== null) return;
		this.frame = window.requestAnimationFrame(() => {
			this.frame = null;
			if (!this.showingRuns) return;
			const wait = this.fadeUntil - performance.now();
			if (wait > 0) {
				this.fadeTimer = window.setTimeout(() => {
					this.fadeTimer = null;
					this.schedule();
				}, wait);
				return;
			}
			const failed = this.plugin.controller.runs.filter((r) => r.state === "failed" && !this.seenFailures.has(r.id));
			for (const run of failed) this.seenFailures.add(run.id);
			if (failed.some((r) => r.error?.kind && SETUP_FAILURES.has(r.error.kind))) void this.showSetup();
			else this.render();
		});
	}

	/**
	 * Draws the runs again from the controller. Scroll position, folds and the current card survive. The panel's
	 * modals hold their own state and act by ids, so a redraw under them loses nothing.
	 */
	private render(): void {
		const el = this.contentEl;
		const scroll = el.scrollTop;
		const focused = activeDocument.activeElement;
		const hadFocus = el.contains(focused);
		const focusKey = hadFocus && focused?.instanceOf(HTMLElement) && focused !== el ? this.focusKey(focused) : null;
		el.empty();
		this.cards.clear();
		this.leaving.clear();
		const root = el.createDiv({ cls: "prosefix-runs" });
		const [newest, ...older] = this.plugin.controller.runs;
		if (!newest) {
			root.createEl("p", {
				cls: "prosefix-welcome",
				text: "prosefix fixes spelling, style, typos and punctuation in your notes, and asks you about what it can't decide.",
			});
			this.renderFixButtons(root);
		} else {
			this.renderFixButtons(root);
			this.renderRun(root.createDiv({ cls: "prosefix-run" }), newest, true);
			this.renderFoot(root);
			if (older.length > 0) {
				root.createDiv({ cls: "prosefix-older-label", text: "Older runs" });
				for (const run of older) this.renderOlder(root, run);
			}
		}
		this.syncCurrent(false);
		el.scrollTop = scroll;
		if (!hadFocus) return;
		// The element that had focus is drawn again under the same key, so Tab goes on from where it was. An answered
		// card's button is gone; focus then goes back to the panel, so the keys keep working.
		const again = focusKey === null ? undefined : this.focusables().find((f) => this.focusKey(f) === focusKey);
		if (again) again.focus({ preventScroll: true });
		else el.focus({ preventScroll: true });
	}

	/** The elements Tab reaches in the panel. */
	private focusables(): HTMLElement[] {
		return Array.from(this.contentEl.querySelectorAll<HTMLElement>("button, a[href], summary, input, select, [tabindex]"));
	}

	/**
	 * A key that names an element across redraws: the run, note and card it is in, its tag and its label. Runs, notes
	 * and cards carry their ids as data attributes.
	 */
	private focusKey(el: HTMLElement): string {
		const within = (attr: string): string => el.closest(`[${attr}]`)?.getAttribute(attr) ?? "";
		const label = el.getAttribute("aria-label") ?? el.textContent ?? "";
		return JSON.stringify([within("data-run"), within("data-note"), within("data-card"), el.tagName, label]);
	}

	private renderFixButtons(root: HTMLElement): void {
		const bar = root.createDiv({ cls: "prosefix-topbar" });
		bar.createEl("button", { text: "Fix current note" }).addEventListener("click", () => {
			const file = this.plugin.currentNote();
			if (file) void this.plugin.fix({ path: file.path, isFolder: false });
			else new Notice("Open a note first, then fix it.");
		});
		bar.createEl("button", { text: "Fix a folder…" }).addEventListener("click", () => this.plugin.chooseFolder());
	}

	/** A fold that remembers being opened or closed. */
	/**
	 * Opens the Changes of a note just opened in the editor, in the newest run that changed it, and scrolls the note
	 * into view in the panel.
	 */
	private follow(path: string): void {
		const run = this.plugin.controller.runs.find((r) => r.notes.some((n) => n.path === path && n.changes.length > 0));
		if (!run || !this.showingRuns) return;
		const id = changesFold(run, path);
		if (this.folds.get(id) === true) return;
		this.folds.set(id, true);
		this.render();
		const group = this.contentEl.querySelector(`[data-run="${CSS.escape(run.id)}"] [data-note="${CSS.escape(path)}"]`);
		group?.scrollIntoView({ block: "nearest" });
	}

	private fold(parent: HTMLElement, id: string, cls: string, openByDefault: boolean): HTMLDetailsElement {
		const details = parent.createEl("details", { cls });
		details.open = this.folds.get(id) ?? openByDefault;
		details.addEventListener("toggle", () => {
			this.folds.set(id, details.open);
			if (details.open) this.syncCurrent(false);
		});
		return details;
	}

	private renderOlder(root: HTMLElement, run: Run): void {
		const details = this.fold(root, `run:${run.id}`, "prosefix-older", false);
		details.dataset.run = run.id;
		const summary = details.createEl("summary");
		summary.createSpan({ cls: "prosefix-run-title", text: scopeLabel(run, this.app.vault.getName()) });
		const open = openQuestions(run).length;
		if (open > 0) summary.createSpan({ cls: "prosefix-faint", text: count(open, "question", "questions") });
		this.renderRun(details.createDiv({ cls: "prosefix-run" }), run, false);
	}

	private renderRun(el: HTMLElement, run: Run, isNewest: boolean): void {
		el.dataset.run = run.id;
		if (isNewest) el.createDiv({ cls: "prosefix-run-title", text: scopeLabel(run, this.app.vault.getName()) });
		this.renderStatus(el, run, isNewest);

		// Every note the run did something to: changed, asked about, flagged, or failed.
		const shown = run.notes.filter((n) => n.changes.length > 0 || n.questions.length > 0 || NOTE_STATUS[n.status]
			|| n.notes.some((_, i) => !n.dismissed.includes(i)));
		for (const note of shown) this.renderNote(el, run, note);

		if (run.state === "done" && openQuestions(run).length === 0) {
			const flags = run.notes.reduce((sum, n) => sum + n.notes.filter((_, i) => !n.dismissed.includes(i)).length, 0);
			el.createDiv({ cls: "prosefix-empty", text: doneLine(appliedCount(run), flags) });
		}
	}

	/**
	 * Progress and Cancel while running; then what was applied, Review all and Undo run. Missing tools are told only
	 * on the newest run, as they are the same for every run.
	 */
	private renderStatus(el: HTMLElement, run: Run, isNewest: boolean): void {
		const { controller } = this.plugin;
		if (run.state === "running") {
			const status = el.createDiv({ cls: "prosefix-run-status" });
			const progress = run.isFolder ? `${run.done.toLocaleString()} of ${count(run.total, "note", "notes")}` : "Fixing…";
			status.createSpan({ text: progress });
			status.createEl("button", { cls: "prosefix-quiet", text: "Cancel" })
				.addEventListener("click", () => controller.cancel(run.id));
			const bar = el.createDiv({ cls: "prosefix-bar", attr: { role: "progressbar" } });
			const share = run.total > 0 ? Math.min(1, run.done / run.total) : 0;
			bar.createDiv().setCssProps({ width: `${Math.round(share * 100)}%` });
			return;
		}
		if (run.state === "failed" && run.error) renderError(el, run.error.message, run.error.details);
		if (run.state === "cancelled") {
			const after = run.isFolder ? ` after ${run.done.toLocaleString()} of ${count(run.total, "note", "notes")}` : "";
			el.createDiv({ cls: "prosefix-faint", text: `Cancelled${after}.` });
		}
		const applied = appliedCount(run);
		const undone = undoneCount(run);
		const summary = appliedSummary(run);
		if (summary) {
			const line = el.createDiv({ cls: "prosefix-applied" });
			// A run whose changes were all undone claims nothing, like one undone as a whole.
			if (summary !== UNDONE && (applied > 0 || undone === 0)) line.createSpan({ cls: "prosefix-check", text: "✓ " });
			line.appendText(summary);
		}
		const actions = el.createDiv({ cls: "prosefix-run-actions" });
		// Undone changes are listed too, so they can be redone.
		if (applied > 0 || undone > 0) {
			actions.createEl("button", { cls: "prosefix-quiet", text: "Review all" }).addEventListener("click", () => {
				this.plugin.openModal(new ReviewAllModal(
					this.app, run, (path) => this.oneUndo(() => this.undoNote(run, path)),
					(path, change) => change.undone
						? this.plugin.controller.redoChange(run.id, path, change)
						: this.plugin.controller.undoChange(run.id, path, change),
					(path, change) => this.showChange(run, path, change),
					(change) => this.plugin.controller.flipAlike(run.id, change),
				));
			});
		}
		if (run.notes.some(canUndoNote)) {
			actions.createEl("button", { cls: "prosefix-quiet", text: "Undo run" })
				.addEventListener("click", () => void this.oneUndo(() => this.undoRun(run)));
		}
		// A folder run has this button on each note instead.
		const only = run.notes[0];
		if (!run.isFolder && only) this.hideButton(actions, run, only);
		const failure = modelFailure(run);
		if (failure) {
			const box = el.createDiv({ cls: "prosefix-faint" });
			box.createDiv({
				text: "The language model didn't answer, so there are no suggestions. Settings shows whether it is working.",
			});
			renderDetails(box, failure);
		}
		if (isNewest && run.skipped.length > 0) {
			const box = el.createDiv({ cls: "prosefix-faint" });
			box.createDiv({ text: "Some fixes were skipped because a tool is missing. Settings shows what to install." });
			renderDetails(box, run.skipped.map((s) => `${s.what}: ${s.why}`).join("\n"));
		}
	}

	/** The button that hides the run's marks in a note, like the one on a mark's popover, or shows them again. */
	private hideButton(el: HTMLElement, run: Run, note: NoteState): void {
		const state = run.state === "running" ? null : this.plugin.marks.marksState(run, note);
		if (!state) return;
		const shown = state === "shown";
		el.createEl("button", { cls: "prosefix-quiet", text: shown ? HIDE_NOTE_MARKS : SHOW_NOTE_MARKS })
			.addEventListener("click", () => this.plugin.marks.hideNote(run, note, shown));
	}

	private renderNote(el: HTMLElement, run: Run, note: NoteState): void {
		const group = el.createDiv({ cls: "prosefix-note", attr: { "data-note": note.path } });
		// A run on one note is titled with its name, and Undo run undoes it.
		if (run.isFolder) {
			const head = group.createDiv({ cls: "prosefix-note-head" });
			const name = head.createEl("a", { cls: "prosefix-note-name", text: noteLabel(run, note.path), href: "#" });
			name.addEventListener("click", (event) => {
				event.preventDefault();
				void this.openNote(note.path);
			});
			if (run.state !== "running" && canUndoNote(note)) {
				head.createEl("button", { cls: "prosefix-quiet", text: "Undo this note" })
					.addEventListener("click", () => void this.oneUndo(() => this.undoNote(run, note.path)));
			}
			this.hideButton(head, run, note);
		}
		if (note.status === "skipped" || note.status === "error" || note.status === "conflict") {
			const { message, details } = plainReason(note.status, note.reason);
			const line = group.createDiv({ cls: `prosefix-note-status ${NOTE_STATUS[note.status] ?? ""}` });
			line.createDiv({ text: message });
			const more = details ?? note.details;
			if (more) renderDetails(line, more);
		}

		for (const item of note.questions) {
			const id = cardId(run, note, item);
			this.cards.set(id, { run, note, item });
			renderCard(group, note, item, { id }, {
				pick: (choice) => this.answer(id, choice),
				edit: () => this.edit(id),
				addWord: (word) => void this.plugin.addToDictionary(word),
				open: () => {
					this.setCurrent(id, false);
					const { start, end } = item;
					// The offsets point into prosefix's output, which may keep "\r\n"; the editor holds "\n".
					const span = start !== undefined && end !== undefined ? {
						start: editorOffset(note.text, start), end: editorOffset(note.text, end),
						text: editorLineEnds(note.text.slice(start, end)),
					} : undefined;
					void this.openNote(note.path, span);
				},
			});
		}

		if (note.changes.length > 0) {
			// Closed at first, as Review all lists them too; open for the note open in the editor.
			const changes = this.fold(group, changesFold(run, note.path), "prosefix-note-changes", false);
			const undone = note.changes.filter((c) => c.undone).length;
			const applied = note.changes.length - undone;
			const counts = [applied > 0 ? applied.toLocaleString() : "", undone > 0 ? `${undone.toLocaleString()} undone` : ""];
			changes.createEl("summary", { text: `${CHANGES_TITLE} (${counts.filter(Boolean).join(", ")})` });
			renderChanges(changes, run, note, {
				flip: (change) => change.undone
					? this.plugin.controller.redoChange(run.id, note.path, change)
					: this.plugin.controller.undoChange(run.id, note.path, change),
				flipAlike: (change) => this.plugin.controller.flipAlike(run.id, change),
				show: (change) => void this.showChange(run, note.path, change),
				said: this.said,
				redraw: () => this.schedule(),
			});
		}

		const open = note.notes.flatMap((item, index) => (note.dismissed.includes(index) ? [] : [{ item, index }]));
		if (open.length === 0) return;
		// Open at first: flags are easy to miss, and only the panel lists them all.
		const details = this.fold(group, `notes:${run.id}|${note.path}`, "prosefix-notes", true);
		details.createEl("summary", { text: `${FLAGS_TITLE} (${open.length})` });
		details.createDiv({ cls: "prosefix-faint prosefix-notes-hint", text: FLAGS_HINT });
		for (const { item, index } of open) {
			// Clicking the flag shows its words in the note.
			const row = details.createDiv({
				cls: "prosefix-notes-row prosefix-flag-show",
				attr: { role: "button", tabindex: "0", "aria-label": "Show this flag in the note" },
			});
			row.createSpan({ cls: "prosefix-faint", text: `Line ${item.line}` });
			row.createSpan({ cls: "prosefix-notes-text", text: item.message });
			const show = (): void => void this.showFlag(run, note.path, item);
			row.addEventListener("click", show);
			row.addEventListener("keydown", (event) => {
				if (event.target !== row || (event.key !== "Enter" && event.key !== " ")) return;
				event.preventDefault();
				show();
			});
			const word = dictionaryWord(item, item.quote);
			if (word !== null) {
				const add = row.createEl("button", {
					cls: "prosefix-quiet prosefix-add-word", attr: { "aria-label": `Add \u201c${word}\u201d to the dictionary` },
				});
				setIcon(add, "book-plus");
				add.addEventListener("click", (event) => {
					event.stopPropagation();
					void this.plugin.addToDictionary(word);
				});
			}
			row.createEl("button", { cls: "prosefix-quiet prosefix-dismiss", text: "×", attr: { "aria-label": "Dismiss" } })
				.addEventListener("click", (event) => {
					event.stopPropagation();
					this.plugin.controller.dismissNote(run.id, note.path, index);
				});
		}
	}

	/**
	 * The key hints while any question is open, and the lazy button for the run lazyTarget picks. Without one it is
	 * off, with the reason for the newest run with open questions.
	 */
	private renderFoot(root: HTMLElement): void {
		const runs = this.plugin.controller.runs;
		const asked = runs.find((r) => openQuestions(r).length > 0);
		if (!asked) return;
		const run = lazyTarget(runs);
		const foot = root.createDiv({ cls: "prosefix-foot" });
		const shown = run ?? asked;
		if (shown !== runs[0]) foot.createDiv({ cls: "prosefix-faint", text: `For ${scopeLabel(shown, this.app.vault.getName())}` });
		const button = foot.createEl("button", { cls: "prosefix-lazy", text: LAZY_LABEL });
		if (run) {
			button.addEventListener("click", () => void this.plugin.acceptWithoutReview(run));
		} else {
			button.disabled = true;
			if (asked.state !== "running") {
				// prosefix gives a why-not reason when it didn't ask the model, as after an answer (the re-run uses
				// only remembered answers).
				const unasked = openQuestions(asked).every(({ item }) => NO_ANSWER_REASONS.has(item.reason?.trim() ?? ""));
				const text = modelFailure(asked)
					? "No suggestions: the language model didn't answer."
					: asked.hasModel && unasked
					? "No suggestions: the language model wasn't asked about these."
					: asked.hasModel
					? "No suggestions: the language model left these questions to you."
					: "No suggestions: this run didn't use a language model.";
				const why = foot.createDiv({ cls: "prosefix-faint", text });
				why.id = `prosefix-no-model-${asked.id}`;
				button.setAttr("aria-describedby", why.id);
			}
		}
		foot.createDiv({ cls: "prosefix-hint", text: "Keys: 1–9 choose, K keep, E edit, J or ↓ next, ↑ previous." });
	}

	/** The cards the keyboard can reach, in order: not fading out, not inside a closed fold. */
	private reachableCards(): HTMLElement[] {
		return Array.from(this.contentEl.querySelectorAll<HTMLElement>(".prosefix-card"))
			.filter((c) => !c.hasClass("is-leaving") && !c.closest("details:not([open])"));
	}

	/** Keeps the current card, or takes the one now at its place when it has gone. */
	private syncCurrent(scroll: boolean): void {
		const cards = this.reachableCards();
		let index = cards.findIndex((c) => c.dataset.card === this.current);
		if (index < 0) index = Math.min(this.currentIndex, cards.length - 1);
		this.setCurrent(cards[index]?.dataset.card ?? null, scroll);
	}

	private setCurrent(id: string | null, scroll: boolean): void {
		this.current = id;
		const cards = this.reachableCards();
		const index = cards.findIndex((c) => c.dataset.card === id);
		if (index >= 0) this.currentIndex = index;
		for (const card of Array.from(this.contentEl.querySelectorAll<HTMLElement>(".prosefix-card"))) {
			const isCurrent = card.dataset.card === id;
			card.toggleClass("is-current", isCurrent);
			if (isCurrent && scroll) card.scrollIntoView({ block: "nearest" });
		}
	}

	private onKey(event: KeyboardEvent): void {
		// Shift is allowed: Czech and French layouts need it for digits.
		if (!this.showingRuns || event.ctrlKey || event.metaKey || event.altKey) return;
		const target = event.target as HTMLElement;
		if (target.isContentEditable || target.closest("input, textarea, select")) return;
		const cards = this.reachableCards();
		const index = cards.findIndex((c) => c.dataset.card === this.current);
		const id = cards[index]?.dataset.card;
		const ref = id === undefined ? undefined : this.cards.get(id);
		const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
		// The digit row by position, whatever the layout puts on it.
		const digit = /^[1-9]$/.test(key) ? Number(key) : /^Digit[1-9]$/.test(event.code) ? Number(event.code.slice(5)) : 0;
		if (key === "j" || key === "ArrowDown" || key === "ArrowUp") {
			const step = key === "ArrowUp" ? -1 : 1;
			const next = index < 0 ? 0 : Math.max(0, Math.min(cards.length - 1, index + step));
			this.setCurrent(cards[next]?.dataset.card ?? null, true);
		} else if (digit > 0) {
			const option = ref?.item.options?.[digit - 1];
			if (id === undefined || option === undefined || digit > MAX_KEYED) return;
			this.answer(id, option);
		} else if (key === "k" && id !== undefined) {
			this.answer(id, KEEP);
		} else if (key === "e" && id !== undefined) {
			this.edit(id);
		} else {
			return;
		}
		event.preventDefault();
	}

	/** Sends the answer, moves the keyboard to the next card and fades the answered one out. */
	private answer(id: string, choice: Choice): void {
		const ref = this.cards.get(id);
		if (!ref?.item.key || this.leaving.has(id)) return;
		const cards = this.reachableCards();
		const index = cards.findIndex((c) => c.dataset.card === id);
		const next = cards[index + 1] ?? cards[index - 1];
		this.leaving.add(id);
		cards[index]?.addClass("is-leaving");
		this.setCurrent(next?.dataset.card ?? null, true);
		if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) this.fadeUntil = performance.now() + LEAVE_MS;
		this.plugin.controller.answer(ref.run.id, { note: ref.note.path, key: ref.item.key ?? "", choice });
	}

	private edit(id: string): void {
		const ref = this.cards.get(id);
		if (!ref) return;
		const { note, item } = ref;
		const words = item.start !== undefined && item.end !== undefined ? note.text.slice(item.start, item.end) : "";
		this.plugin.openModal(new EditChoiceModal(this.app, words, (text) => this.answer(id, { text })));
	}

	/** Opens the note in editing view, which can mark text. Null when the note is gone. */
	private async openEditing(path: string): Promise<MarkdownView | null> {
		const view = await this.openNote(path);
		if (!(view instanceof MarkdownView)) return null;
		if (view.getMode() !== "source") {
			const state = view.leaf.getViewState();
			await view.leaf.setViewState({ ...state, state: { ...state.state, mode: "source" } });
		}
		return view;
	}

	/** Opens the note in editing view and marks the words a flag is about. */
	private async showFlag(run: Run, path: string, flag: Flag): Promise<void> {
		const view = await this.openEditing(path);
		if (!view) return;
		const found = this.plugin.controller.flagsIn(run.id, path, editorView(view).state.doc.toString())
			.find((f) => f.flag === flag);
		if (!found) {
			// Runs saved before flags had places have no place to show.
			new Notice(flag.place
				? "This part of the note has changed since the run, so the flag can't be shown."
				: "This flag is from an older run, so it can't be shown in the note.");
			return;
		}
		highlightRange(view, found.span.start, found.span.end);
		this.app.workspace.setActiveLeaf(view.leaf, { focus: true });
	}

	/**
	 * Opens the note in editing view and marks the change there, with the words around a punctuation or one-letter
	 * change, so a lone mark or a deletion can be seen.
	 */
	private async showChange(run: Run, path: string, change: AppliedChange): Promise<void> {
		const view = await this.openEditing(path);
		if (!view) return;
		const doc = editorView(view).state.doc;
		const found = (await this.plugin.controller.changesIn(run.id, path, doc.toString())).find((c) => c.change === change);
		if (!found) {
			new Notice("This part of the note has changed since the run, so the change can't be shown.");
			return;
		}
		let { start, end } = found.span;
		const lead = change.lead ?? "";
		const wide = changeText(change).after;
		if (doc.sliceString(start - lead.length, start - lead.length + wide.length) === wide) {
			start -= lead.length;
			end = start + wide.length;
		}
		highlightRange(view, start, end);
		this.app.workspace.setActiveLeaf(view.leaf, { focus: true });
	}

	/**
	 * Opens the note, or shows it where it is open, in the tab that already has it if there is one. With a span, it
	 * marks the span when the editor still holds its text there. The panel keeps the keyboard. Returns the note's
	 * view, or null when the note is gone.
	 */
	private async openNote(path: string, span?: { start: number; end: number; text: string }): Promise<MarkdownView | null> {
		const file = this.app.vault.getFileByPath(path);
		if (!file) {
			new Notice("That note was moved or deleted.");
			return null;
		}
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType("markdown").find((l) => l.getViewState().state?.file === path);
		if (leaf) await leaf.loadIfDeferred();
		else {
			leaf = workspace.getLeaf(false);
			await leaf.openFile(file, { active: false });
		}
		await workspace.revealLeaf(leaf);
		const view = leaf.view;
		// Reading view has no editor to mark.
		if (span && view instanceof MarkdownView && view.getMode() === "source") {
			const doc = editorView(view).state.doc;
			if (span.end <= doc.length && doc.sliceString(span.start, span.end) === span.text) {
				highlightRange(view, span.start, span.end);
			}
		}
		this.contentEl.focus({ preventScroll: true });
		return view instanceof MarkdownView ? view : null;
	}

	/**
	 * Runs one undo at a time. An undo waits for the restore before it asks about notes edited since, so a second
	 * click meanwhile would open a second conflict dialog.
	 */
	private async oneUndo(undo: () => Promise<void>): Promise<void> {
		if (this.undoing) return;
		this.undoing = true;
		try {
			await undo();
		} finally {
			this.undoing = false;
		}
	}

	private async undoRun(run: Run): Promise<void> {
		const { controller } = this.plugin;
		const { restored, conflicts, forgotten } = await controller.undoRun(run.id);
		if (restored.length > 0) new Notice(`Restored ${count(restored.length, "note", "notes")}.`);
		if (!forgotten) new Notice(NOT_FORGOTTEN);
		if (conflicts.length === 0) {
			if (restored.length === 0) new Notice("Nothing to undo.");
			return;
		}
		const force = await this.askForce(conflicts);
		if (!force) return;
		const again = await controller.undoRun(run.id, conflicts);
		if (again.restored.length > 0) new Notice(`Restored ${count(again.restored.length, "note", "notes")}.`);
		if (!again.forgotten) new Notice(NOT_FORGOTTEN);
	}

	private async undoNote(run: Run, path: string): Promise<void> {
		const { controller } = this.plugin;
		let result = await controller.undoNote(run.id, path);
		if (result === "conflict" && (await this.askForce([path]))) result = await controller.undoNote(run.id, path, true);
		if (result === "restored" || result === "unforgotten") new Notice(`Restored ${noteLabel(run, path)}.`);
		if (result === "unforgotten") new Notice(NOT_FORGOTTEN);
	}

	/** Lists the notes edited since the run. True when the user chose to restore them anyway. */
	private askForce(paths: string[]): Promise<boolean> {
		return new Promise((resolve) => this.plugin.openModal(new UndoConflictModal(this.app, paths, resolve)));
	}
}
