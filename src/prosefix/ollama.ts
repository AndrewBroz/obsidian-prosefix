// Talks to a local Ollama server, so a user can install a model without a terminal. Ollama's own API is used
// for listing and downloading models, which the OpenAI-compatible endpoint can't do. node:http, not fetch:
// it has no CORS limits and streams the download's progress.
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { request } from "node:http";
import { findExecutable, MAC_DIRS } from "./locate";

export const OLLAMA_URL = "http://localhost:11434";
/**
 * Where the plugin's own requests go. Ollama listens on 127.0.0.1 only, and `localhost` can resolve to ::1 first
 * on macOS; Node 18, in older Obsidian installers, doesn't then try 127.0.0.1.
 */
export const OLLAMA_API = "http://127.0.0.1:11434";
export const OLLAMA_APP = "/Applications/Ollama.app";

export interface OllamaModel {
	name: string;
	/** Ollama's `modified_at`, an ISO date. */
	modified: string;
}

export interface PullProgress {
	status: string;
	completed?: number;
	total?: number;
}

/** A list request silent for 2 s means Ollama isn't answering. */
const LIST_TIMEOUT_MS = 2000;

export async function ollamaInstalled(app = OLLAMA_APP, dirs = MAC_DIRS): Promise<boolean> {
	try {
		await access(app, constants.F_OK);
		return true;
	} catch {
		return (await findExecutable("ollama", dirs)) !== null;
	}
}

/** The installed models, newest first, or null when Ollama isn't running. */
export function ollamaModels(base = OLLAMA_API): Promise<OllamaModel[] | null> {
	return new Promise((resolve) => {
		const req = request(`${base}/api/tags`, { timeout: LIST_TIMEOUT_MS }, (res) => {
			let text = "";
			res.setEncoding("utf8");
			res.on("data", (chunk: string) => (text += chunk));
			res.on("end", () => {
				if (res.statusCode !== 200) return resolve(null);
				try {
					const data = JSON.parse(text) as { models?: Array<{ name?: unknown; modified_at?: unknown }> };
					const models = (data.models ?? [])
						.filter((m) => typeof m.name === "string")
						.map((m) => ({ name: m.name as string, modified: typeof m.modified_at === "string" ? m.modified_at : "" }));
					const time = (m: OllamaModel): number => Date.parse(m.modified) || 0;
					resolve(models.sort((a, b) => time(b) - time(a)));
				} catch {
					resolve(null);
				}
			});
		});
		req.on("timeout", () => req.destroy());
		req.on("error", () => resolve(null));
		// A request destroyed after the headers came, such as by the timeout, ends here. After a good answer
		// the promise is already settled and this does nothing.
		req.on("close", () => resolve(null));
		req.end();
	});
}

/** Downloads a model, calling `onProgress` for each status line. Resolves when Ollama reports success. */
export function pullModel(
	name: string,
	onProgress: (p: PullProgress) => void,
	signal?: AbortSignal,
	base = OLLAMA_API,
): Promise<void> {
	return new Promise((resolve, reject) => {
		const cancelled = (): Error => new Error("The download was cancelled.");
		if (signal?.aborted) return reject(cancelled());
		let settled = false;
		const finish = (error?: Error): void => {
			if (settled) return;
			settled = true;
			signal?.removeEventListener("abort", onAbort);
			req.destroy();
			if (error) reject(error);
			else resolve();
		};
		const onAbort = (): void => finish(cancelled());
		signal?.addEventListener("abort", onAbort);

		const req = request(`${base}/api/pull`, { method: "POST", headers: { "Content-Type": "application/json" } }, (res) => {
			let pending = "";
			const line = (text: string): void => {
				if (settled || !text.trim()) return;
				let data: PullProgress & { error?: unknown };
				try {
					data = JSON.parse(text) as PullProgress & { error?: unknown };
				} catch {
					return finish(new Error(`Ollama sent something unexpected: ${text}`));
				}
				if (data.error !== undefined) {
					return finish(new Error(typeof data.error === "string" ? data.error : JSON.stringify(data.error)));
				}
				onProgress({ status: data.status, completed: data.completed, total: data.total });
				if (data.status === "success") finish();
			};
			res.setEncoding("utf8");
			res.on("data", (chunk: string) => {
				pending += chunk;
				let nl = pending.indexOf("\n");
				while (nl >= 0) {
					line(pending.slice(0, nl));
					pending = pending.slice(nl + 1);
					nl = pending.indexOf("\n");
				}
			});
			res.on("end", () => {
				line(pending);
				finish(new Error("The download stopped before it finished."));
			});
			res.on("error", (e) => finish(e));
		});
		req.on("error", (e) => finish(e));
		req.on("close", () => finish(new Error("The download stopped before it finished.")));
		req.end(JSON.stringify({ model: name }));
	});
}

/** Models offered for download, the recommended one first. The sizes are the downloads listed on ollama.com. */
export const OLLAMA_PICKS: Array<{ name: string; blurb: string; recommended: boolean }> = [
	{ name: "gemma3:4b", blurb: "Good balance, about 3.3 GB", recommended: true },
	{ name: "llama3.2:3b", blurb: "Smaller and faster, about 2 GB", recommended: false },
	{ name: "qwen3:8b", blurb: "Better answers, slower, about 5 GB", recommended: false },
];
