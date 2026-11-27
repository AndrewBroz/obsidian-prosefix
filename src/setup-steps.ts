// Which setup step comes next. Kept free of runtime imports from obsidian so vitest can load it.
import type { DoctorReport } from "./prosefix/contract";
import { MIN_VERSION, versionAtLeast } from "./prosefix/locate";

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
