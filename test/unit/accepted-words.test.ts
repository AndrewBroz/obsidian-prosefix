import { describe, expect, it } from "vitest";
import {
	ACCEPT_FILE, AcceptedWords, acceptEntries, dictionaryWord, readAcceptFile, vaultPath, withAcceptFile,
} from "../../src/accepted-words";
import type { ReviewItem } from "../../src/prosefix/contract";
import { MemoryAdapter } from "./memory-adapter";

const item = (check: string): ReviewItem => ({ pass: "proofix", line: 1, kind: "alert", check, message: "" });

describe("dictionaryWord", () => {
	it("takes the word of a spelling item", () => {
		for (const check of ["spelling", "typos", "MORFOLOGIK_RULE_EN_GB", "Spelling.Typo"]) {
			expect(dictionaryWord(item(check), " Zettelkasten ")).toBe("Zettelkasten");
		}
	});

	it("takes words with apostrophes, dots, hyphens and digits", () => {
		for (const word of ["O’Brien", "e.g.", "co-op", "mp3", "café"]) expect(dictionaryWord(item("spelling"), word)).toBe(word);
	});

	it("takes the word a spelling change replaced, but not a variety's spelling", () => {
		expect(dictionaryWord({ check: "Typos" }, "Neovim")).toBe("Neovim");
		expect(dictionaryWord({ check: "Spelling.Variant" }, "color")).toBeNull();
		expect(dictionaryWord({ check: "Spelling.USVariant" }, "colour")).toBeNull();
	});

	it("leaves other checks, phrases and missing words alone", () => {
		expect(dictionaryWord(item("ambiguous"), "licence")).toBeNull();
		expect(dictionaryWord(item("capitals"), "york")).toBeNull();
		expect(dictionaryWord(item("spelling"), "two words")).toBeNull();
		expect(dictionaryWord(item("spelling"), "123")).toBeNull();
		expect(dictionaryWord(item("spelling"), undefined)).toBeNull();
		expect(dictionaryWord(item("spelling"), "a".repeat(65))).toBeNull();
	});
});

describe("acceptEntries", () => {
	it("skips blank lines and comments", () => {
		expect(acceptEntries("# house terms\nObsidian\r\n\n  Zettelkasten  \n")).toEqual(["Obsidian", "Zettelkasten"]);
	});
});

