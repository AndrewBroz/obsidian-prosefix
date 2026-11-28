import { describe, expect, it } from "vitest";
import { plainReason } from "../../src/plain-reasons";
import { PLAIN_MESSAGES } from "../../src/prosefix/cli";
import { CONFLICT } from "../../src/runs/controller";

describe("plainReason", () => {
	it("explains prosefix: off", () => {
		expect(plainReason("skipped", "prosefix: off")).toEqual({
			message: "This note asks prosefix to leave it alone (prosefix: off at the top).",
			details: "prosefix: off",
		});
		expect(plainReason("skipped", "prosefix: off in front matter").message).toContain("leave it alone");
	});

	it("explains front matter that can't be read, and bad prosefix settings in it", () => {
		expect(plainReason("error", "could not parse front matter").message)
			.toBe("This note's front matter (the block at the top between --- lines) couldn't be read. Fix or remove it, then run again.");
		const bad = "Drafts/a.md: front matter 'prosefix' must be off or a mapping, not 3";
		expect(plainReason("error", bad)).toEqual({
			message: "The prosefix settings at the top of this note aren't valid. Fix them, then run again.",
			details: bad,
		});
	});

	it("explains unreadable notes and excluded notes", () => {
		expect(plainReason("error", "not UTF-8 text: invalid start byte").message).toContain("UTF-8");
		expect(plainReason("error", "cannot read: Permission denied").message).toContain("couldn't open");
		expect(plainReason("skipped", "excluded by /v/.prosefix.toml").message).toContain("excludes this note");
		expect(plainReason("error", "no such file")).toEqual({
			message: "This note isn't there any more. Run prosefix again on the folder.", details: "no such file",
		});
	});

	it("falls back to a plain sentence with the raw reason in details", () => {
		expect(plainReason("error", "KeyError: 'x'")).toEqual({ message: "prosefix couldn't check this note.", details: "KeyError: 'x'" });
		expect(plainReason("skipped", "")).toEqual({ message: "prosefix skipped this note.", details: null });
	});

	it("shows the plugin's own reasons as they are", () => {
		expect(plainReason("conflict", CONFLICT)).toEqual({ message: CONFLICT, details: null });
		expect(plainReason("error", PLAIN_MESSAGES.failed)).toEqual({ message: PLAIN_MESSAGES.failed, details: null });
	});
});
