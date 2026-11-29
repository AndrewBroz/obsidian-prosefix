import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type {
	DecideResult,
	DoctorReport,
	EndpointCheck,
	FileLine,
	SettingsReport,
	SetupResult,
	SummaryLine,
} from "../../src/prosefix/contract";
import { isQuestion } from "../../src/prosefix/contract";

const FAKE_DIR = resolve(__dirname, "../fixtures/fake-prosefix");
const FAKE = join(FAKE_DIR, "prosefix");

interface Run {
	status: number | null;
	stdout: string;
	state: string;
}

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "fake-prosefix-test-"));
}

function run(args: string[], opts: { input?: string; state?: string; env?: Record<string, string> } = {}): Run {
	const state = opts.state ?? tempDir();
	const res = spawnSync(FAKE, args, {
		input: opts.input ?? "",
		encoding: "utf8",
		env: { ...process.env, FAKE_PROSEFIX_STATE: state, ...opts.env },
	});
	return { status: res.status, stdout: res.stdout, state };
}

function lines(stdout: string): unknown[] {
	return stdout.trim().split("\n").map((l) => JSON.parse(l) as unknown);
}

/** A folder holding a copy of each fixture note's original text, as `<name>.md`. */
function vault(): string {
	const dir = tempDir();
	for (const name of ["essay", "notes", "broken", "off"]) {
		const note = JSON.parse(readFileSync(join(FAKE_DIR, "notes", `${name}.json`), "utf8")) as { original?: string };
		writeFileSync(join(dir, `${name}.md`), note.original ?? "Some text.\n");
	}
	return dir;
}

function fileLines(stdout: string): FileLine[] {
	return lines(stdout).filter((l) => (l as { type: string }).type === "file") as FileLine[];
}

