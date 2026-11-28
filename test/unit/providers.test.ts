import { describe, expect, it } from "vitest";
import {
	defaultModel, explainFailure, modelOptions, newestFirst, OTHER, PROVIDERS, providerFor, sameUrl, type Provider,
} from "../../src/prosefix/providers";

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

describe("explainFailure", () => {
	const byId = (id: Provider["id"]): Provider => PROVIDERS.find((p) => p.id === id) ?? OTHER;

	it("says the key didn't work when the server refused it", () => {
		expect(explainFailure(byId("openai"), "The server refused the key.")).toBe("The key didn't work. Check it, then try again.");
		expect(explainFailure(byId("anthropic"), "HTTP 401 Unauthorized")).toBe("The key didn't work. Check it, then try again.");
		expect(explainFailure(OTHER, "403 Forbidden")).toBe("The key didn't work. Check it, then try again.");
	});

	// Errors as prosefix reports them in the summary.
	it("says the server had a problem when the model behind it failed", () => {
		const down = "custom returned HTTP 500: {\"error\":{\"message\":\"litellm.InternalServerError: Cannot connect\"}}";
		expect(explainFailure(OTHER, down)).toBe("The language model's server had a problem. Try again in a while.");
		expect(explainFailure(byId("openai"), down)).toBe("OpenAI's server had a problem. Try again in a while.");
	});

	it("asks about the key when the server lists no models", () => {
		const none = "no model set for http://h:4000/v1 and the server lists none; pass --model";
		expect(explainFailure(OTHER, none)).toBe("The server didn't list any models. Check the key, then try again.");
	});

	it("says the provider couldn't be reached otherwise", () => {
		expect(explainFailure(byId("openrouter"), "Connection refused [Errno 61]")).toBe(
			"Couldn't reach OpenRouter. Check the internet connection, then try again.",
		);
		expect(explainFailure(OTHER, null)).toBe("Couldn't reach the language model. Check the URL, then try again.");
	});

	it("asks to check Ollama is running", () => {
		expect(explainFailure(byId("ollama"), "Could not connect.")).toBe("Ollama didn't answer. Check that it is running, then try again.");
	});
});

describe("sameUrl", () => {
	it("ignores case, a trailing slash and 127.0.0.1 for localhost", () => {
		expect(sameUrl("https://api.anthropic.com/v1/", "https://API.anthropic.com/v1")).toBe(true);
		expect(sameUrl("http://127.0.0.1:11434/v1", "http://localhost:11434/v1/")).toBe(true);
	});

	it("is false for other servers or no URL", () => {
		expect(sameUrl("https://api.openai.com/v1", "https://openrouter.ai/api/v1")).toBe(false);
		expect(sameUrl("https://api.openai.com/v1", null)).toBe(false);
		expect(sameUrl("", "")).toBe(false);
	});
});

describe("newestFirst", () => {
	it("puts the newest model first and undated ones last, in prosefix's order", () => {
		expect(newestFirst({
			models: ["old", "nodate-a", "new", "nodate-b", "mid"],
			model_info: [
				{ id: "old", created: 1600000000 }, { id: "nodate-a", created: null }, { id: "new", created: 1790000000 },
				{ id: "nodate-b", created: null }, { id: "mid", created: 1700000000 },
			],
		})).toEqual(["new", "mid", "old", "nodate-a", "nodate-b"]);
	});

	it("keeps prosefix's order without model_info", () => {
		expect(newestFirst({ models: ["b", "a"] })).toEqual(["b", "a"]);
	});
});

describe("newestFirst with equal dates", () => {
	it("keeps prosefix's order for models with the same date, as LiteLLM reports for all", () => {
		const models = ["qwen3.8-flash-next", "alpha", "zeta"];
		const model_info = models.map((id) => ({ id, created: 1677610602 }));
		expect(newestFirst({ models, model_info })).toEqual(models);
	});
});

describe("modelOptions", () => {
	it("puts the current model first when the endpoint doesn't list it", () => {
		expect(modelOptions(["qwen3.8-flash-next"], "qwen3.6-35b-a3b")).toEqual([
			{ value: "qwen3.6-35b-a3b", label: "qwen3.6-35b-a3b (current)" },
			{ value: "qwen3.8-flash-next", label: "qwen3.8-flash-next" },
		]);
	});

	it("marks a listed current model in place, keeping the order", () => {
		expect(modelOptions(["new", "mid", "old"], "mid").map((o) => o.label)).toEqual(["new", "mid (current)", "old"]);
	});

	it("lists the current model alone when the endpoint lists none", () => {
		expect(modelOptions([], "served")).toEqual([{ value: "served", label: "served (current)" }]);
	});

	it("leaves the list as it is without a current model", () => {
		expect(modelOptions(["a", "b"], null)).toEqual([{ value: "a", label: "a" }, { value: "b", label: "b" }]);
		expect(modelOptions([], null)).toEqual([]);
	});
});
