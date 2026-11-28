import { describe, expect, it } from "vitest";
import type { ReviewItem } from "../../src/prosefix/contract";
import { modelFailure, type NoteState, type Run } from "../../src/runs/model";

function runWith(messages: string[]): Run {
	const questions: ReviewItem[] = messages.map((message, i) => ({
		pass: "proofix", line: 1, kind: "undecided", check: "spelling", message, options: ["a", "b"], key: `k${i}`,
	}));
	const note = { path: "a.md", status: "changed", reason: "", changes: [], questions, notes: [], dismissed: [] } as unknown as NoteState;
	return { notes: [note] } as unknown as Run;
}

describe("modelFailure", () => {
	// prosefix reports it once, in the summary, which the run keeps.
	it("is the summary's endpoint error", () => {
		const run = runWith(["Keep 'monday', or change it to 'Monday'?"]);
		run.modelError = "custom returned HTTP 500: Cannot connect to host dgx-vllm:8000";
		expect(modelFailure(run)).toBe(run.modelError);
		run.modelError = null;
		expect(modelFailure(run)).toBeNull();
		// A run saved by plugin 0.1.0 has none.
		delete run.modelError;
		expect(modelFailure(run)).toBeNull();
	});
});
