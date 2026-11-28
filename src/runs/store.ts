// Keeps runs and note snapshots on disk, under the plugin's folder. Layout:
//   <dir>/<run-id>/run.json
//   <dir>/<run-id>/snapshots/<sha256 of the note's path>.md   the note before the run, for undo
//   <dir>/<run-id>/written/<sha256 of the note's path>.md     the note as the plugin last wrote it (places.ts)
// `dir` is already normalized (the caller uses normalizePath), so this module needs no runtime import of obsidian.
import type { DataAdapter } from "obsidian";
import { sha256 } from "../text";
import type { Run } from "./model";

/**
 * An id that sorts by time, as text. The base-36 timestamp is 8 characters until about 2059; padding it to 9 keeps
 * the order past then. The 4 random base-36 characters (1.7 million values) tell runs in the same millisecond apart.
 */
export function newRunId(now = Date.now()): string {
	const suffix = Math.random().toString(36).slice(2, 6).padEnd(4, "0");
	return `${now.toString(36).padStart(9, "0")}-${suffix}`;
}

/** The copies of a note the store keeps, by folder. */
type NoteCopy = "snapshots" | "written";

export class RunStore {
	constructor(
		private adapter: DataAdapter,
		private dir: string,
	) {}

	private runDir(runId: string): string {
		return `${this.dir}/${runId}`;
	}

	/** Another write may make the folder between the check and the mkdir. That is fine. */
	private async ensure(path: string): Promise<void> {
		if (await this.adapter.exists(path)) return;
		try {
			await this.adapter.mkdir(path);
		} catch (e) {
			if (!(await this.adapter.exists(path))) throw e;
		}
	}

	private async ensureRunDir(runId: string): Promise<void> {
		await this.ensure(this.dir);
		await this.ensure(this.runDir(runId));
	}

	private notePath(runId: string, kind: NoteCopy, notePath: string): string {
		return `${this.runDir(runId)}/${kind}/${sha256(notePath)}.md`;
	}

	private async saveCopy(runId: string, kind: NoteCopy, notePath: string, text: string): Promise<void> {
		await this.ensureRunDir(runId);
		await this.ensure(`${this.runDir(runId)}/${kind}`);
		await this.adapter.write(this.notePath(runId, kind, notePath), text);
	}

	private async readCopy(runId: string, kind: NoteCopy, notePath: string): Promise<string | null> {
		const path = this.notePath(runId, kind, notePath);
		return (await this.adapter.exists(path)) ? this.adapter.read(path) : null;
	}

	saveSnapshot(runId: string, notePath: string, text: string): Promise<void> {
		return this.saveCopy(runId, "snapshots", notePath, text);
	}

	readSnapshot(runId: string, notePath: string): Promise<string | null> {
		return this.readCopy(runId, "snapshots", notePath);
	}

	saveWritten(runId: string, notePath: string, text: string): Promise<void> {
		return this.saveCopy(runId, "written", notePath, text);
	}

	readWritten(runId: string, notePath: string): Promise<string | null> {
		return this.readCopy(runId, "written", notePath);
	}

	async saveRun(run: Run): Promise<void> {
		await this.ensureRunDir(run.id);
		await this.adapter.write(`${this.runDir(run.id)}/run.json`, JSON.stringify(run));
	}

	private async runIds(): Promise<string[]> {
		if (!(await this.adapter.exists(this.dir))) return [];
		const { folders } = await this.adapter.list(this.dir);
		return folders.map((f) => f.slice(f.lastIndexOf("/") + 1)).sort();
	}

	/** The saved run, or null when its folder has no readable run.json. */
	private async readRun(id: string): Promise<Run | null> {
		try {
			return JSON.parse(await this.adapter.read(`${this.runDir(id)}/run.json`)) as Run;
		} catch {
			return null;
		}
	}

	/**
	 * Loads the saved runs, newest first. A run that was still running when Obsidian closed is now cancelled,
	 * and nothing is in flight. A folder with no readable run.json is skipped.
	 */
	async loadRuns(): Promise<Run[]> {
		const runs: Run[] = [];
		for (const id of (await this.runIds()).reverse()) {
			const run = await this.readRun(id);
			if (!run) continue;
			if (run.state === "running") run.state = "cancelled";
			for (const note of run.notes) {
				note.busy = false;
				note.pendingKeys = [];
			}
			runs.push(run);
		}
		return runs;
	}

	/**
	 * Keeps the newest `keep` runs that load, and deletes every other folder. A folder without a readable run.json
	 * holds no undo record that can be used, so it goes too. The runs in `inUse` are kept and counted: a run in
	 * progress may have saved a snapshot before its first run.json.
	 */
	async prune(keep = 10, inUse: string[] = []): Promise<void> {
		let kept = 0;
		for (const id of (await this.runIds()).reverse()) {
			if (inUse.includes(id) || (kept < keep && (await this.readRun(id)) !== null)) kept++;
			else await this.adapter.rmdir(this.runDir(id), true);
		}
	}
}
