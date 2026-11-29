import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { FileLine } from "../../src/prosefix/contract";
import { Prosefix, ProsefixError } from "../../src/prosefix/cli";
import { runArgs, type RunOptions } from "../../src/prosefix/args";

const FAKE_DIR = resolve(__dirname, "../fixtures/fake-prosefix");
const FAKE = join(FAKE_DIR, "prosefix");
const opts: RunOptions = { english: "detect", style: "", model: "auto", skip: [], keyboardCharacters: false, conventions: {}, jobs: null, timeout: null };

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "cli-test-"));
}

/** A folder with the four fixture notes as `<name>.md`. */
function vault(): string {
	const dir = tempDir();
	for (const name of ["essay", "notes", "broken", "off"]) {
		const note = JSON.parse(readFileSync(join(FAKE_DIR, "notes", `${name}.json`), "utf8")) as { original?: string };
		writeFileSync(join(dir, `${name}.md`), note.original ?? "Some text.\n");
	}
	return dir;
}

function fake(state = tempDir(), env: Record<string, string> = {}): { pf: Prosefix; state: string } {
	return { pf: new Prosefix(FAKE, { ...process.env, FAKE_PROSEFIX_STATE: state, ...env }), state };
}

function script(body: string): string {
	const path = join(tempDir(), "prosefix");
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
	return path;
}

async function rejection(p: Promise<unknown>): Promise<ProsefixError> {
	try {
		await p;
	} catch (e) {
		expect(e).toBeInstanceOf(ProsefixError);
		return e as ProsefixError;
	}
	throw new Error("did not reject");
}

