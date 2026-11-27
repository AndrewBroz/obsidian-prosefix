import { describe, expect, it } from "vitest";
import type { DoctorReport } from "../../src/prosefix/contract";
import { nextStep, type SetupState } from "../../src/setup-steps";

function doctor(found: boolean): DoctorReport {
	return {
		schema: 1, prosefix: "0.3.0", python: "3.12.7", tools: [],
		endpoint: { found, url: found ? "http://localhost:11434/v1" : null, model: found ? "small-1" : null, source: null, error: null },
		config_file: "/x/config.toml", settings_file: null,
	};
}

const ready: SetupState = { brew: true, prosefix: true, version: "0.3.0", doctor: doctor(true), modelSkipped: false };

describe("nextStep", () => {
	it("asks for Homebrew when neither it nor prosefix is there", () => {
		expect(nextStep({ ...ready, brew: false, prosefix: false, version: null, doctor: null })).toBe("brew");
	});

	it("asks for prosefix when Homebrew is there", () => {
		expect(nextStep({ ...ready, prosefix: false, version: null, doctor: null })).toBe("prosefix");
	});

	it("doesn't ask for Homebrew when prosefix is already there", () => {
		expect(nextStep({ ...ready, brew: false })).toBe("ready");
	});

	it("asks for an upgrade below the minimum version", () => {
		expect(nextStep({ ...ready, version: "0.2.9", doctor: null })).toBe("upgrade");
	});

	it("asks for an upgrade when the version is unknown", () => {
		expect(nextStep({ ...ready, version: null, doctor: null })).toBe("upgrade");
	});

	it("asks for a model when none is found", () => {
		expect(nextStep({ ...ready, doctor: doctor(false) })).toBe("model");
		expect(nextStep({ ...ready, doctor: null })).toBe("model");
	});

	it("is ready when the model was skipped", () => {
		expect(nextStep({ ...ready, doctor: doctor(false), modelSkipped: true })).toBe("ready");
	});

	it("is ready with a newer version and a model", () => {
		expect(nextStep({ ...ready, version: "1.0.0" })).toBe("ready");
	});
});
