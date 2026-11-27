import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OLLAMA_API, OLLAMA_URL, ollamaInstalled, ollamaModels, pullModel } from "../../src/prosefix/ollama";

let server: Server | null = null;

afterEach(async () => {
	await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
	server = null;
});

/** Starts a server on a free port and gives its base URL. */
async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
	server = createServer(handler);
	await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function body(req: IncomingMessage): Promise<string> {
	return new Promise((resolve) => {
		let text = "";
		req.on("data", (c: Buffer) => (text += c.toString()));
		req.on("end", () => resolve(text));
	});
}

/** Streams NDJSON lines with a short pause between them, as Ollama does. */
function stream(res: ServerResponse, lines: object[]): void {
	res.writeHead(200, { "Content-Type": "application/x-ndjson" });
	let i = 0;
	const next = (): void => {
		if (i === lines.length) {
			res.end();
			return;
		}
		res.write(`${JSON.stringify(lines[i++])}\n`);
		setTimeout(next, 5);
	};
	next();
}

describe("OLLAMA_API", () => {
	it("is Ollama's port on 127.0.0.1, which Ollama listens on, not localhost", () => {
		const api = new URL(OLLAMA_API);
		expect(api.hostname).toBe("127.0.0.1");
		expect(api.port).toBe(new URL(OLLAMA_URL).port);
	});
});

describe("ollamaModels", () => {
	it("sorts newest first", async () => {
		const base = await serve((req, res) => {
			expect(req.url).toBe("/api/tags");
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({
				models: [
					{ name: "old:1b", modified_at: "2024-01-02T10:00:00.123456789-07:00" },
					{ name: "new:4b", modified_at: "2025-06-01T10:00:00Z" },
					{ name: "mid:3b", modified_at: "2024-09-01T10:00:00Z" },
				],
			}));
		});
		const models = await ollamaModels(base);
		expect(models?.map((m) => m.name)).toEqual(["new:4b", "mid:3b", "old:1b"]);
		expect(models?.[0]?.modified).toBe("2025-06-01T10:00:00Z");
	});

	it("returns null when nothing listens", async () => {
		const base = await serve(() => undefined);
		await new Promise<void>((resolve) => server!.close(() => resolve()));
		server = null;
		expect(await ollamaModels(base)).toBeNull();
	});
});

describe("ollamaModels when the server stalls", () => {
	it("returns null when the answer stops after the headers", async () => {
		const base = await serve((req, res) => {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.write("{\"models\": [");
		});
		const started = Date.now();
		expect(await ollamaModels(base)).toBeNull();
		expect(Date.now() - started).toBeLessThan(4000);
		server?.closeAllConnections();
	}, 6000);
});

describe("pullModel", () => {
	it("reports progress and resolves on success", async () => {
		let sent = "";
		const base = await serve((req, res) => {
			void body(req).then((text) => {
				sent = text;
				stream(res, [
					{ status: "pulling manifest" },
					{ status: "downloading", completed: 50, total: 100 },
					{ status: "downloading", completed: 100, total: 100 },
					{ status: "success" },
				]);
			});
		});
		const seen: Array<{ status: string; completed?: number; total?: number }> = [];
		await pullModel("gemma3:4b", (p) => seen.push(p), undefined, base);
		expect(JSON.parse(sent)).toEqual({ model: "gemma3:4b" });
		expect(seen).toContainEqual({ status: "downloading", completed: 50, total: 100 });
		expect(seen.at(-1)?.status).toBe("success");
	});

	it("rejects on an error line", async () => {
		const base = await serve((req, res) => {
			void body(req).then(() => stream(res, [{ status: "pulling manifest" }, { error: "pull model manifest: file does not exist" }]));
		});
		await expect(pullModel("nope:1b", () => undefined, undefined, base)).rejects.toThrow("file does not exist");
	});

	it("rejects when the stream ends without success", async () => {
		const base = await serve((req, res) => {
			void body(req).then(() => stream(res, [{ status: "pulling manifest" }]));
		});
		await expect(pullModel("x:1b", () => undefined, undefined, base)).rejects.toThrow();
	});

	it("stops when aborted", async () => {
		const base = await serve((req, res) => {
			res.writeHead(200);
			res.write(`${JSON.stringify({ status: "downloading", completed: 1, total: 100 })}\n`);
		});
		const controller = new AbortController();
		const pull = pullModel("x:1b", () => controller.abort(), controller.signal, base);
		await expect(pull).rejects.toThrow("cancelled");
		server?.closeAllConnections();
	});
});

describe("ollamaInstalled", () => {
	it("finds the app or an executable, and nothing otherwise", async () => {
		const dir = mkdtempSync(join(tmpdir(), "ollama-test-"));
		const app = join(dir, "Ollama.app");
		const bin = join(dir, "bin");
		mkdirSync(bin);
		expect(await ollamaInstalled(app, [bin])).toBe(false);
		writeFileSync(join(bin, "ollama"), "#!/bin/sh\n");
		chmodSync(join(bin, "ollama"), 0o755);
		expect(await ollamaInstalled(app, [bin])).toBe(true);
		mkdirSync(app);
		expect(await ollamaInstalled(app, [])).toBe(true);
	});
});