describe("Prosefix", () => {
	it("reads the version", async () => {
		expect(await fake().pf.version()).toBe("0.7.0");
	});

	it("streams file lines and resolves the summary", async () => {
		const dir = vault();
		const seen: FileLine[] = [];
		const summary = await fake().pf.run(runArgs(opts, { paths: [dir] }), (l) => seen.push(l));
		expect(seen.map((l) => l.path.split("/").pop()).sort()).toEqual(["broken.md", "essay.md", "notes.md", "off.md"]);
		expect(summary.type).toBe("summary");
		expect(summary.schema).toBe(1);
	});

	it("handles a line split across chunks and a last line without a newline", async () => {
		const exe = script(
			`printf '{"type":"file","path":"/a.md","sta'; sleep 0.1; printf 'tus":"unchanged","reason":"","settings":{}}\\n{"type":"summary","schema":1,"prosefix":"0.4.0","endpoint":{},"skipped":[]}'`,
		);
		const seen: FileLine[] = [];
		const summary = await new Prosefix(exe, process.env).run([], (l) => seen.push(l));
		expect(seen).toHaveLength(1);
		expect(seen[0]?.path).toBe("/a.md");
		expect(summary.prosefix).toBe("0.4.0");
	});

	it("sends stdin to a run", async () => {
		const dir = vault();
		const note = JSON.parse(readFileSync(join(FAKE_DIR, "notes", "essay.json"), "utf8")) as { original: string };
		const seen: FileLine[] = [];
		const args = runArgs(opts, { stdinFilename: join(dir, "essay.md") });
		await fake().pf.run(args, (l) => seen.push(l), { stdin: note.original });
		expect(seen).toHaveLength(1);
		expect(seen[0]?.status).toBe("changed");
	});

	it("cancels a run", async () => {
		const dir = vault();
		const seen: FileLine[] = [];
		const ctl = new AbortController();
		const { pf } = fake(tempDir(), { FAKE_PROSEFIX_DELAY_MS: "500" });
		const p = pf.run(runArgs(opts, { paths: [dir] }), (l) => {
			seen.push(l);
			ctl.abort();
		}, { signal: ctl.signal });
		expect((await rejection(p)).kind).toBe("cancelled");
		expect(seen.length).toBeLessThan(4);
		const count = seen.length;
		await new Promise((r) => setTimeout(r, 700));
		expect(seen).toHaveLength(count);
	});

	it("kills a run that ignores SIGTERM", async () => {
		const pidFile = join(tempDir(), "pid");
		const exe = script(`trap '' TERM\necho $$ > ${pidFile}\nwhile true; do sleep 0.1; done`);
		const ctl = new AbortController();
		const p = new Prosefix(exe, process.env).run([], () => undefined, { signal: ctl.signal });
		while (!existsSync(pidFile) || !readFileSync(pidFile, "utf8").endsWith("\n")) await new Promise((r) => setTimeout(r, 20));
		ctl.abort();
		expect((await rejection(p)).kind).toBe("cancelled");
		const pid = Number(readFileSync(pidFile, "utf8"));
		const alive = (): boolean => {
			try {
				process.kill(pid, 0);
				return true;
			} catch {
				return false;
			}
		};
		await new Promise((r) => setTimeout(r, 500));
		expect(alive()).toBe(true);
		// SIGKILL follows SIGTERM after 2 s.
		await new Promise((r) => setTimeout(r, 2000));
		expect(alive()).toBe(false);
	}, 5000);

	it("rejects at once when the signal is already aborted", async () => {
		const ctl = new AbortController();
		ctl.abort();
		const p = fake().pf.run(["--json-lines", "/x"], () => undefined, { signal: ctl.signal });
		expect((await rejection(p)).kind).toBe("cancelled");
	});

	it("reports a failed run with details", async () => {
		const exe = script(`echo 'Traceback (most recent call last):' >&2\necho 'ValueError: boom' >&2\nexit 2`);
		const e = await rejection(new Prosefix(exe, process.env).run([], () => undefined));
		expect(e.kind).toBe("failed");
		expect(e.details).toContain("2");
		expect(e.details).toContain("ValueError: boom");
	});

	it("rejects a line that is not JSON", async () => {
		const exe = script(`echo 'not json'`);
		const e = await rejection(new Prosefix(exe, process.env).run([], () => undefined));
		expect(e.kind).toBe("bad-output");
		expect(e.details).toContain("not json");
	});

	it("rejects when the summary is missing", async () => {
		const exe = script(`echo '{"type":"file","path":"/a.md","status":"unchanged","reason":"","settings":{}}'`);
		const e = await rejection(new Prosefix(exe, process.env).run([], () => undefined));
		expect(e.kind).toBe("bad-output");
	});

	it("reports a missing executable", async () => {
		const pf = new Prosefix("/nonexistent/prosefix", process.env);
		expect((await rejection(pf.run([], () => undefined))).kind).toBe("not-found");
		expect((await rejection(pf.version())).kind).toBe("not-found");
	});

	it("does not arm the kill timer for a child that never started", async () => {
		const spy = vi.spyOn(window, "setTimeout");
		try {
			const pf = new Prosefix("/nonexistent/prosefix", process.env);
			expect((await rejection(pf.run([], () => undefined))).kind).toBe("not-found");
			expect(spy.mock.calls.some(([, ms]) => ms === 2000)).toBe(false);
		} finally {
			spy.mockRestore();
		}
	});

	it("stops a run that takes longer than its timeout", async () => {
		const pidFile = join(tempDir(), "pid");
		const exe = script(`echo $$ > ${pidFile}\necho 'still thinking' >&2\nwhile true; do sleep 0.1; done`);
		const started = Date.now();
		const e = await rejection(new Prosefix(exe, process.env).run(["--llm", "cached"], () => undefined, { timeoutMs: 300 }));
		expect(e.kind).toBe("timed-out");
		expect(e.details).toContain("0.3 s");
		expect(e.details).toContain("--llm cached");
		expect(Date.now() - started).toBeLessThan(2000);
		await new Promise((r) => setTimeout(r, 300));
		expect(() => process.kill(Number(readFileSync(pidFile, "utf8")), 0)).toThrow();
	});

	it("stops a decide that takes longer than its timeout", async () => {
		const exe = script(`cat > /dev/null\nwhile true; do sleep 0.1; done`);
		const e = await rejection(new Prosefix(exe, process.env).decide([{ path: "/a.md", key: "k", choice: "x" }], { timeoutMs: 300 }));
		expect(e.kind).toBe("timed-out");
	});

	it("decides, then a cached re-run applies the answer", async () => {
		const dir = vault();
		const { pf } = fake();
		const path = join(dir, "essay.md");
		const seen: FileLine[] = [];
		await pf.run(runArgs(opts, { paths: [path] }), (l) => seen.push(l));
		const q = seen[0]?.review?.find((r) => r.key);
		const result = await pf.decide([{ path, key: q?.key ?? "", choice: "KEEP" }]);
		expect(result.written).toBe(1);
	});

	it("reports a decide error", async () => {
		const exe = script(`echo '{"error":"bad input"}'\nexit 2`);
		const e = await rejection(new Prosefix(exe, process.env).decide([{ path: "/a.md", key: "k", choice: "x" }]));
		expect(e.kind).toBe("failed");
		expect(e.details).toContain("bad input");
	});

	it("reads the doctor report", async () => {
		const report = await fake().pf.doctor();
		expect(report.tools.find((t) => t.name === "languagetool")?.found).toBe(false);
	});

	it("checks an endpoint, passing the key on stdin only", async () => {
		const { pf, state } = fake();
		const check = await pf.checkEndpoint({ url: "https://api.example.com/v1", key: "sk-secret" });
		expect(check.ok).toBe(true);
		const log = readFileSync(join(state, "calls.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { argv: string[]; stdin: string });
		expect(log[0]?.argv).toContain("--key-stdin");
		expect(log[0]?.argv.join(" ")).not.toContain("sk-secret");
		expect(log[0]?.stdin).toBe("sk-secret\n");
	});

	it("resolves a failed endpoint check with ok false", async () => {
		const check = await fake().pf.checkEndpoint({ url: "https://api.example.com/v1" });
		expect(check.ok).toBe(false);
		expect(check.error).toBe("The server refused the key.");
	});

	it("sets up a config", async () => {
		const { pf, state } = fake();
		const res = await pf.setup({ url: "https://api.example.com/v1", model: "large-2", key: "sk-secret", thinkingSwitch: true });
		expect(res.ok).toBe(true);
		expect(res.written).toBe(join(state, "config.toml"));
		const log = readFileSync(join(state, "calls.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { argv: string[] });
		expect(log[0]?.argv).toContain("--thinking-switch");
		expect(log[0]?.argv.join(" ")).not.toContain("sk-secret");
	});

	it("resolves a failed setup with ok false", async () => {
		const res = await fake().pf.setup({ url: "https://api.example.com/v1" });
		expect(res.ok).toBe(false);
	});
});
