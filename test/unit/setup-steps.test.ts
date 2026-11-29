import { describe, expect, it } from "vitest";
import { ProsefixError } from "../../src/prosefix/cli";
import type { DoctorReport } from "../../src/prosefix/contract";
import {
	CheckOrder, nextStep, PROSEFIX_INSTALL, PROSEFIX_UPGRADE, reinstallCommand, screenFor, upgradeCommand, versionFailed,
	versionProblem, withBrew, type SetupCheck, type SetupState,
} from "../../src/setup-steps";

function doctor(found: boolean): DoctorReport {
	return {
		schema: 1, prosefix: "0.8.0", python: "3.12.7", tools: [],
		endpoint: { found, url: found ? "http://localhost:11434/v1" : null, model: found ? "small-1" : null, source: null, error: null },
		config_file: "/x/config.toml", settings_file: null,
	};
}

const ready: SetupState = { brew: true, prosefix: true, version: "0.8.0", doctor: doctor(true), modelSkipped: false };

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
		expect(nextStep({ ...ready, version: "0.3.2", doctor: null })).toBe("upgrade");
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

const check: SetupCheck = {
	...ready, brewPath: "/opt/homebrew/bin/brew", prosefixPath: "/opt/homebrew/bin/prosefix", error: null,
};

describe("withBrew", () => {
	it("uses brew's full path when it is known", () => {
		expect(withBrew(PROSEFIX_INSTALL, "/opt/homebrew/bin/brew")).toBe("/opt/homebrew/bin/brew install andrewbroz/tap/prosefix");
	});

	it("keeps the command as it is without a path", () => {
		expect(withBrew(PROSEFIX_INSTALL, null)).toBe(PROSEFIX_INSTALL);
	});

	it("leaves other commands alone", () => {
		expect(withBrew("uv tool install prosefix", "/opt/homebrew/bin/brew")).toBe("uv tool install prosefix");
	});
});

describe("versionProblem", () => {
	it("is a failure when --version failed", () => {
		const problem = versionProblem(null, new ProsefixError("failed", "prosefix failed.", "Exit code: 1\nboom"));
		expect(problem).toMatchObject({ kind: "failed", message: "prosefix couldn't report its version.", details: "Exit code: 1\nboom" });
		expect(versionProblem(null, new Error("spawn EIO"))?.details).toBe("spawn EIO");
	});

	it("is too old below the minimum version", () => {
		expect(versionProblem("0.3.2")).toMatchObject({ kind: "too-old", message: "prosefix 0.3.2 is older than this plugin needs." });
		expect(versionProblem("0.7.0")).toMatchObject({ kind: "too-old" });
	});

	it("is null for a new enough version", () => {
		expect(versionProblem("0.8.0")).toBeNull();
		expect(versionProblem("1.0.0")).toBeNull();
	});
});

describe("reinstallCommand", () => {
	it("uses Homebrew for a prosefix next to brew, uv otherwise", () => {
		expect(reinstallCommand(check)).toBe("/opt/homebrew/bin/brew reinstall prosefix");
		expect(reinstallCommand({ ...check, prosefixPath: "/Users/x/.local/bin/prosefix" })).toBe("uv tool install --reinstall prosefix");
	});
});

describe("upgradeCommand", () => {
	it("uses Homebrew for a prosefix next to brew", () => {
		expect(upgradeCommand(check)).toBe("/opt/homebrew/bin/brew upgrade prosefix");
		expect(upgradeCommand({ ...check, brewPath: "/usr/local/bin/brew", prosefixPath: "/usr/local/bin/prosefix" }))
			.toBe("/usr/local/bin/brew upgrade prosefix");
	});

	it("uses uv for a prosefix anywhere else", () => {
		expect(upgradeCommand({ ...check, prosefixPath: "/Users/x/.local/bin/prosefix" })).toBe("uv tool upgrade prosefix");
		expect(upgradeCommand({ ...check, brew: false, brewPath: null })).toBe("uv tool upgrade prosefix");
	});

	it("keeps the plain brew command's words", () => {
		expect(upgradeCommand(check).endsWith(PROSEFIX_UPGRADE.slice("brew".length))).toBe(true);
	});
});

describe("screenFor", () => {
	it("follows nextStep", () => {
		expect(screenFor(check)).toBe("ready");
		expect(screenFor({ ...check, prosefix: false, version: null, doctor: null })).toBe("prosefix");
	});

	it("asks to check the location when it points nowhere", () => {
		const error = new ProsefixError("bad-location", "Nothing there.", "/nowhere/prosefix");
		expect(screenFor({ ...check, prosefix: false, version: null, doctor: null, error })).toBe("location");
		expect(screenFor({ ...check, brew: false, prosefix: false, version: null, doctor: null, error })).toBe("location");
	});

	it("shows the error when prosefix runs but fails", () => {
		const error = new ProsefixError("failed", "prosefix failed.");
		expect(screenFor({ ...check, doctor: null, error })).toBe("error");
		expect(screenFor({ ...check, doctor: null, modelSkipped: true, error })).toBe("error");
	});

	it("shows the error, not the update step, when --version fails", () => {
		const failed: SetupCheck = { ...check, version: null, doctor: null, error: versionProblem(null, new Error("boom")) };
		expect(versionFailed(failed)).toBe(true);
		expect(screenFor(failed)).toBe("error");
		expect(screenFor({ ...failed, modelSkipped: true })).toBe("error");
		expect(versionFailed({ ...check, prosefix: false, version: null })).toBe(false);
	});

	it("shows the update step for a too-old prosefix", () => {
		const error = new ProsefixError("too-old", "prosefix 0.2.0 is older than this plugin needs.");
		expect(screenFor({ ...check, version: "0.2.0", doctor: null, error })).toBe("upgrade");
	});
});

describe("CheckOrder", () => {
	it("never lets an older check draw over a newer one", () => {
		const order = new CheckOrder();
		const render = order.start();
		const tick = order.start();
		// The newer tick finishes first and draws; the older render finishes later and must not.
		expect(order.mayDraw(tick)).toBe(true);
		expect(order.mayDraw(render)).toBe(false);
	});

	it("lets an older check draw when the newer one didn't", () => {
		const order = new CheckOrder();
		const render = order.start();
		order.start();
		// The newer check found nothing to change and drew nothing, so the panel isn't left on "Checking…".
		expect(order.mayDraw(render)).toBe(true);
	});
});
