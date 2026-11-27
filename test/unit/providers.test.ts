import { describe, expect, it } from "vitest";
import { defaultModel, PROVIDERS, providerFor } from "../../src/prosefix/providers";

describe("PROVIDERS", () => {
	it("lists the five providers in order", () => {
		expect(PROVIDERS.map((p) => p.id)).toEqual(["ollama", "openai", "anthropic", "openrouter", "other"]);
	});

	it("needs a key for the hosted providers only", () => {
		expect(PROVIDERS.filter((p) => p.needsKey).map((p) => p.id)).toEqual(["openai", "anthropic", "openrouter"]);
	});
});

describe("providerFor", () => {
	it("matches URLs with and without a trailing slash", () => {
		expect(providerFor("https://api.anthropic.com/v1")?.id).toBe("anthropic");
		expect(providerFor("https://api.anthropic.com/v1/")?.id).toBe("anthropic");
		expect(providerFor("https://api.openai.com/v1/")?.id).toBe("openai");
		expect(providerFor("https://openrouter.ai/api/v1")?.id).toBe("openrouter");
		expect(providerFor("http://localhost:11434/v1")?.id).toBe("ollama");
	});

	it("treats 127.0.0.1 as localhost", () => {
		expect(providerFor("http://127.0.0.1:11434/v1/")?.id).toBe("ollama");
	});

	it("gives Other for any other URL", () => {
		expect(providerFor("http://example.test:8080/v1")?.id).toBe("other");
	});

	it("gives null for no URL", () => {
		expect(providerFor(null)).toBeNull();
		expect(providerFor("")).toBeNull();
	});
});

describe("defaultModel", () => {
	it("prefers a listed match over the first model", () => {
		expect(defaultModel("anthropic", ["claude-opus-4-1", "claude-haiku-4-5", "claude-haiku-3"])).toBe("claude-haiku-4-5");
		expect(defaultModel("openai", ["gpt-4o", "o3", "gpt-5-mini"])).toBe("gpt-5-mini");
		expect(defaultModel("ollama", ["mistral:7b", "gemma3:4b"])).toBe("gemma3:4b");
	});

	it("falls back to the first model", () => {
		expect(defaultModel("openai", ["a", "b"])).toBe("a");
		expect(defaultModel("other", ["x", "y"])).toBe("x");
	});

	it("gives null for no models", () => {
		expect(defaultModel("openai", [])).toBeNull();
	});
});
