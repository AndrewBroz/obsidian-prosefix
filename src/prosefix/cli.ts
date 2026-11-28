// Runs the prosefix executable and parses its JSON. The process is spawned without a shell.
// The API key goes to prosefix on stdin only, never in argv.
import { spawn } from "node:child_process";
import type {
	DecideResult, Decision, DoctorReport, EndpointCheck, FileLine, SettingsReport, SetupResult, SummaryLine,
} from "./contract";
import { parseVersion } from "./locate";

/**
 * `bad-location`: the location set under Advanced points nowhere and prosefix isn't elsewhere.
 * `too-old`: the version found is below MIN_VERSION.
 * `timed-out`: prosefix didn't finish in time and was stopped.
 */
export type ProsefixErrorKind =
	| "not-found" | "bad-location" | "too-old" | "failed" | "bad-output" | "cancelled" | "timed-out";

/** What each kind of failure means to the user, and the one thing to do. */
export const PLAIN_MESSAGES: Record<ProsefixError["kind"], string> = {
	"not-found": "prosefix isn't installed, or the plugin can't find it.",
	"bad-location": "The prosefix location set under Advanced in settings is wrong. Fix it, or clear it.",
	// Shown in the panel, in settings and in Change model. Settings → Status has the update command in each case.
	"too-old": "This plugin needs a newer prosefix. Settings → Status shows how to update it.",
	failed: "prosefix stopped with an error. Show details says why. Settings → Status shows what's missing.",
	"bad-output": "prosefix sent something the plugin doesn't understand. It may need an update.",
	cancelled: "The run was cancelled.",
	"timed-out": "prosefix took too long to answer, so it was stopped. Try again.",
};

export class ProsefixError extends Error {
	/** The exit code and stderr, for a "Show details" section. */
	details: string;
	kind: ProsefixErrorKind;

	constructor(kind: ProsefixErrorKind, message: string, details = "") {
		super(message);
		this.name = "ProsefixError";
		this.kind = kind;
		this.details = details;
	}
}

/** The details of any thrown value: a ProsefixError's own, or the error's message. */
export function errorDetails(e: unknown): string {
	if (e instanceof ProsefixError) return e.details || e.message;
	return e instanceof Error ? e.message : String(e);
}

interface Exit {
	code: number | null;
	stderr: string;
}

interface Spawn {
	stdin?: string;
	signal?: AbortSignal;
	onLine?: (line: string) => void;
	/** Stops prosefix and rejects with a `timed-out` error when it hasn't finished after this many milliseconds. */
	timeoutMs?: number;
}

export class Prosefix {
	constructor(
		/** The executable's path. */
		readonly exe: string,
		private env: NodeJS.ProcessEnv,
		private cwd?: string,
	) {}

	/**
	 * Runs prosefix, calling `onLine` for each complete stdout line. Rejects with a ProsefixError for a spawn failure,
	 * an abort or a timeout. After it settles, `onLine` is never called again.
	 */
	private spawnLines(args: string[], opts: Spawn): Promise<Exit> {
		return new Promise((resolve, reject) => {
			if (opts.signal?.aborted) {
				reject(new ProsefixError("cancelled", "The run was cancelled."));
				return;
			}
			const child = spawn(this.exe, args, { env: this.env, cwd: this.cwd, stdio: ["pipe", "pipe", "pipe"] });
			let settled = false;
			let stderr = "";
			let pending = "";
			let killTimer: number | null = null;
			let timeout: number | null = null;

			const settle = (finish: () => void): void => {
				if (settled) return;
				settled = true;
				opts.signal?.removeEventListener("abort", onAbort);
				if (timeout !== null) window.clearTimeout(timeout);
				finish();
			};
			const fail = (e: ProsefixError): void => {
				// A child that failed to start already has its exitCode set to the negative errno (-2 for ENOENT) when
				// "error" arrives, in Node and in Obsidian's Electron alike, so no kill timer is armed for it.
				if (!settled && child.exitCode === null && child.signalCode === null) {
					child.kill("SIGTERM");
					// A process that ignores SIGTERM for 2 s is killed outright.
					killTimer ??= window.setTimeout(() => child.kill("SIGKILL"), 2000);
				}
				settle(() => reject(e));
			};
			const onAbort = (): void => fail(new ProsefixError("cancelled", "The run was cancelled."));
			opts.signal?.addEventListener("abort", onAbort);
			if (opts.timeoutMs !== undefined) {
				const ms = opts.timeoutMs;
				timeout = window.setTimeout(() => {
					const details = [`No answer after ${ms / 1000} s: prosefix ${args.join(" ")}`];
					if (stderr.trim()) details.push(stderr.trim());
					fail(new ProsefixError("timed-out", "prosefix took too long.", details.join("\n")));
				}, ms);
			}

			const emit = (line: string): void => {
				if (settled || !line.trim()) return;
				try {
					opts.onLine?.(line);
				} catch (e) {
					fail(e instanceof ProsefixError ? e : new ProsefixError("failed", "Reading prosefix's output failed.", String(e)));
				}
			};

			child.stdout.setEncoding("utf8");
			child.stdout.on("data", (chunk: string) => {
				pending += chunk;
				let nl = pending.indexOf("\n");
				while (nl >= 0) {
					const line = pending.slice(0, nl);
					pending = pending.slice(nl + 1);
					emit(line);
					nl = pending.indexOf("\n");
				}
			});
			child.stderr.setEncoding("utf8");
			child.stderr.on("data", (chunk: string) => {
				stderr += chunk;
			});
			child.on("error", (e: NodeJS.ErrnoException) => {
				if (e.code === "ENOENT" || e.code === "EACCES") {
					fail(new ProsefixError("not-found", "prosefix was not found.", `${this.exe}: ${e.message}`));
				} else {
					fail(new ProsefixError("failed", "prosefix could not start.", e.message));
				}
			});
			child.on("close", (code) => {
				if (killTimer) window.clearTimeout(killTimer);
				if (pending) emit(pending);
				pending = "";
				settle(() => resolve({ code, stderr }));
			});

			// A process that exits early closes stdin; the write error is not worth reporting.
			child.stdin.on("error", () => undefined);
			child.stdin.end(opts.stdin ?? "");
		});
	}