describe("readAcceptFile", () => {
	it("reads basic and literal strings, with comments after", () => {
		expect(readAcceptFile('target = "uk"\naccept_file = "words.txt" # mine\n', null, "p")).toBe("words.txt");
		expect(readAcceptFile("accept_file = 'a\\b.txt'\n", null, "p")).toBe("a\\b.txt");
		expect(readAcceptFile('"accept_file" = "q.txt"\n', null, "p")).toBe("q.txt");
	});

	it("reads only the table asked for", () => {
		const toml = '[project]\naccept_file = "no.txt"\n[tool.prosefix]\naccept_file = "yes.txt"\n';
		expect(readAcceptFile(toml, "tool.prosefix", "p")).toBe("yes.txt");
		expect(readAcceptFile(toml, null, "p")).toBeNull();
		expect(readAcceptFile("[tool.other]\n", "tool.prosefix", "p")).toBeNull();
	});

	it("refuses a value it can't read", () => {
		expect(() => readAcceptFile('accept_file = """x"""\n', null, "prosefix.toml")).toThrow(/Can't read accept_file in prosefix.toml/);
	});
});

describe("withAcceptFile", () => {
	it("adds the key at the end of the top level, before the first table", () => {
		expect(withAcceptFile('target = "uk"\n\n[extra]\nx = 1\n', null, ACCEPT_FILE))
			.toBe('target = "uk"\naccept_file = ".prosefix/accept.txt"\n\n[extra]\nx = 1\n');
	});

	it("adds the key after a value that spans lines", () => {
		expect(withAcceptFile('accept = [\n  "a",\n]\n', null, "w.txt")).toBe('accept = [\n  "a",\n]\naccept_file = "w.txt"\n');
	});

	it("adds the key to pyproject's table, and keeps CRLF", () => {
		expect(withAcceptFile('[tool.prosefix]\r\ntarget = "us"\r\n\r\n[tool.ruff]\r\n', "tool.prosefix", "w.txt"))
			.toBe('[tool.prosefix]\r\ntarget = "us"\r\naccept_file = "w.txt"\r\n\r\n[tool.ruff]\r\n');
	});

	it("writes a new file", () => {
		expect(withAcceptFile("", null, ACCEPT_FILE)).toBe('accept_file = ".prosefix/accept.txt"\n');
	});
});

describe("vaultPath", () => {
	it("normalizes a path inside the vault", () => {
		expect(vaultPath("./.prosefix//accept.txt", "p")).toBe(".prosefix/accept.txt");
		expect(vaultPath("a/../b.txt", "p")).toBe("b.txt");
	});

	it("refuses a path outside the vault", () => {
		for (const name of ["/etc/words", "../words.txt", "a/../../w", "C:/w.txt", "."]) {
			expect(() => vaultPath(name, "prosefix.toml")).toThrow(/inside the vault/);
		}
	});
});

describe("AcceptedWords", () => {
	it("creates prosefix.toml and the accept file for the first word", async () => {
		const files = new MemoryAdapter();
		const words = new AcceptedWords(files);
		expect(await words.read()).toBe("");
		expect(await words.add("Zettelkasten")).toBe(true);
		expect(files.files.get("prosefix.toml")).toBe('accept_file = ".prosefix/accept.txt"\n');
		expect(files.files.get(".prosefix/accept.txt")).toBe("Zettelkasten\n");
		expect(await words.add("Zettelkasten")).toBe(false);
		expect(await words.read()).toBe("Zettelkasten\n");
	});

	it("adds the key to a settings file without it, and keeps the rest", async () => {
		const files = new MemoryAdapter();
		files.files.set(".prosefix.toml", 'target = "uk"\n');
		await new AcceptedWords(files).add("Obsidian");
		expect(files.files.has("prosefix.toml")).toBe(false);
		expect(files.files.get(".prosefix.toml")).toBe('target = "uk"\naccept_file = ".prosefix/accept.txt"\n');
	});

	it("uses the file the settings name, and leaves the settings as they are", async () => {
		const files = new MemoryAdapter();
		const toml = 'accept_file = "words/house.txt"\n';
		files.files.set("prosefix.toml", toml);
		files.dirs.add("words");
		files.files.set("words/house.txt", "# terms\nObsidian");
		const words = new AcceptedWords(files);
		await words.add("Zettelkasten");
		expect(files.files.get("prosefix.toml")).toBe(toml);
		expect(files.files.get("words/house.txt")).toBe("# terms\nObsidian\nZettelkasten\n");
	});

	it("uses pyproject.toml's [tool.prosefix] table", async () => {
		const files = new MemoryAdapter();
		files.files.set("pyproject.toml", '[project]\nname = "notes"\n\n[tool.prosefix]\ntarget = "us"\n');
		await new AcceptedWords(files).add("Obsidian");
		expect(files.files.get("pyproject.toml")).toBe('[project]\nname = "notes"\n\n[tool.prosefix]\ntarget = "us"\naccept_file = ".prosefix/accept.txt"\n');
		expect(files.files.has("prosefix.toml")).toBe(false);
	});

	it("creates prosefix.toml beside a pyproject.toml without prosefix settings", async () => {
		const files = new MemoryAdapter();
		files.files.set("pyproject.toml", '[project]\nname = "notes"\n');
		await new AcceptedWords(files).add("Obsidian");
		expect(files.files.get("prosefix.toml")).toBe('accept_file = ".prosefix/accept.txt"\n');
	});

	it("refuses to hide pyproject settings it can't edit", async () => {
		const files = new MemoryAdapter();
		files.files.set("pyproject.toml", 'tool.prosefix.target = "uk"\n');
		await expect(new AcceptedWords(files).add("Obsidian")).rejects.toThrow(/by hand/);
		expect(files.files.has("prosefix.toml")).toBe(false);
	});

	it("keeps both of two quick adds", async () => {
		const files = new MemoryAdapter();
		const words = new AcceptedWords(files);
		await Promise.all([words.add("one"), words.add("two")]);
		expect(files.files.get(".prosefix/accept.txt")).toBe("one\ntwo\n");
	});

	it("writes the settings' text, and creates nothing for empty text", async () => {
		const files = new MemoryAdapter();
		const words = new AcceptedWords(files);
		await words.write("  \n");
		expect(files.files.size).toBe(0);
		await words.write("Obsidian\n# a comment\nZettelkasten");
		expect(files.files.get(".prosefix/accept.txt")).toBe("Obsidian\n# a comment\nZettelkasten\n");
		await words.write("");
		expect(files.files.get(".prosefix/accept.txt")).toBe("");
	});
});
