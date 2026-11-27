// Finds the prosefix executable and builds the environment it runs in. Obsidian starts with a minimal PATH,
// so the usual Homebrew and pip locations are added.
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, join } from "node:path";

export const MAC_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];
/** The first prosefix release with the JSON contract this plugin reads. */
export const MIN_VERSION = "0.3.0";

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

async function isExecutable(path: string): Promise<boolean> {
	try {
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

/** Reads the version from `prosefix 0.3.0`. */
export function parseVersion(stdout: string): string | null {
	return /^prosefix (\d+(?:\.\d+)*)\s*$/m.exec(stdout)?.[1] ?? null;
}

export function versionAtLeast(v: string, min: string): boolean {
	const a = v.split(".").map(Number);
	const b = min.split(".").map(Number);
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) return diff > 0;
	}
	return true;
}