describe("fake prosefix", () => {
	it("is executable", () => {
		expect(statSync(FAKE).mode & 0o111).not.toBe(0);
		expect(run(["--version"]).stdout.trim()).toBe("prosefix 0.7.0");
		expect(run(["--version"], { env: { FAKE_PROSEFIX_VERSION: "0.4.1" } }).stdout.trim()).toBe("prosefix 0.4.1");
	});

	it("reports each note's settings, with the guide for its target", () => {
		const dir = vault();
		writeFileSync(join(dir, "uk.md"), "---\nlang: en-GB\n---\nText.\n");
		const report = JSON.parse(run(["--settings", "--json", dir]).stdout) as SettingsReport;
		const guides: Record<string, string> = Object.fromEntries(report.files.map((f) => [f.path.split("/").pop() ?? "", f.settings.guide]));
		expect(guides["uk.md"]).toBe("oxford");
		expect(Object.values(guides).filter((g) => g === "chicago").length).toBeGreaterThan(0);
		const forced = JSON.parse(run(["--settings", "--json", "--target", "uk", "--style", "ap", dir]).stdout) as SettingsReport;
		expect(new Set(forced.files.map((f) => `${f.settings.guide} ${f.settings.style_source}`))).toEqual(new Set(["ap flag"]));
	});

	it("streams one line per file and a summary", () => {
		const dir = vault();
		const out = lines(run(["--json-lines", dir]).stdout) as (FileLine | SummaryLine)[];
		const files = out.slice(0, -1) as FileLine[];
		const byName: Record<string, FileLine | undefined> = {};
		for (const f of files) byName[f.path.split("/").pop() ?? ""] = f;
		expect(files).toHaveLength(4);
		expect(byName["essay.md"]?.status).toBe("changed");
		expect(byName["essay.md"]?.changes).toHaveLength(2);
		expect(byName["essay.md"]?.review?.filter(isQuestion)).toHaveLength(2);
		expect(byName["notes.md"]?.status).toBe("changed");
		expect(Object.keys(byName["broken.md"] ?? {}).sort()).toEqual(["path", "reason", "settings", "status", "type"]);
		expect(byName["broken.md"]?.status).toBe("error");
		expect(byName["off.md"]?.status).toBe("skipped");
		const summary = out[out.length - 1] as SummaryLine;
		expect(summary.type).toBe("summary");
		expect(summary.schema).toBe(1);
		expect(summary.prosefix).toBe("0.7.0");
		expect(summary.endpoint).toEqual({ url: "http://localhost:11434/v1", model: "small-1", source: "fake", error: null });
		expect(summary.skipped[0]).toEqual({ what: "languagetool", why: "not installed", fix: "brew install languagetool" });
	});

	it("puts the question offsets into the output, after an emoji", () => {
		const dir = vault();
		const essay = fileLines(run(["--json-lines", dir]).stdout).find((f) => f.path.endsWith("essay.md"));
		for (const q of essay?.review?.filter(isQuestion) ?? []) {
			expect(q.options).toContain(essay?.output?.slice(q.start, q.end));
		}
		const first = essay?.review?.filter(isQuestion)[0];
		expect(first?.suggestion).toBe("licence");
		expect(essay?.review?.filter(isQuestion)[1]?.suggestion).toBeNull();
		const original = (JSON.parse(readFileSync(join(FAKE_DIR, "notes", "essay.json"), "utf8")) as { original: string }).original;
		expect(essay?.input_sha256).toBe(createHash("sha256").update(original, "utf8").digest("hex"));
	});

	it("gives every question a rule, for each kind of question", () => {
		const dir = vault();
		const rules = JSON.parse(readFileSync(join(FAKE_DIR, "notes", "rules.json"), "utf8")) as { original: string };
		writeFileSync(join(dir, "rules.md"), rules.original);
		const questions = fileLines(run(["--json-lines", dir]).stdout).flatMap((f) => (f.review ?? []).filter(isQuestion));
		expect(questions.map((q) => q.check).sort()).toEqual(
			["ambiguous", "ambiguous", "ambiguous", "doubled-word", "punctuation", "serial-comma"],
		);
		for (const q of questions) expect(q.explain?.trim()).toBeTruthy();
	});

	it("writes prosefix's messages and reasons", () => {
		const dir = vault();
		const questions = (env: Record<string, string>, args: string[] = []) => {
			const out = lines(run(["--json-lines", ...args, join(dir, "essay.md")], { env }).stdout);
			const file = out[0] as FileLine;
			return { questions: file.review?.filter(isQuestion) ?? [], summary: out[1] as SummaryLine };
		};
		const now = questions({});
		expect(now.questions.map((q) => q.message)).toEqual([
			"Keep 'license', or change it to 'licence'?", "Keep 'practise', or change it to 'practice'?",
		]);
		expect(questions({}, ["--llm", "cached"]).questions.map((q) => q.reason)).toEqual(["noun sense", "no model configured"]);
		const failed = questions({ FAKE_PROSEFIX_MODEL_ERROR: "Cannot connect" });
		expect(failed.questions.map((q) => [q.suggestion, q.reason])).toEqual([[null, "model error"], [null, "model error"]]);
		expect(failed.summary.endpoint?.error).toBe("custom returned HTTP 500: Cannot connect");
	});

	it("drops suggestions with --llm none", () => {
		const dir = vault();
		const essay = fileLines(run(["--json-lines", "--llm", "none", dir]).stdout).find((f) => f.path.endsWith("essay.md"));
		for (const q of essay?.review?.filter(isQuestion) ?? []) {
			expect(q.suggestion).toBeNull();
			expect(q.confidence).toBeNull();
		}
	});

	it("walks directories for markdown, skipping dot-directories", () => {
		const dir = vault();
		const sub = join(dir, ".obsidian");
		cpSync(join(dir, "essay.md"), join(sub, "essay.md"), { recursive: true });
		cpSync(join(dir, "essay.md"), join(dir, "readme.txt"));
		const paths = fileLines(run(["--json-lines", dir]).stdout).map((f) => f.path.split("/").pop());
		expect(paths.sort()).toEqual(["broken.md", "essay.md", "notes.md", "off.md"]);
	});

	it("reports settled output", () => {
		const dir = vault();
		const state = tempDir();
		const first = fileLines(run(["--json-lines", dir], { state }).stdout).find((f) => f.path.endsWith("essay.md"));
		writeFileSync(join(dir, "essay.md"), first?.output ?? "");
		const second = fileLines(run(["--json-lines", dir], { state }).stdout).find((f) => f.path.endsWith("essay.md"));
		expect(second?.status).toBe("unchanged");
		expect(second?.changes).toEqual([]);
		expect(second?.review?.filter(isQuestion).map((q) => q.key)).toEqual(
			first?.review?.filter(isQuestion).map((q) => q.key),
		);
	});

	it("reports the user's edit as one change", () => {
		const dir = vault();
		const state = tempDir();
		const path = join(dir, "essay.md");
		const first = fileLines(run(["--json-lines", path], { state }).stdout)[0];
		writeFileSync(path, (first?.output ?? "").replace("review.", "review of it."));
		const second = fileLines(run(["--json-lines", path], { state }).stdout)[0];
		expect(second?.status).toBe("changed");
		expect(second?.changes).toHaveLength(1);
		expect(second?.changes?.[0]).toMatchObject({ id: "u1", pass: "adjudicate", decided_by: "user" });
	});

	it("decide then cached re-run removes the answer and moves offsets", () => {
		const dir = vault();
		const state = tempDir();
		const path = join(dir, "essay.md");
		const first = fileLines(run(["--json-lines", path], { state }).stdout)[0];
		const [q1, q2] = first?.review?.filter(isQuestion) ?? [];
		if (!q1 || !q2 || q1.start === undefined || q1.end === undefined || q2.start === undefined) throw new Error("no questions");
		const choice = q1.options?.[1] ?? "";
		const body = JSON.stringify({ decisions: [{ path, key: q1.key, choice }] });
		const decided = run(["--decide"], { input: body, state });
		expect(decided.status).toBe(0);
		const result = JSON.parse(decided.stdout) as DecideResult;
		expect(result).toEqual({ written: 1, forgotten: 0, keys: ["3b9e0c1d2a4f5e6a7b8c9d0e"], caches: [join(state, "cache.json")] });
		writeFileSync(path, first?.output ?? "");
		const second = fileLines(run(["--json-lines", "--llm", "cached", path], { state }).stdout)[0];
		const remaining = second?.review?.filter(isQuestion) ?? [];
		expect(remaining.map((q) => q.key)).toEqual([q2.key]);
		expect(remaining[0]?.start).toBe(q2.start + (choice.length - (q1.end - q1.start)));
		expect(second?.output?.slice(remaining[0]?.start, remaining[0]?.end)).toBe("practise");
		expect(second?.output).toContain(choice);
	});

	it("applies KEEP and custom text choices", () => {
		const dir = vault();
		const state = tempDir();
		const path = join(dir, "essay.md");
		const first = fileLines(run(["--json-lines", path], { state }).stdout)[0];
		const [q1, q2] = first?.review?.filter(isQuestion) ?? [];
		const body = JSON.stringify({
			decisions: [
				{ path, key: q1?.key, choice: "KEEP" },
				{ path, key: q2?.key, choice: { text: "rehearse" } },
			],
		});
		expect(run(["--decide"], { input: body, state }).status).toBe(0);
		const cached = fileLines(run(["--json-lines", "--llm", "cached", path], { state }).stdout)[0];
		expect(cached?.review?.filter(isQuestion)).toHaveLength(0);
		expect(cached?.output).toContain("license for");
		expect(cached?.output).toContain("rehearse the speech");
	});

	it("decide rejects malformed input", () => {
		for (const input of ["not json", "{}", JSON.stringify({ decisions: [{ path: "/a.md", key: "k" }] })]) {
			const res = run(["--decide"], { input });
			expect(res.status).toBe(2);
			expect(JSON.parse(res.stdout)).toHaveProperty("error");
		}
	});

	it("decide stores word and options, and rejects them of the wrong kind", () => {
		const state = tempDir();
		const good = { path: "/a.md", key: "k", choice: "licence", word: "licence", options: ["licence", "license"] };
		expect(run(["--decide"], { input: JSON.stringify({ decisions: [good] }), state }).status).toBe(0);
		const cache = JSON.parse(readFileSync(join(state, "cache.json"), "utf8")) as Record<string, Record<string, unknown>>;
		expect(cache["/a.md"]?.k).toEqual({ choice: "licence", word: "licence", options: ["licence", "license"] });
		for (const bad of [{ ...good, word: 3 }, { ...good, options: "licence" }, { ...good, options: ["a", 1] }]) {
			const res = run(["--decide"], { input: JSON.stringify({ decisions: [bad] }) });
			expect(res.status).toBe(2);
			expect(JSON.parse(res.stdout)).toHaveProperty("error");
		}
	});

	it("carries an answer over to an open question with the same word and options", () => {
		const dir = vault();
		const state = tempDir();
		const path = join(dir, "essay.md");
		const first = fileLines(run(["--json-lines", path], { state }).stdout)[0];
		const practise = first?.review?.filter(isQuestion).find((q) => q.options?.includes("practise"));
		// An answer saved under a key the note no longer has, as when another answer changed the sentence.
		const moved = { path, key: "old-key", choice: "practice", word: "practise", options: ["practice", "practise"] };
		const other = { path, key: "older-key", choice: "license", word: "licence", options: ["licence", "colour"] };
		expect(run(["--decide"], { input: JSON.stringify({ decisions: [moved, other] }), state }).status).toBe(0);
		writeFileSync(path, first?.output ?? "");
		const second = fileLines(run(["--json-lines", "--llm", "cached", path], { state }).stdout)[0];
		const left = second?.review?.filter(isQuestion) ?? [];
		expect(left.map((q) => q.key)).not.toContain(practise?.key);
		expect(second?.output).toContain("Please practice the speech");
		// Options that differ don't match, so the licence question stays open.
		expect(left.map((q) => q.message)).toEqual(["Keep 'license', or change it to 'licence'?"]);
	});

	it("setup without a key keeps the saved key for the same URL only", () => {
		const state = tempDir();
		const url = "https://api.example.com/v1";
		run(["--setup", "--url", url, "--model", "small-1", "--key-stdin", "--json"], { input: "sk-secret\n", state });
		const same = run(["--setup", "--url", url, "--model", "large-2", "--json"], { state });
		expect(same.status).toBe(0);
		const config = readFileSync(join(state, "config.toml"), "utf8");
		expect(config).toContain("sk-secret");
		expect(config).toContain("large-2");
		const other = run(["--setup", "--url", "https://other.example.com/v1", "--model", "small-1", "--json"], { state });
		expect(other.status).toBe(1);
		expect(readFileSync(join(state, "config.toml"), "utf8")).toContain("large-2");
	});

	it("check-endpoint without a key uses the saved key for the saved URL", () => {
		const state = tempDir();
		const url = "https://api.example.com/v1";
		run(["--setup", "--url", url, "--key-stdin", "--json"], { input: "sk-secret\n", state });
		const keyed = run(["--check-endpoint", "--json", "--url", url], { state });
		expect(keyed.status).toBe(0);
		expect((JSON.parse(keyed.stdout) as EndpointCheck).models).toEqual(["large-2", "small-1"]);
		expect(run(["--check-endpoint", "--json", "--url", "https://other.example.com/v1"], { state }).status).toBe(1);
	});

	it("doctor reports a missing tool", () => {
		const report = JSON.parse(run(["--doctor", "--json"]).stdout) as DoctorReport;
		const lt = report.tools.find((t) => t.name === "languagetool");
		expect(lt?.found).toBe(false);
		expect(lt?.fix).toBe("brew install languagetool");
		expect(report.endpoint.found).toBe(true);
	});

	it("doctor can load the no-model fixture", () => {
		const out = run(["--doctor", "--json"], { env: { FAKE_PROSEFIX_DOCTOR: "doctor-no-model" } });
		const report = JSON.parse(out.stdout) as DoctorReport;
		expect(report.tools.every((t) => t.found)).toBe(true);
		expect(report.endpoint.found).toBe(false);
	});

	it("doctor can report a model it can't use", () => {
		const out = run(["--doctor", "--json"], { env: { FAKE_PROSEFIX_DOCTOR: "doctor-model-error" } });
		const { endpoint } = JSON.parse(out.stdout) as DoctorReport;
		expect(endpoint).toMatchObject({ found: false, url: "https://llm.example.test/v1", model: "served-model" });
		expect(endpoint.error).toBeTruthy();
	});

	it("check-endpoint lists only FAKE_PROSEFIX_MODELS, all with one date", () => {
		const env = { FAKE_PROSEFIX_MODELS: "stale-model,other" };
		const check = JSON.parse(run(["--check-endpoint", "--json", "--url", "http://localhost:1234/v1"], { env }).stdout) as EndpointCheck;
		expect(check.models).toEqual(["stale-model", "other"]);
		expect(new Set(check.model_info?.map((m) => m.created))).toEqual(new Set([1677610602]));
	});

	it("check-endpoint reads the key from stdin", () => {
		const state = tempDir();
		const res = run(["--check-endpoint", "--json", "--url", "https://api.example.com/v1", "--key-stdin"], {
			input: "sk-secret\n",
			state,
		});
		expect(res.status).toBe(0);
		const check = JSON.parse(res.stdout) as EndpointCheck;
		expect(check).toMatchObject({ ok: true, models: ["large-2", "small-1"], latency_ms: 12, error: null });
		const log = readFileSync(join(state, "calls.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { argv: string[]; stdin: string });
		expect(log).toHaveLength(1);
		expect(log[0]?.argv.join(" ")).not.toContain("sk-secret");
		expect(log[0]?.stdin).toContain("sk-secret");
		expect(res.stdout).not.toContain("sk-secret");
	});

	it("check-endpoint fails without a key, on bad URLs and when ollama is down", () => {
		const noKey = run(["--check-endpoint", "--json", "--url", "https://api.example.com/v1"]);
		expect(noKey.status).toBe(1);
		expect((JSON.parse(noKey.stdout) as EndpointCheck).error).toBe("The server refused the key.");
		expect(run(["--check-endpoint", "--json", "--url", "http://localhost:1/bad"]).status).toBe(1);
		const down = run(["--check-endpoint", "--json", "--url", "http://localhost:11434/v1"]);
		expect(down.status).toBe(1);
		expect((JSON.parse(down.stdout) as EndpointCheck).error).toBe("Could not connect.");
		const up = run(["--check-endpoint", "--json", "--url", "http://localhost:11434/v1"], {
			env: { FAKE_PROSEFIX_OLLAMA: "1" },
		});
		expect(up.status).toBe(0);
		expect(run(["--check-endpoint", "--json", "--url", "http://ollama-down/v1"]).status).toBe(1);
	});

	it("setup writes config only when the check passes", () => {
		const failed = run(["--setup", "--url", "https://api.example.com/v1", "--json"]);
		expect(failed.status).toBe(1);
		expect(existsSync(join(failed.state, "config.toml"))).toBe(false);
		expect((JSON.parse(failed.stdout) as SetupResult).ok).toBe(false);

		const state = tempDir();
		const ok = run(["--setup", "--url", "https://api.example.com/v1", "--model", "large-2", "--key-stdin", "--json"], {
			input: "sk-secret\n",
			state,
		});
		expect(ok.status).toBe(0);
		const result = JSON.parse(ok.stdout) as SetupResult;
		expect(result).toEqual({
			ok: true,
			written: join(state, "config.toml"),
			url: "https://api.example.com/v1",
			model: "large-2",
			error: null,
		});
		const config = readFileSync(join(state, "config.toml"), "utf8");
		expect(config).toContain("sk-secret");
		expect(statSync(join(state, "config.toml")).mode & 0o777).toBe(0o600);
		expect(ok.stdout).not.toContain("sk-secret");
	});

	it("stdin mode", () => {
		const dir = vault();
		const path = join(dir, "essay.md");
		const note = JSON.parse(readFileSync(join(FAKE_DIR, "notes", "essay.json"), "utf8")) as { original: string };
		const out = lines(run(["--json-lines", "-", "--stdin-filename", path], { input: note.original }).stdout);
		expect(out).toHaveLength(2);
		expect((out[0] as FileLine).path).toBe(path);
		expect((out[0] as FileLine).status).toBe("changed");
		expect((out[1] as SummaryLine).type).toBe("summary");
	});

	it("reports a missing path as a file line and exits 0, as prosefix does", () => {
		const dir = vault();
		const missing = join(dir, "gone.md");
		const res = run(["--json-lines", missing, join(dir, "essay.md")]);
		expect(res.status).toBe(0);
		const files = fileLines(res.stdout);
		expect(files[0]).toEqual({
			type: "file", path: missing, status: "error", reason: "no such file", settings: expect.any(Object) as unknown,
		});
		expect(files[1]?.status).toBe("changed");
	});

	it("rejects a flag missing its value, as argparse does", () => {
		const res = spawnSync(FAKE, ["--json-lines", "/x.md", "--llm"], {
			encoding: "utf8", env: { ...process.env, FAKE_PROSEFIX_STATE: tempDir() },
		});
		expect(res.status).toBe(2);
		expect(res.stderr).toContain("argument --llm: expected one argument");
		expect(res.stdout).toBe("");
	});

	it("lists a decision's effect among the changes from the original", () => {
		const dir = vault();
		const state = tempDir();
		const path = join(dir, "essay.md");
		const original = readFileSync(path, "utf8");
		const first = fileLines(run(["--json-lines", path], { state }).stdout)[0];
		const licence = first?.review?.filter(isQuestion).find((q) => q.options?.includes("licence"));
		const body = JSON.stringify({ decisions: [{ path, key: licence?.key, choice: "licence" }] });
		expect(run(["--decide"], { input: body, state }).status).toBe(0);
		// The note still holds its original text, so the run reports the fixture's changes and the decision's.
		const second = fileLines(run(["--json-lines", "--llm", "cached", path], { state }).stdout)[0];
		const changes = second?.changes ?? [];
		expect(changes.map((c) => c.id)).toEqual(["s1", "s2", "u1"]);
		// Applied to the input, from the end, the changes give the output.
		let text = original;
		for (const c of [...changes].sort((a, b) => b.start - a.start)) {
			expect(text.slice(c.start, c.end)).toBe(c.before);
			text = text.slice(0, c.start) + c.after + text.slice(c.end);
		}
		expect(text).toBe(second?.output);
		expect(changes[2]).toMatchObject({ before: "s", after: "c", line: 2, decided_by: "user" });
	});

	it("moves a decision's change back into the original past a longer change near it", () => {
		const dir = tempDir();
		const state = tempDir();
		const path = join(dir, "near.md");
		const near = JSON.parse(readFileSync(join(FAKE_DIR, "notes", "near.json"), "utf8")) as { original: string };
		writeFileSync(path, near.original);
		const first = fileLines(run(["--json-lines", path], { state }).stdout)[0];
		const q = first?.review?.filter(isQuestion)[0];
		expect(run(["--decide"], { input: JSON.stringify({ decisions: [{ path, key: q?.key, choice: "c" }] }), state }).status).toBe(0);
		const second = fileLines(run(["--json-lines", "--llm", "cached", path], { state }).stdout)[0];
		let text = near.original;
		for (const c of [...(second?.changes ?? [])].sort((a, b) => b.start - a.start)) {
			expect(text.slice(c.start, c.end)).toBe(c.before);
			text = text.slice(0, c.start) + c.after + text.slice(c.end);
		}
		expect(text).toBe("aaaa c cdx.\n");
		expect(text).toBe(second?.output);
	});

	it("keeps a user change from splitting a surrogate pair", () => {
		const dir = tempDir();
		const path = join(dir, "essay.md");
		const output = (JSON.parse(readFileSync(join(FAKE_DIR, "notes", "essay.json"), "utf8")) as { output: string }).output;
		// The note's U+1F389 shares its high surrogate with U+1F189, so a naive common prefix would end inside the
		// pair, and its low surrogate with U+1F789, so a naive common suffix would start inside it.
		for (const emoji of ["\u{1F189}", "\u{1F789}"]) {
			writeFileSync(path, output.replace("\u{1F389}", emoji));
			const change = fileLines(run(["--json-lines", path]).stdout)[0]?.changes?.[0];
			expect(change).toMatchObject({ id: "u1", before: emoji, after: "\u{1F389}" });
		}
	});

	it("carries an answer over only to the one question it fits", () => {
		const dir = vault();
		const state = tempDir();
		const path = join(dir, "essay.md");
		const first = fileLines(run(["--json-lines", path], { state }).stdout)[0];
		writeFileSync(path, first?.output ?? "");
		// Both questions offer their own two words; an answer fits a question only with the same word and options.
		const wrong = { path, key: "old-1", choice: "practice", word: "practise", options: ["practise", "practice"] };
		expect(run(["--decide"], { input: JSON.stringify({ decisions: [wrong] }), state }).status).toBe(0);
		const second = fileLines(run(["--json-lines", "--llm", "cached", path], { state }).stdout)[0];
		expect(second?.review?.filter(isQuestion)).toHaveLength(2);
	});

	it("treats a file with no fixture as unchanged", () => {
		const dir = tempDir();
		writeFileSync(join(dir, "other.md"), "Plain text.\n");
		const file = fileLines(run(["--json-lines", dir]).stdout)[0];
		expect(file).toMatchObject({ status: "unchanged", output: "Plain text.\n", changes: [], review: [] });
	});

	it("logs each call with its argv and stdin", () => {
		const state = tempDir();
		run(["--version"], { state });
		run(["--decide"], { state, input: "{}" });
		const log = readFileSync(join(state, "calls.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { argv: string[]; stdin: string });
		expect(log.map((l) => l.argv[0])).toEqual(["--version", "--decide"]);
		expect(log[1]?.stdin).toBe("{}");
	});
});
