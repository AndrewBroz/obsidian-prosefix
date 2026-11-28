// Plain words for why prosefix skipped a note or couldn't check it. prosefix's own reason goes behind
// "Show details". Kept free of obsidian imports so vitest can load it.
import { PLAIN_MESSAGES } from "./prosefix/cli";
import { ANSWER_NOT_APPLIED, APPLY_FAILED, CONFLICT, MISSING, QUESTIONS_CHANGED, RESTORED } from "./runs/controller";

export interface PlainReason {
	message: string;
	/** prosefix's reason, for "Show details". Null when the message says it all. */
	details: string | null;
}

/** Reasons the plugin sets itself. They are shown as they are. */
const OWN = new Set<string>([
	CONFLICT, MISSING, RESTORED, APPLY_FAILED, QUESTIONS_CHANGED, ANSWER_NOT_APPLIED, ...Object.values(PLAIN_MESSAGES),
]);

/** prosefix's reasons, matched by their start or wording, with what they mean and the one thing to do. */
const KNOWN: Array<{ match: RegExp; message: string }> = [
	{ match: /^prosefix: off\b/, message: "This note asks prosefix to leave it alone (prosefix: off at the top)." },
	{ match: /^excluded by /, message: "prosefix's settings file excludes this note." },
	// Checked before the general front matter case: the block parses, but its prosefix settings are wrong.
	{
		match: /front matter 'prosefix'/,
		message: "The prosefix settings at the top of this note aren't valid. Fix them, then run again.",
	},
	{
		match: /front matter/i,
		message: "This note's front matter (the block at the top between --- lines) couldn't be read. Fix or remove it, then run again.",
	},
	{ match: /^not UTF-8 text/, message: "This note isn't saved as UTF-8 text, so prosefix can't read it. Save it as UTF-8, then run again." },
	{ match: /^no such file/, message: "This note isn't there any more. Run prosefix again on the folder." },
	{ match: /^cannot read/, message: "prosefix couldn't open this note. Check that it is still there, then run again." },
];

export function plainReason(status: "skipped" | "error" | "conflict", reason: string): PlainReason {
	if (OWN.has(reason)) return { message: reason, details: null };
	const known = KNOWN.find((k) => k.match.test(reason));
	if (known) return { message: known.message, details: reason || null };
	const message = status === "skipped" ? "prosefix skipped this note." : "prosefix couldn't check this note.";
	return { message, details: reason || null };
}
