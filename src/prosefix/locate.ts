// Finds the prosefix executable and builds the environment it runs in. Obsidian starts with a minimal PATH,
// so the usual Homebrew and pip locations are added.
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";

export const MAC_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];
/**
 * The first prosefix release with the JSON contract this plugin reads. Its `--settings` names the guide "Automatic"
 * means for a note.
 */
export const MIN_VERSION = "0.6.0";

export function searchPath(env: NodeJS.ProcessEnv, extraPath: string[], home: string): string[] {
	const fromEnv = (env.PATH ?? "").split(delimiter).filter(Boolean);
	const all = [...extraPath, ...fromEnv, ...MAC_DIRS, join(home, ".local", "bin")];
	return [...new Set(all)];
}

export function buildEnv(
	base: NodeJS.ProcessEnv,
	extraPath: string[],
	extraEnv: Record<string, string>,
	home: string,
): NodeJS.ProcessEnv {
	return { ...base, PATH: searchPath(base, extraPath, home).join(delimiter), ...extraEnv };
}

/** A regular file the user may run. `stat` follows symlinks, as Homebrew's links need. A directory is never one. */
async function isExecutable(path: string): Promise<boolean> {
	try {
		if (!(await stat(path)).isFile()) return false;
		await access(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export async function findExecutable(name: string, dirs: string[], configured?: string): Promise<string | null> {
	if (configured && (await isExecutable(configured))) return configured;
	for (const dir of dirs) {
		const candidate = join(dir, name);
		if (await isExecutable(candidate)) return candidate;
	}
	return null;
}

/** Reads `KEY=value` lines. Blank lines and lines starting with `#` are ignored. */
export function parseEnvLines(text: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		const eq = line.indexOf("=");
		if (eq <= 0) continue;
		env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
	}
	return env;
}

/**
 * Reads the version from `prosefix 0.3.0`. PEP 440 pre-, post- and development releases count too, such as
 * `0.4.0rc1`, `0.4.0b2`, `0.4.0.dev1` or `0.3.0.post1`.
 */
export function parseVersion(stdout: string): string | null {
	return /^prosefix (\d+(?:\.\d+)*(?:[._-]?(?:a|b|c|rc|alpha|beta|pre|preview|dev|post)\d*)*)\s*$/im.exec(stdout)?.[1] ?? null;
}

/** A version's release numbers, and whether it is a pre-release or development release, which come before it. */
function splitVersion(v: string): { release: number[]; early: boolean } {
	const [, release = "", rest = ""] = /^(\d+(?:\.\d+)*)(.*)$/.exec(v) ?? [];
	return { release: release.split(".").map(Number), early: /^[._-]?(?:a|b|c|rc|alpha|beta|pre|preview|dev)/i.test(rest) };
}

/**
 * Compares by the release numbers. A pre-release of a newer release counts (0.4.0rc1 is at least 0.3.0), but a
 * pre-release of `min` itself is below it (0.3.0rc1 is older than 0.3.0), as PEP 440 orders them. A post-release
 * counts as its release.
 */
export function versionAtLeast(v: string, min: string): boolean {
	const a = splitVersion(v);
	const b = splitVersion(min);
	for (let i = 0; i < Math.max(a.release.length, b.release.length); i++) {
		const diff = (a.release[i] ?? 0) - (b.release[i] ?? 0);
		if (diff !== 0) return diff > 0;
	}
	return !a.early || b.early;
}
