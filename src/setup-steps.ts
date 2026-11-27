// Which setup step comes next, and the commands it shows.
// Kept free of runtime imports from obsidian so vitest can load it.
import { dirname } from "node:path";
import type { ProsefixError } from "./prosefix/cli";
import type { DoctorReport } from "./prosefix/contract";
import { MIN_VERSION, versionAtLeast } from "./prosefix/locate";

/** Homebrew's official install command, from brew.sh. */
export const BREW_INSTALL = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';
export const PROSEFIX_INSTALL = "brew install andrewbroz/tap/prosefix";
export const PROSEFIX_UPGRADE = "brew upgrade prosefix";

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
	// A prosefix that can't report its version predates the contract.
	if (!s.version || !versionAtLeast(s.version, MIN_VERSION)) return "upgrade";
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
export function upgradeCommand(check: SetupCheck): string {
	const brewDir = check.brewPath ? dirname(check.brewPath) : null;
	const fromBrew = brewDir !== null && check.prosefixPath !== null && dirname(check.prosefixPath) === brewDir;
	return fromBrew ? withBrew(PROSEFIX_UPGRADE, check.brewPath) : "uv tool upgrade prosefix";
}

/** What the wizard shows: a step, or a screen for a wrong prosefix location or a prosefix that fails. */
export type Screen = SetupStep | "location" | "error";

export function screenFor(check: SetupCheck): Screen {
	const step = nextStep(check);
	if ((step === "brew" || step === "prosefix") && check.error?.kind === "bad-location") return "location";
	if ((step === "model" || step === "ready") && check.error) return "error";
	return step;
}
