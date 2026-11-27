// Remembers the version of the prosefix executable, so each run doesn't start prosefix twice. An upgrade replaces
// the file, which changes its modification time, so the version is read again then.

export class VersionCache {
	private entry: { exe: string; mtimeMs: number; version: string } | null = null;

	/** `stat` gives the file's modification time in milliseconds, following symlinks as Homebrew's links need. */
	constructor(private stat: (path: string) => Promise<number>) {}

	/** The version of `exe`, from `read` unless the same unchanged file was read before. A failure isn't kept. */
	async get(exe: string, read: () => Promise<string>): Promise<string> {
		const mtimeMs = await this.stat(exe);
		const entry = this.entry;
		if (entry && entry.exe === exe && entry.mtimeMs === mtimeMs) return entry.version;
		const version = await read();
		this.entry = { exe, mtimeMs, version };
		return version;
	}
}
