// Which setup step comes next, and the commands it shows.
// Kept free of runtime imports from obsidian so vitest can load it.
import { dirname } from "node:path";
import { errorDetails, ProsefixError } from "./prosefix/cli";
import type { DoctorReport } from "./prosefix/contract";
import { MIN_VERSION, versionAtLeast } from "./prosefix/locate";

/** Homebrew's official install command, from brew.sh. */
export const BREW_INSTALL = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';
export const PROSEFIX_INSTALL = "brew install andrewbroz/tap/prosefix";
export const PROSEFIX_UPGRADE = "brew upgrade prosefix";
export const PROSEFIX_REINSTALL = "brew reinstall prosefix";

/**
 * A step waiting on a Terminal command, or on Ollama, checks every 3 seconds: soon enough to feel automatic, and
 * each check only looks for a few files and runs prosefix once it is there.
 */
export const POLL_MS = 3000;

export type SetupStep = "brew" | "prosefix" | "upgrade" | "model" | "ready";

export interface SetupState {
	brew: boolean;
	prosefix: boolean;
	/** Null when prosefix is missing or `--version` failed. */
	version: string | null;
	doctor: DoctorReport | null;
	modelSkipped: boolean;
}

export function nextStep(s: SetupState): SetupStep {
	if (!s.prosefix) return s.brew ? "prosefix" : "brew";
	// A prosefix whose `--version` failed isn't old but broken: screenFor shows the error.
	if (s.version !== null && !versionAtLeast(s.version, MIN_VERSION)) return "upgrade";
	if (!s.doctor?.endpoint.found && !s.modelSkipped) return "model";
	return "ready";
}

export interface SetupCheck extends SetupState {
	/** Where brew is, so commands work in a Terminal that doesn't have Homebrew on its PATH yet. */
	brewPath: string | null;
	/** The prosefix executable found, or null. */
	prosefixPath: string | null;
	error: ProsefixError | null;
}

/**
 * A command that starts with `brew`, using brew's full path when it is known. Right after Homebrew installs on
 * Apple silicon, Terminal doesn't find `brew` by name until the user edits a shell file, which this avoids.
 */
export function withBrew(command: string, brewPath: string | null): string {
	return brewPath ? command.replace(/^brew /, `${brewPath} `) : command;
}

/** Homebrew links its programs next to brew. A prosefix anywhere else came from uv. */
function fromBrew(check: SetupCheck): boolean {
	const brewDir = check.brewPath ? dirname(check.brewPath) : null;
	return brewDir !== null && check.prosefixPath !== null && dirname(check.prosefixPath) === brewDir;
}

/** The command that updates this prosefix. */
export function upgradeCommand(check: SetupCheck): string {
	return fromBrew(check) ? withBrew(PROSEFIX_UPGRADE, check.brewPath) : "uv tool upgrade prosefix";
}

/** The command that installs this prosefix again, for one that fails to start. */
export function reinstallCommand(check: SetupCheck): string {
	return fromBrew(check) ? withBrew(PROSEFIX_REINSTALL, check.brewPath) : "uv tool install --reinstall prosefix";
}

/** Why a prosefix that was found can't be used, or null. A failed `--version` gives a null version and its error. */
export function versionProblem(version: string | null, versionError?: unknown): ProsefixError | null {
	if (version === null) return new ProsefixError("failed", "prosefix couldn't report its version.", errorDetails(versionError));
	if (!versionAtLeast(version, MIN_VERSION)) {
		return new ProsefixError("too-old", `prosefix ${version} is older than this plugin needs.`);
	}
	return null;
}

/** prosefix is there, but `--version` failed. Reinstalling it is the fix. */
export function versionFailed(s: SetupState): boolean {
	return s.prosefix && s.version === null;
}

/** What the wizard shows: a step, or a screen for a wrong prosefix location or a prosefix that fails. */
export type Screen = SetupStep | "location" | "error";

/**
 * Orders checks that run at the same time, so an older one never draws over a newer one. Every check takes a number
 * when it starts, and may draw only when no newer check has drawn yet.
 */
export class CheckOrder {
	private started = 0;
	private drawn = 0;

	/** The number of a check that starts now. */
	start(): number {
		return ++this.started;
	}

	/** Whether check `seq` may draw. True records that it drew. */
	mayDraw(seq: number): boolean {
		if (seq <= this.drawn) return false;
		this.drawn = seq;
		return true;
	}
}

export function screenFor(check: SetupCheck): Screen {
	const step = nextStep(check);
	if ((step === "brew" || step === "prosefix") && check.error?.kind === "bad-location") return "location";
	if ((step === "model" || step === "ready") && check.error) return "error";
	return step;
}
