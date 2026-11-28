/**
 * Workspace Agent Configuration
 *
 * Resolves model provider and parameters from environment variables or explicit overrides.
 * Uses Vercel AI SDK's provider abstraction to support multiple LLM backends.
 */

import type { LanguageModel } from "ai";

export type WorkspaceAgentProvider = "anthropic" | "openai" | "zhipu" | "minimax" | "atlascloud" | "martllm";

export interface WorkspaceAgentConfig {
  /** Model identifier, e.g. "claude-sonnet-4-20250514" or "gpt-4o" */
  modelId: string;
  /** LLM provider */
  provider: WorkspaceAgentProvider;
  /** Max agentic loop steps (tool call rounds) */
  maxSteps: number;
  /** Per-step timeout in ms */
  stepTimeoutMs: number;
  /** Total session timeout in ms */
  totalTimeoutMs: number;
  /** Max tokens for generation */
  maxTokens: number;
  /** Optional per-session API base URL override */
  baseUrl?: string;
  /** Optional per-session API key override */
  apiKey?: string;
}

const DEFAULTS: WorkspaceAgentConfig = {
  modelId: "claude-sonnet-4-20250514",
  provider: "anthropic",
  maxSteps: 12,
  stepTimeoutMs: 30_000,
  totalTimeoutMs: 300_000,
  maxTokens: 16_384,
};

/**
 * Resolve configuration from environment variables, merged with explicit overrides.
 *
 * Environment variables:
 *   WORKSPACE_AGENT_PROVIDER  — "anthropic" | "openai" | "zhipu" | "minimax" | "atlascloud" | "martllm"
 *   WORKSPACE_AGENT_MODEL     — model identifier
 *   WORKSPACE_AGENT_MAX_STEPS — max agentic loop steps
 */
export function resolveWorkspaceAgentConfig(
  overrides?: Partial<WorkspaceAgentConfig>,
): WorkspaceAgentConfig {
  const envProvider = process.env.WORKSPACE_AGENT_PROVIDER as WorkspaceAgentProvider | undefined;
  const envModel = process.env.WORKSPACE_AGENT_MODEL;
  const envMaxSteps = process.env.WORKSPACE_AGENT_MAX_STEPS;

  return {
    ...DEFAULTS,
    ...(envProvider && { provider: envProvider }),
    ...(envModel && { modelId: envModel }),
    ...(envMaxSteps && { maxSteps: parseInt(envMaxSteps, 10) }),
    ...overrides,
  };
}

export const MARTLLM_DEFAULT_BASE_URL = "https://api.martllm.com/v1";

/** MartLLM API hosts: the current one and the pre-rename UberLLM host, which still serves the same API. */
const MARTLLM_API_HOSTS = new Set(["api.martllm.com", "api.uberllm.dev"]);

