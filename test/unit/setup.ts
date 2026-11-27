// The plugin uses window.setTimeout, as Obsidian's popout windows need. vitest runs in Node, which has no window.
(globalThis as { window?: unknown }).window ??= globalThis;
