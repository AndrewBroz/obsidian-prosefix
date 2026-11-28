// The language model providers setup offers. No runtime imports, so vitest can load it.
import type { EndpointCheck } from "./contract";
// The URLs were checked against each provider's documentation on 2026-11-27.

export interface Provider {
	id: "ollama" | "openai" | "anthropic" | "openrouter" | "other";
	name: string;
	/** The OpenAI-compatible base URL. Empty for Other, where the user types it. */
	url: string;
	needsKey: boolean;
	/** The page where the key is created. */
	keyUrl: string | null;
	blurb: string;
}

export const PROVIDERS: Provider[] = [
	{ id: "ollama", name: "Ollama", url: "http://localhost:11434/v1", needsKey: false, keyUrl: null, blurb: "Free. Runs on this Mac." },
	{
		id: "openai", name: "OpenAI", url: "https://api.openai.com/v1", needsKey: true,
		keyUrl: "https://platform.openai.com/settings/organization/api-keys", blurb: "Needs an API key from OpenAI.",
	},
	{
		id: "anthropic", name: "Anthropic", url: "https://api.anthropic.com/v1/", needsKey: true,
		keyUrl: "https://platform.claude.com/settings/keys", blurb: "Needs an API key from Anthropic.",
	},
	{
		id: "openrouter", name: "OpenRouter", url: "https://openrouter.ai/api/v1", needsKey: true,
		keyUrl: "https://openrouter.ai/settings/keys", blurb: "Needs an API key from OpenRouter.",
	},
];

/** Any OpenAI-compatible server, with the URL, model and optional key typed in. */
export const OTHER: Provider = {
	id: "other", name: "Other", url: "", needsKey: false, keyUrl: null, blurb: "Advanced. Any server, model and key.",
};
PROVIDERS.push(OTHER);

/** Lowercase, no trailing slash, and 127.0.0.1 written as localhost. */
function normalize(url: string): string {
	return url.trim().toLowerCase().replace(/\/+$/, "").replace("//127.0.0.1", "//localhost");
}

/** True when two URLs name the same server, ignoring case, a trailing slash and 127.0.0.1 for localhost. */
export function sameUrl(a: string | null, b: string | null): boolean {
	return !!a?.trim() && !!b?.trim() && normalize(a) === normalize(b);
}

/** The provider with this URL, Other for an unknown URL, or null for none. */
export function providerFor(url: string | null): Provider | null {
	if (!url?.trim()) return null;
	const wanted = normalize(url);
	return PROVIDERS.find((p) => p.url && normalize(p.url) === wanted) ?? OTHER;
}

/**
 * Preferred models, best first: small, quick models are enough for prosefix's hard cases and cost little.
 * Anthropic lists its models newest first, so the first match is the newest of its kind.
 */
const PREFERRED: Record<Provider["id"], RegExp[]> = {
	ollama: [/^gemma3:4b$/, /^llama3\.2:3b$/, /^qwen3:8b$/],
	openai: [/^gpt-5-mini$/, /^gpt-4\.1-mini$/, /^gpt-4o-mini$/],
	anthropic: [/^claude-haiku-/, /^claude-sonnet-/],
	openrouter: [/^openai\/gpt-5-mini$/, /^anthropic\/claude-haiku-/, /^google\/gemini-[\d.]+-flash$/],
	other: [],
};

/** The endpoint's models, newest first. Models without a date keep prosefix's order, after the dated ones. */
export function newestFirst(check: Pick<EndpointCheck, "models" | "model_info">): string[] {
	const created = new Map((check.model_info ?? []).map((m) => [m.id, m.created]));
	const dated = check.models.filter((m) => typeof created.get(m) === "number");
	const undated = check.models.filter((m) => typeof created.get(m) !== "number");
	dated.sort((a, b) => (created.get(b) ?? 0) - (created.get(a) ?? 0));
	return [...dated, ...undated];
}

export interface ModelOption {
	value: string;
	label: string;
}

/**
 * The model dropdown's options: the endpoint's models in the order given, with the model prosefix uses now marked
 * "(current)". The current model comes first when the endpoint doesn't list it, as a server behind a pass-through
 * may not. Saving then keeps a working setup unless the user picks another model.
 */
export function modelOptions(models: string[], current: string | null): ModelOption[] {
	const options = models.map((m) => ({ value: m, label: m === current ? `${m} (current)` : m }));
	if (current && !models.includes(current)) options.unshift({ value: current, label: `${current} (current)` });
	return options;
}

/** The first model matching the provider's preferences, else the first model. */
export function defaultModel(provider: Provider["id"], models: string[]): string | null {
	for (const pattern of PREFERRED[provider]) {
		const match = models.find((m) => pattern.test(m));
		if (match) return match;
	}
	return models[0] ?? null;
}

/** Words in an endpoint error that mean the key was refused, as servers and prosefix phrase it. */
const KEY_REFUSED = /\bkey\b|unauthori[sz]ed|forbidden|\b40[13]\b|authenticat/i;

/**
 * A failed endpoint check in plain words, with what to do. prosefix's own error goes behind "Show details",
 * since it can be technical.
 */
export function explainFailure(provider: Provider, error: string | null): string {
	if (error && KEY_REFUSED.test(error) && provider.id !== "ollama") return "The key didn't work. Check it, then try again.";
	// The server answered, but the model behind it failed: the URL and key are fine.
	if (error && /\bHTTP 5\d\d\b/.test(error)) {
		const who = provider.id === "other" ? "The language model's" : `${provider.name}'s`;
		return `${who} server had a problem. Try again in a while.`;
	}
	// prosefix's wording when /models came back empty, which a server does when it doesn't accept the key.
	if (error && /server lists none/.test(error) && provider.id !== "ollama") {
		return "The server didn't list any models. Check the key, then try again.";
	}
	if (provider.id === "ollama") return "Ollama didn't answer. Check that it is running, then try again.";
	if (provider.id === "other") return "Couldn't reach the language model. Check the URL, then try again.";
	return `Couldn't reach ${provider.name}. Check the internet connection, then try again.`;
}