/** True only for an https URL whose host is exactly a MartLLM API host (no substring or suffix matches). */
export function isMartLLMBaseUrl(baseUrl?: string): boolean {
  if (!baseUrl) return false;
  try {
    const url = new URL(baseUrl.trim());
    return url.protocol === "https:" && MARTLLM_API_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

/**
 * True only for MartLLM's OpenAI-compatible base (path /v1). The bare host is the
 * Anthropic-compatible base and must stay on the anthropic provider.
 */
export function isMartLLMOpenAIBaseUrl(baseUrl?: string): boolean {
  if (!baseUrl || !isMartLLMBaseUrl(baseUrl)) return false;
  return /^\/v1(\/|$)/.test(new URL(baseUrl.trim()).pathname);
}

/**
 * The server's MARTLLM_API_KEY is only sent to a MartLLM API host or to the operator's
 * MARTLLM_API_BASE. A per-session base URL anywhere else must bring its own apiKey.
 */
export function resolveMartLLMCredentials(config: Pick<WorkspaceAgentConfig, "apiKey" | "baseUrl">): {
  apiKey: string;
  baseURL: string;
} {
  const operatorBase = process.env.MARTLLM_API_BASE;
  const baseURL = config.baseUrl ?? operatorBase ?? MARTLLM_DEFAULT_BASE_URL;
  if (config.apiKey) return { apiKey: config.apiKey, baseURL };
  const trusted = isMartLLMBaseUrl(baseURL) || (!!operatorBase && baseURL === operatorBase);
  if (!trusted) {
    throw new Error("Workspace agent (martllm) needs an apiKey for a base URL other than api.martllm.com");
  }
  if (!process.env.MARTLLM_API_KEY) {
    throw new Error("Workspace agent (martllm) requires MARTLLM_API_KEY");
  }
  return { apiKey: process.env.MARTLLM_API_KEY, baseURL };
}

export function normalizeAnthropicBaseUrl(baseUrl: string): string {
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, "");
  return normalizedBaseUrl.endsWith("/v1") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1`;
}

/**
 * Create a Vercel AI SDK LanguageModel from config.
 * Dynamically imports the provider package to avoid bundling both when only one is used.
 */
export async function createLanguageModel(config: WorkspaceAgentConfig): Promise<LanguageModel> {
  switch (config.provider) {
    case "anthropic": {
      const { createAnthropic } = await import("@ai-sdk/anthropic");
      let baseURL = config.baseUrl ?? process.env.ANTHROPIC_BASE_URL;
      // @ai-sdk/anthropic appends /messages to baseURL.
      // Third-party Anthropic-compatible endpoints (e.g. BigModel) need /v1/messages,
      // so append /v1 if the URL doesn't already end with it.
      if (baseURL) {
        baseURL = normalizeAnthropicBaseUrl(baseURL);
      }
      const provider = createAnthropic({
        apiKey: config.apiKey ?? process.env.ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_AUTH_TOKEN,
        ...(baseURL && { baseURL }),
      });
      return provider(config.modelId);
    }
    case "openai": {
      const { createOpenAI } = await import("@ai-sdk/openai");
      const provider = createOpenAI({
        apiKey: config.apiKey ?? process.env.OPENAI_API_KEY,
        ...((config.baseUrl ?? process.env.OPENAI_BASE_URL) && {
          baseURL: config.baseUrl ?? process.env.OPENAI_BASE_URL,
        }),
      });
      return provider(config.modelId);
    }
    case "atlascloud": {
      const { createOpenAI } = await import("@ai-sdk/openai");
      const provider = createOpenAI({
        apiKey: config.apiKey ?? process.env.ATLASCLOUD_API_KEY ?? process.env.ATLAS_CLOUD_API_KEY,
        baseURL:
          config.baseUrl ??
          process.env.ATLASCLOUD_API_BASE ??
          process.env.ATLAS_CLOUD_API_BASE ??
          "https://api.atlascloud.ai/v1",
      });
      return provider(config.modelId);
    }
    case "martllm": {
      const { createOpenAI } = await import("@ai-sdk/openai");
      const provider = createOpenAI(resolveMartLLMCredentials(config));
      return provider(config.modelId);
    }
    case "zhipu": {
      const { createZhipu } = await import("zhipu-ai-provider");
      const provider = createZhipu({
        apiKey: config.apiKey ?? process.env.ZHIPU_API_KEY ?? process.env.ANTHROPIC_AUTH_TOKEN,
        ...((config.baseUrl ?? process.env.ZHIPU_BASE_URL) && {
          baseURL: config.baseUrl ?? process.env.ZHIPU_BASE_URL,
        }),
      });
      return provider(config.modelId);
    }
    case "minimax": {
      const { createAnthropic } = await import("@ai-sdk/anthropic");
      // MiniMax uses Anthropic-compatible API. Default base URL is the overseas endpoint.
      // @ai-sdk/anthropic appends /messages to baseURL, so the configured URL must end with /v1.
      let baseURL = config.baseUrl ?? process.env.MINIMAX_BASE_URL ?? "https://api.minimax.io/anthropic";
      baseURL = normalizeAnthropicBaseUrl(baseURL);
      const provider = createAnthropic({
        apiKey: config.apiKey ?? process.env.MINIMAX_API_KEY,
        baseURL,
      });
      return provider(config.modelId);
    }
    default:
      throw new Error(`Unsupported workspace agent provider: ${config.provider}`);
  }
}
