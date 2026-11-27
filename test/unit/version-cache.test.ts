import { describe, expect, it, vi } from "vitest";
import { VersionCache } from "../../src/prosefix/version-cache";

describe("VersionCache", () => {
	function setup(mtimes: Record<string, number>) {
		const stat = vi.fn((path: string) => Promise.resolve(mtimes[path] ?? 0));
		return { cache: new VersionCache(stat), stat };
	}

	it("asks once for the same executable while it is unchanged", async () => {
		const { cache } = setup({ "/bin/prosefix": 1 });
		const read = vi.fn(() => Promise.resolve("0.3.0"));
		expect(await cache.get("/bin/prosefix", read)).toBe("0.3.0");
		expect(await cache.get("/bin/prosefix", read)).toBe("0.3.0");
		expect(read).toHaveBeenCalledTimes(1);
	});

	it("asks again when the executable changes on disk, as after an upgrade", async () => {
		const mtimes = { "/bin/prosefix": 1 };
		const { cache } = setup(mtimes);
		await cache.get("/bin/prosefix", () => Promise.resolve("0.2.0"));
		mtimes["/bin/prosefix"] = 2;
		expect(await cache.get("/bin/prosefix", () => Promise.resolve("0.3.0"))).toBe("0.3.0");
	});

	it("asks again for another executable", async () => {
		const { cache } = setup({ "/a/prosefix": 1, "/b/prosefix": 1 });
		await cache.get("/a/prosefix", () => Promise.resolve("0.2.0"));
		expect(await cache.get("/b/prosefix", () => Promise.resolve("0.3.0"))).toBe("0.3.0");
	});

	it("doesn't keep a failure", async () => {
		const { cache } = setup({ "/bin/prosefix": 1 });
		await expect(cache.get("/bin/prosefix", () => Promise.reject(new Error("no")))).rejects.toThrow("no");
		expect(await cache.get("/bin/prosefix", () => Promise.resolve("0.3.0"))).toBe("0.3.0");
	});
});
