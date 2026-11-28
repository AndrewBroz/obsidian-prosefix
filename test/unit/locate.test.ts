import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildEnv, findExecutable, MAC_DIRS, parseEnvLines, parseVersion, searchPath, versionAtLeast,
} from "../../src/prosefix/locate";

describe("searchPath", () => {
	it("puts extras first, then PATH, then the Mac dirs and ~/.local/bin, without duplicates", () => {
		const env = { PATH: ["/usr/bin", "/opt/homebrew/bin", "/extra"].join(delimiter) };
		expect(searchPath(env, ["/extra", "/mine"], "/home/x")).toEqual([
			"/extra", "/mine", "/usr/bin", "/opt/homebrew/bin", "/usr/local/bin", "/home/x/.local/bin",
		]);
		expect(MAC_DIRS).toEqual(["/opt/homebrew/bin", "/usr/local/bin"]);
	});

	it("copes with no PATH", () => {
		expect(searchPath({}, [], "/h")).toEqual([...MAC_DIRS, "/h/.local/bin"]);
	});
});

describe("buildEnv", () => {
	it("keeps other variables, sets PATH and lets extras override", () => {
		const env = buildEnv({ PATH: "/usr/bin", A: "1", B: "2" }, ["/x"], { B: "3", C: "4" }, "/h");
		expect(env.A).toBe("1");
		expect(env.B).toBe("3");
		expect(env.C).toBe("4");
		expect(env.PATH).toBe(["/x", "/usr/bin", ...MAC_DIRS, "/h/.local/bin"].join(delimiter));
	});
});

describe("findExecutable", () => {
	function dirWith(name: string, mode: number): string {
		const dir = mkdtempSync(join(tmpdir(), "locate-"));
		writeFileSync(join(dir, name), "#!/bin/sh\n");
		chmodSync(join(dir, name), mode);
		return dir;
	}

	it("prefers the configured path when executable", async () => {
		const dir = dirWith("prosefix", 0o755);
		const other = dirWith("prosefix", 0o755);
		expect(await findExecutable("prosefix", [other], join(dir, "prosefix"))).toBe(join(dir, "prosefix"));
	});

	it("falls back to the search dirs, skipping non-executables", async () => {
		const plain = dirWith("prosefix", 0o644);
		const good = dirWith("prosefix", 0o755);
		expect(await findExecutable("prosefix", [plain, good], "/nonexistent/prosefix")).toBe(join(good, "prosefix"));
	});

	it("skips a directory, even one the user may enter", async () => {
		const dir = mkdtempSync(join(tmpdir(), "locate-"));
		mkdirSync(join(dir, "prosefix"));
		const good = dirWith("prosefix", 0o755);
		expect(await findExecutable("prosefix", [dir, good], join(dir, "prosefix"))).toBe(join(good, "prosefix"));
	});

	it("follows a symlink to an executable", async () => {
		const good = dirWith("prosefix", 0o755);
		const links = mkdtempSync(join(tmpdir(), "locate-"));
		symlinkSync(join(good, "prosefix"), join(links, "prosefix"));
		expect(await findExecutable("prosefix", [links])).toBe(join(links, "prosefix"));
	});

	it("returns null when nothing is found", async () => {
		expect(await findExecutable("prosefix", [mkdtempSync(join(tmpdir(), "locate-"))])).toBeNull();
	});
});

describe("parseEnvLines", () => {
	it("reads KEY=value lines and ignores blanks and comments", () => {
		const text = "# comment\n\nFOO=bar\n  BAZ = a=b \nbad line\n=novalue\n";
		expect(parseEnvLines(text)).toEqual({ FOO: "bar", BAZ: "a=b" });
	});
});

describe("versions", () => {
	it("compares numerically", () => {
		expect(versionAtLeast("0.3.0", "0.3.0")).toBe(true);
		expect(versionAtLeast("0.10.0", "0.3.0")).toBe(true);
		expect(versionAtLeast("0.2.9", "0.3.0")).toBe(false);
		expect(versionAtLeast("1.0", "0.3.0")).toBe(true);
	});

	it("compares pre-releases by their release", () => {
		expect(versionAtLeast("0.4.0rc1", "0.3.0")).toBe(true);
		expect(versionAtLeast("0.4.0.dev1", "0.3.0")).toBe(true);
		expect(versionAtLeast("0.3.0rc1", "0.3.0")).toBe(false);
		expect(versionAtLeast("0.3.0.dev1", "0.3.0")).toBe(false);
		expect(versionAtLeast("0.3.0.post1", "0.3.0")).toBe(true);
		expect(versionAtLeast("0.2.9rc1", "0.3.0")).toBe(false);
	});

	it("parses the version output", () => {
		expect(parseVersion("prosefix 0.3.0\n")).toBe("0.3.0");
		expect(parseVersion("prosefix 0.4.0rc1\n")).toBe("0.4.0rc1");
		expect(parseVersion("prosefix 0.4.0.dev1")).toBe("0.4.0.dev1");
		expect(parseVersion("prosefix 0.4.0b2")).toBe("0.4.0b2");
		expect(parseVersion("prosefix 0.3.0.post1")).toBe("0.3.0.post1");
		expect(parseVersion("prosefix 0.4.0-nightly")).toBeNull();
		expect(parseVersion("something else")).toBeNull();
	});
});