	private failed(message: string, exit: Exit, stdout = ""): ProsefixError {
		const parts = [`Exit code: ${exit.code}`];
		if (exit.stderr.trim()) parts.push(exit.stderr.trim());
		if (stdout.trim()) parts.push(stdout.trim());
		return new ProsefixError("failed", message, parts.join("\n"));
	}

	/** Runs a command that prints one JSON document. Exit codes in `okCodes` count as a result. */
	private async json<T>(args: string[], stdin: string | undefined, okCodes: number[], timeoutMs?: number): Promise<T> {
		let stdout = "";
		const exit = await this.spawnLines(args, {
			stdin,
			timeoutMs,
			onLine: (line) => {
				stdout += `${line}\n`;
			},
		});
		if (exit.code === null || !okCodes.includes(exit.code)) {
			throw this.failed("prosefix failed.", exit, stdout);
		}
		try {
			return JSON.parse(stdout) as T;
		} catch {
			throw new ProsefixError("bad-output", "prosefix printed something unexpected.", `${stdout}\n${exit.stderr}`.trim());
		}
	}

	async version(): Promise<string> {
		let stdout = "";
		const exit = await this.spawnLines(["--version"], {
			onLine: (line) => {
				stdout += `${line}\n`;
			},
		});
		if (exit.code !== 0) throw this.failed("prosefix failed.", exit, stdout);
		const v = parseVersion(stdout);
		if (!v) throw new ProsefixError("bad-output", "prosefix printed something unexpected.", stdout.trim());
		return v;
	}

	/** Streams file lines to `onLine` and resolves with the summary. */
	async run(
		args: string[],
		onLine: (line: FileLine) => void,
		opts: { stdin?: string; signal?: AbortSignal; timeoutMs?: number } = {},
	): Promise<SummaryLine> {
		let summary: SummaryLine | null = null;
		const exit = await this.spawnLines(args, {
			...opts,
			onLine: (text) => {
				let parsed: unknown;
				try {
					parsed = JSON.parse(text);
				} catch {
					throw new ProsefixError("bad-output", "prosefix printed something unexpected.", `Not JSON: ${text}`);
				}
				const type = (parsed as { type?: unknown } | null)?.type;
				if (type === "file") onLine(parsed as FileLine);
				else if (type === "summary") summary = parsed as SummaryLine;
			},
		});
		if (exit.code !== 0) throw this.failed("prosefix failed.", exit);
		if (!summary) {
			throw new ProsefixError("bad-output", "prosefix finished without a summary.", exit.stderr.trim());
		}
		return summary;
	}

	decide(decisions: Decision[], opts: { timeoutMs?: number } = {}): Promise<DecideResult> {
		return this.json<DecideResult>(["--decide"], JSON.stringify({ decisions }), [0], opts.timeoutMs);
	}

	/** Each note's settings for a run with these arguments (settingsArgs), without running. */
	settings(args: string[]): Promise<SettingsReport> {
		return this.json<SettingsReport>(args, undefined, [0]);
	}

	doctor(): Promise<DoctorReport> {
		return this.json<DoctorReport>(["--doctor", "--json"], undefined, [0]);
	}

	/** Exit 1 means the check failed, which is a result, not an error. */
	checkEndpoint(o: { url?: string; model?: string; key?: string }): Promise<EndpointCheck> {
		const args = ["--check-endpoint", "--json"];
		if (o.url) args.push("--url", o.url);
		if (o.model) args.push("--model", o.model);
		if (o.key) args.push("--key-stdin");
		return this.json<EndpointCheck>(args, o.key ? `${o.key}\n` : undefined, [0, 1]);
	}

	setup(o: { url: string; model?: string; key?: string; thinkingSwitch?: boolean }): Promise<SetupResult> {
		const args = ["--setup", "--url", o.url];
		if (o.model) args.push("--model", o.model);
		if (o.key) args.push("--key-stdin");
		if (o.thinkingSwitch) args.push("--thinking-switch");
		args.push("--json");
		return this.json<SetupResult>(args, o.key ? `${o.key}\n` : undefined, [0, 1]);
	}
}
