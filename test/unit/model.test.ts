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
	// prosefix 0.3.0 reports a model that didn't answer only inside each question's message.
	it("finds the message of a model that didn't answer", () => {
		const down = "'monday': model error: custom returned HTTP 500: {\"error\":{}}";
		expect(modelFailure(runWith(["'licence': no model configured", down]))).toBe(down);
	});

	it("is null when the model answered or wasn't used", () => {
		expect(modelFailure(runWith(["licence or license?", "'monday': no model configured"]))).toBeNull();
	});

	// prosefix 0.3.1 reports it once, in the summary, which the run keeps.
	it("takes prosefix 0.3.1's endpoint error first", () => {
		const run = runWith(["Keep 'monday', or change it to 'Monday'?"]);
		run.modelError = "custom returned HTTP 500: Cannot connect to host dgx-vllm:8000";
		expect(modelFailure(run)).toBe(run.modelError);
		run.modelError = null;
		expect(modelFailure(run)).toBeNull();
	});
});
