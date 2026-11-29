// Test helper: not collected by vitest, which runs only *.test.ts.

/** An in-memory stand-in for the parts of DataAdapter the store uses. Paths are vault-relative. */
export class MemoryAdapter {
	files = new Map<string, string>();
	dirs = new Set<string>();
	exists(p: string): Promise<boolean> {
		return Promise.resolve(this.files.has(p) || this.dirs.has(p));
	}
	mkdir(p: string): Promise<void> {
		this.dirs.add(p);
		return Promise.resolve();
	}
	read(p: string): Promise<string> {
		const v = this.files.get(p);
		return v === undefined ? Promise.reject(new Error(`ENOENT ${p}`)) : Promise.resolve(v);
	}
	write(p: string, data: string): Promise<void> {
		const slash = p.lastIndexOf("/");
		const parent = p.slice(0, slash);
		if (slash >= 0 && !this.dirs.has(parent)) return Promise.reject(new Error(`no folder ${parent}`));
		this.files.set(p, data);
		return Promise.resolve();
	}
	list(p: string): Promise<{ files: string[]; folders: string[] }> {
		const prefix = `${p}/`;
		const direct = (x: string): boolean => x.startsWith(prefix) && !x.slice(prefix.length).includes("/");
		return Promise.resolve({ files: [...this.files.keys()].filter(direct), folders: [...this.dirs].filter(direct) });
	}
	rmdir(p: string): Promise<void> {
		const prefix = `${p}/`;
		for (const f of [...this.files.keys()]) if (f.startsWith(prefix)) this.files.delete(f);
		for (const d of [...this.dirs]) if (d === p || d.startsWith(prefix)) this.dirs.delete(d);
		return Promise.resolve();
	}
}
