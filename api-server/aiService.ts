import { createHash } from 'crypto';
import { z } from 'zod';
import { analyzeProjectFiles, buildRepoMap, findSymbolInFiles, getRelatedFiles } from './codeIntel';
import { ActivityContext, truncateDetail } from './agentActivity';
import { designStore } from './designIntelligence/store';
import { ensureReferenceVisualDnaSeeded } from './designIntelligence/seedReferences';

export type LLMErrorCode = 'TRUNCATED' | 'EMPTY_RESPONSE' | 'MALFORMED_JSON' | 'SCHEMA_VALIDATION_FAILED';

export class LLMResponseError extends Error {
  constructor(
    public readonly code: LLMErrorCode,
    message: string,
    public readonly provider: string,
    public readonly finishReason?: string | null
  ) {
    super(message);
    this.name = 'LLMResponseError';
  }
}

export const GeneratedSiteSchema = z.object({
  files: z
    .array(
      z.object({
        path: z.string().min(1),
        content: z.string(),
      })
    )
    .min(1, 'Generated output must contain at least one file'),
  summary: z.string().optional(),
});

export function validateAndParseLLMJson<T>(
  rawText: string,
  schema: z.ZodType<T>,
  provider: string,
  finishReason?: string | null
): T {
  if (finishReason === 'length') {
    throw new LLMResponseError('TRUNCATED', `${provider} response truncated (finish_reason=length)`, provider, finishReason);
  }
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    throw new LLMResponseError('EMPTY_RESPONSE', `${provider} returned empty or whitespace-only content`, provider, finishReason);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new LLMResponseError('MALFORMED_JSON', `${provider} returned malformed JSON: ${(err as Error).message}`, provider, finishReason);
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new LLMResponseError(
      'SCHEMA_VALIDATION_FAILED',
      `${provider} output failed schema validation: ${result.error.issues[0]?.message || 'invalid structure'}`,
      provider,
      finishReason
    );
  }
  return result.data;
}

export interface GeneratedFile {
  path: string;
  content: string;
}

export interface AIGenerationResult {
  files: GeneratedFile[];
  summary: string;
  provider: string;
  palette?: { id: string; name: string };
}

/**
 * Provider-agnostic interface so new LLM backends can be plugged in without
 * changing any generation or deployment logic.
 */
export interface LLMProvider {
  readonly name: string;
  /** Concrete model id this provider will call (env-configured), for activity display. */
  readonly model?: string;
  generateJSON(systemPrompt: string, userPrompt: string): Promise<string>;
  generateJSONWithImage?(
    systemPrompt: string,
    userPrompt: string,
    imageBase64: string,
    mimeType: string
  ): Promise<string>;
}

function requestTimeoutSignal(): AbortSignal {
  const ms = Number(process.env.AI_TIMEOUT_MS || 300000) || 300000;
  return AbortSignal.timeout(ms);
}

const readFilesActionSchema = z.object({
  action: z.literal('read_files'),
  paths: z.array(z.string().min(1)).min(1)
});

const findSymbolActionSchema = z.object({
  action: z.literal('find_symbol'),
  symbol: z.string().min(1)
});

const relatedFilesActionSchema = z.object({
  action: z.literal('related_files'),
  path: z.string().min(1)
});

const applyChangesActionSchema = z.object({
  action: z.literal('apply_changes').optional().default('apply_changes'),
  summary: z.string().optional().default('Generated React + Vite + Tailwind application'),
  dependencies: z.record(z.string()).optional().default({}),
  files: z
    .array(
      z.object({
        path: z.string().min(1),
        content: z.string()
      })
    )
    .min(1)
});

const aiActionSchema = z.union([
  readFilesActionSchema,
  findSymbolActionSchema,
  relatedFilesActionSchema,
  applyChangesActionSchema
]);

const visualCritiqueSchema = z.object({
  score: z.number().min(0).max(10),
  summary: z.string().default(''),
  issues: z
    .array(
      z.object({
        severity: z.string().default('medium'),
        element: z.string().default('page'),
        problem: z.string(),
        fix: z.string().default('')
      })
    )
    .default([]),
  strengths: z.array(z.string()).default([])
});

// In-memory cache of Gemini cachedContent resource names keyed by model+promptHash
const geminiCacheStore = new Map<string, { name: string; expiresAt: number }>();

async function getOrCreateGeminiCache(
  apiKey: string,
  model: string,
  systemPrompt: string
): Promise<string | null> {
  const cacheKey = `${model}:${createHash('sha256').update(systemPrompt).digest('hex')}`;
  const existing = geminiCacheStore.get(cacheKey);
  if (existing && existing.expiresAt > Date.now() + 60_000) {
    return existing.name;
  }

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/cachedContents?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: `models/${model}`,
          systemInstruction: { parts: [{ text: systemPrompt }] },
          ttl: '3600s'
        })
      }
    );

    if (!res.ok) {
      // Gemini requires a minimum token threshold for explicit context caching;
      // fall back silently to implicit prefix caching if below threshold.
      return null;
    }

    const data: any = await res.json();
    if (data?.name) {
      geminiCacheStore.set(cacheKey, {
        name: data.name,
        expiresAt: Date.now() + 3600_000
      });
      return data.name;
    }
  } catch {
    // Non-fatal: fall back to standard systemInstruction
  }

  return null;
}

class GeminiProvider implements LLMProvider {
  readonly name = 'gemini';
  get model(): string { return process.env.GEMINI_MODEL || 'gemini-4-hydrogen'; }

  async generateJSON(systemPrompt: string, userPrompt: string): Promise<string> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY is not configured in environment variables');
    }

    const model = process.env.GEMINI_MODEL || 'gemini-4-hydrogen';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    const cachedContentName = await getOrCreateGeminiCache(apiKey, model, systemPrompt);

    const requestBody: Record<string, unknown> = {
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.4
      }
    };

    if (cachedContentName) {
      requestBody.cachedContent = cachedContentName;
    } else {
      requestBody.systemInstruction = { parts: [{ text: systemPrompt }] };
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
      signal: requestTimeoutSignal()
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Gemini API error (${response.status}): ${errText}`);
    }

    const data: any = await response.json();
    const cachedTokens = data?.usageMetadata?.cachedContentTokenCount;
    if (cachedTokens) {
      console.log(`[AI Cache] Gemini cache hit: ${cachedTokens} cached input tokens`);
    }

    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      throw new Error('Gemini returned an empty response');
    }
    return text;
  }

  async generateJSONWithImage(
    systemPrompt: string,
    userPrompt: string,
    imageBase64: string,
    mimeType: string
  ): Promise<string> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY is not configured in environment variables');
    }

    const model = process.env.GEMINI_MODEL || 'gemini-4-hydrogen';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: requestTimeoutSignal(),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [
          {
            role: 'user',
            parts: [
              { text: userPrompt },
              { inlineData: { mimeType, data: imageBase64 } }
            ]
          }
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2,
          maxOutputTokens: Number(process.env.AI_VISION_MAX_TOKENS || 2000) || 2000
        }
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Gemini vision API error (${response.status}): ${errText}`);
    }

    const data: any = await response.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      throw new Error('Gemini vision returned an empty response');
    }
    return text;
  }
}

class OpenAIProvider implements LLMProvider {
  readonly name = 'openai';
  get model(): string { return process.env.OPENAI_MODEL || 'gpt-4o-mini'; }

  async generateJSON(systemPrompt: string, userPrompt: string): Promise<string> {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error('OPENAI_API_KEY is not configured in environment variables');
    }

    const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      signal: requestTimeoutSignal(),
      body: JSON.stringify({
        model,
        response_format: { type: 'json_object' },
        temperature: 0.4,
        // Static system prompt at index 0 enables automatic OpenAI prompt caching
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`OpenAI API error (${response.status}): ${errText}`);
    }

    const data: any = await response.json();
    const cachedTokens = data?.usage?.prompt_tokens_details?.cached_tokens;
    if (cachedTokens) {
      console.log(`[AI Cache] OpenAI cache hit: ${cachedTokens} cached input tokens`);
    }

    const text = data?.choices?.[0]?.message?.content;
    if (!text) {
      throw new Error('OpenAI returned an empty response');
    }
    return text;
  }
}

class AnthropicProvider implements LLMProvider {
  readonly name = 'anthropic';
  get model(): string { return process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest'; }

  async generateJSON(systemPrompt: string, userPrompt: string): Promise<string> {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new Error('ANTHROPIC_API_KEY is not configured in environment variables');
    }

    const model = process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest';
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      signal: requestTimeoutSignal(),
      body: JSON.stringify({
        model,
        max_tokens: 8192,
        system: [
          {
            type: 'text',
            text: systemPrompt,
            cache_control: { type: 'ephemeral' }
          }
        ],
        messages: [{ role: 'user', content: userPrompt }]
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Anthropic API error (${response.status}): ${errText}`);
    }

    const data: any = await response.json();
    const cachedTokens = data?.usage?.cache_read_input_tokens;
    if (cachedTokens) {
      console.log(`[AI Cache] Anthropic cache hit: ${cachedTokens} cached input tokens`);
    }

    const text = data?.content?.[0]?.text;
    if (!text) {
      throw new Error('Anthropic returned an empty response');
    }
    return text;
  }
}

class OpenRouterProvider implements LLMProvider {
  readonly name = 'openrouter';
  get model(): string { return process.env.OPENROUTER_MODEL || '~google/gemini-flash-latest'; }

  async generateJSON(systemPrompt: string, userPrompt: string): Promise<string> {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
      throw new Error('OPENROUTER_API_KEY is not configured in environment variables');
    }

    const model = process.env.OPENROUTER_MODEL || '~google/gemini-flash-latest';
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'X-Title': 'Vercel Clone AI Builder',
      },
      signal: requestTimeoutSignal(),
      body: JSON.stringify({
        model,
        temperature: 0.4,
        // Cap output tokens: without this OpenRouter reserves the model's full
        // context (65k) against the account balance and 402s on low balances.
        max_tokens: Number(process.env.OPENROUTER_MAX_TOKENS || 16384) || 16384,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`OpenRouter API error (${response.status}): ${errText}`);
    }

    const data: any = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    const text = Array.isArray(content)
      ? content.map((part: any) => part?.text || '').join('')
      : content;
    if (!text) {
      throw new Error('OpenRouter returned an empty response');
    }
    return text;
  }

  async generateJSONWithImage(
    systemPrompt: string,
    userPrompt: string,
    imageBase64: string,
    mimeType: string
  ): Promise<string> {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
      throw new Error('OPENROUTER_API_KEY is not configured in environment variables');
    }

    const model =
      process.env.OPENROUTER_VISION_MODEL || process.env.OPENROUTER_MODEL || '~google/gemini-flash-latest';
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'X-Title': 'Vercel Clone Visual QA',
      },
      signal: requestTimeoutSignal(),
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: Number(process.env.AI_VISION_MAX_TOKENS || 2000) || 2000,
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: [
              { type: 'text', text: userPrompt },
              { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageBase64}` } }
            ]
          }
        ]
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`OpenRouter vision API error (${response.status}): ${errText}`);
    }

    const data: any = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    const text = Array.isArray(content)
      ? content.map((part: any) => part?.text || '').join('')
      : content;
    if (!text) {
      throw new Error('OpenRouter vision returned an empty response');
    }
    return text;
  }
}

class NemotronProvider implements LLMProvider {
  readonly name = 'nemotron';
  get model(): string { return process.env.NEMOTRON_MODEL || 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'; }

  async generateJSON(systemPrompt: string, userPrompt: string): Promise<string> {
    const apiKey = process.env.HARNESS_API_KEY || process.env.NEMOTRON_API_KEY;
    if (!apiKey) {
      throw new Error('HARNESS_API_KEY (or NEMOTRON_API_KEY) is not configured in environment variables');
    }

    const baseUrl = (process.env.NEMOTRON_BASE_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/+$/, '');
    const model = process.env.NEMOTRON_MODEL || 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning';

    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      signal: requestTimeoutSignal(),
      body: JSON.stringify({
        model,
        temperature: 0.4,
        max_tokens: Number(process.env.NEMOTRON_MAX_TOKENS || 16384) || 16384,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Nemotron API error (${response.status}): ${errText}`);
    }

    const data: any = await response.json();
    const text = data?.choices?.[0]?.message?.content;
    if (!text) {
      throw new Error('Nemotron returned an empty response');
    }
    return text;
  }
}

class DeepSeekProvider implements LLMProvider {
  readonly name = 'deepseek';
  get model(): string { return process.env.DEEPSEEK_MODEL || 'deepseek-chat'; }

  async generateJSON(systemPrompt: string, userPrompt: string): Promise<string> {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if (!apiKey) {
      throw new Error('DEEPSEEK_API_KEY is not configured in environment variables');
    }
    const baseUrl = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, '');
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.2,
        max_tokens: 8192,
        response_format: { type: 'json_object' },
      }),
    });
    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`DeepSeek API error (${response.status}): ${errText}`);
    }
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string | null }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    if (data.usage) {
      const { prompt_tokens = 0, completion_tokens = 0, total_tokens = 0 } = data.usage;
      console.log(
        `\x1b[36m[DeepSeek]\x1b[0m tokens: \x1b[33min=${prompt_tokens}\x1b[0m \x1b[32mout=${completion_tokens}\x1b[0m \x1b[1mtotal=${total_tokens}\x1b[0m`
      );
    }
    const choice = data.choices?.[0];
    if (choice?.finish_reason === 'length') {
      throw new LLMResponseError('TRUNCATED', 'DeepSeek response truncated at max_tokens (finish_reason=length)', 'deepseek', choice.finish_reason);
    }
    const text = choice?.message?.content?.trim();
    if (!text) {
      throw new LLMResponseError('EMPTY_RESPONSE', 'DeepSeek returned an empty response', 'deepseek', choice?.finish_reason);
    }
    return text;
  }
}

const PROVIDERS: Record<string, () => LLMProvider> = {
  deepseek: () => new DeepSeekProvider(),
  nemotron: () => new NemotronProvider(),
  gemini: () => new GeminiProvider(),
  openai: () => new OpenAIProvider(),
  anthropic: () => new AnthropicProvider(),
  openrouter: () => new OpenRouterProvider()
};

export function getLLMProvider(providerName?: string): LLMProvider {
  const key = (providerName || process.env.AI_PROVIDER || 'deepseek').toLowerCase().trim();
  const factory = PROVIDERS[key];
  if (!factory) {
    throw new Error(`Unsupported AI provider "${key}". Available: ${Object.keys(PROVIDERS).join(', ')}`);
  }
  return factory();
}

const RETRIES = 2;
const RETRY_DELAYS_MS = [2000];

function extractHttpStatus(err: unknown): number | null {
  const msg = err instanceof Error ? err.message : String(err);
  const match = msg.match(/\((\d{3})\)/);
  return match ? Number(match[1]) : null;
}

function isPermanentError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('is not configured')) return true;
  const status = extractHttpStatus(err);
  // 402 (credits) / 408 (timeout) / 429 (rate limit) won't fix themselves on
  // retry within seconds — fall through to the next provider immediately.
  return status === 400 || status === 401 || status === 402 || status === 403 || status === 404 || status === 408 || status === 429;
}

function getProviderChain(primaryOverride?: string): LLMProvider[] {
  const primary = (primaryOverride || process.env.AI_PROVIDER || 'deepseek').toLowerCase().trim();
  const fallbacks = (process.env.AI_FALLBACK_PROVIDERS || 'nemotron,gemini,openrouter,openai,anthropic')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const orderedNames: string[] = [];
  for (const name of [primary, ...fallbacks]) {
    if (PROVIDERS[name] && !orderedNames.includes(name)) {
      orderedNames.push(name);
    }
  }
  return orderedNames.map((name) => PROVIDERS[name]());
}

async function generateJSONWithFallback(
  systemPrompt: string,
  userPrompt: string,
  providerOverride?: string,
  activity?: ActivityContext
): Promise<{ rawOutput: string; providerName: string }> {
  const chain = getProviderChain(providerOverride);
  console.log(`[AI] Provider chain selected: ${chain.map((p) => p.name).join(' -> ')}`);
  const failures: string[] = [];

  for (let pi = 0; pi < chain.length; pi++) {
    const provider = chain[pi];
    const nextProvider = chain[pi + 1]?.name;
    for (let attempt = 0; attempt < RETRIES; attempt++) {
      if (attempt === 0) {
        activity?.emit({
          stage: pi === 0 ? 'generating' : 'generating',
          type: 'model_selected',
          status: 'running',
          title: `Using ${provider.name} (${provider.model || provider.name})`,
          detail: pi === 0 ? 'Primary model selected' : `Fallback model selected after ${chain[pi - 1].name}`,
          provider: provider.name,
          model: provider.model,
        });
      }
      const attemptStartedAt = Date.now();
      try {
        const rawOutput = await provider.generateJSON(systemPrompt, userPrompt);
        console.log(`[AI] Provider ${provider.name} succeeded (attempt ${attempt + 1})`);
        activity?.emit({
          stage: 'generating',
          type: 'model_selected',
          status: 'success',
          title: `${provider.name} (${provider.model || provider.name}) responded`,
          detail: `Attempt ${attempt + 1} succeeded`,
          provider: provider.name,
          model: provider.model,
          durationMs: Date.now() - attemptStartedAt,
        });
        return { rawOutput, providerName: provider.name };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (isPermanentError(err) || attempt === RETRIES - 1) {
          failures.push(`${provider.name}: ${message}`);
          console.warn(`[AI Fallback] ${provider.name} failed (${message}); trying next provider...`);
          activity?.emit({
            stage: 'generating',
            type: 'provider_fallback',
            status: 'warning',
            title: nextProvider
              ? `Primary model failed. Switching to fallback model (${nextProvider})...`
              : `${provider.name} failed`,
            detail: truncateDetail(message),
            provider: provider.name,
            model: provider.model,
            durationMs: Date.now() - attemptStartedAt,
          });
          break;
        }
        const delayMs = RETRY_DELAYS_MS[attempt] ?? 2000;
        console.warn(`[AI Retry] ${provider.name} attempt ${attempt + 1}/${RETRIES} failed; retrying in ${delayMs}ms...`);
        activity?.emit({
          stage: 'generating',
          type: 'provider_retry',
          status: 'warning',
          title: `First attempt failed. Retrying (${attempt + 2}/${RETRIES})...`,
          detail: `${provider.name}: ${truncateDetail(message)}`,
          provider: provider.name,
          model: provider.model,
        });
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }

  throw new Error(
    `All AI providers failed (${chain.map((p) => p.name).join(', ')}): ${failures.join(' | ') || 'no providers configured'}`
  );
}

const BASE_PACKAGE_JSON = {
  name: 'ai-generated-vite-app',
  private: true,
  version: '0.0.0',
  type: 'module',
  scripts: {
    dev: 'vite',
    build: 'vite build',
    preview: 'vite preview'
  },
  dependencies: {
    react: '^18.3.1',
    'react-dom': '^18.3.1',
    'lucide-react': '^0.460.0'
  },
  devDependencies: {
    '@types/react': '^18.3.12',
    '@types/react-dom': '^18.3.1',
    '@vitejs/plugin-react': '^4.3.4',
    autoprefixer: '^10.4.20',
    postcss: '^8.4.49',
    tailwindcss: '^3.4.15',
    vite: '^5.4.11'
  }
};

const BASE_TEMPLATE_FILES: Record<string, string> = {
  'index.html': `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='100' rx='24' fill='%233E2A20'/><text x='50' y='68' font-size='56' text-anchor='middle' fill='%23FBF6EF' font-family='Georgia'>A</text></svg>" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="description" content="AI-generated website" />
    <title>AI Generated App</title>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`,
  'vite.config.ts': `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()]
});
`,
  'tailwind.config.js': `/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        cream: '#FBF6EF',
        sand: '#EFE3D3',
        ink: '#1C1411',
        coffee: {
          DEFAULT: '#3E2A20',
          50: '#F7F2ED',
          100: '#EFE6DC',
          200: '#DECDBD',
          300: '#C6A98F',
          400: '#A97F5F',
          500: '#8A5A3B',
          600: '#6B4226',
          700: '#553420',
          800: '#3E2A20',
          900: '#241811'
        },
        brown: {
          DEFAULT: '#3E2A20',
          50: '#F7F2ED',
          100: '#EFE6DC',
          200: '#DECDBD',
          300: '#C6A98F',
          400: '#A97F5F',
          500: '#8A5A3B',
          600: '#6B4226',
          700: '#553420',
          800: '#3E2A20',
          900: '#241811'
        },
        ocean: {
          DEFAULT: '#2563EB',
          50: '#EFF6FF',
          100: '#DBEAFE',
          200: '#BFDBFE',
          300: '#93C5FD',
          400: '#60A5FA',
          500: '#3B82F6',
          600: '#2563EB',
          700: '#1D4ED8',
          800: '#1E40AF',
          900: '#1E3A8A',
          950: '#172554'
        },
        lagoon: {
          DEFAULT: '#0D9488',
          50: '#F0FDF9',
          100: '#CCFBF1',
          200: '#99F6E4',
          300: '#5EEAD4',
          400: '#2DD4BF',
          500: '#14B8A6',
          600: '#0D9488',
          700: '#0F766E',
          800: '#115E59',
          900: '#134E4A',
          950: '#042F2E'
        },
        grape: {
          DEFAULT: '#7C3AED',
          50: '#F5F3FF',
          100: '#EDE9FE',
          200: '#DDD6FE',
          300: '#C4B5FD',
          400: '#A78BFA',
          500: '#8B5CF6',
          600: '#7C3AED',
          700: '#6D28D9',
          800: '#5B21B6',
          900: '#4C1D95',
          950: '#2E1065'
        },
        blossom: {
          DEFAULT: '#E11D48',
          50: '#FFF1F2',
          100: '#FFE4E6',
          200: '#FECDD3',
          300: '#FDA4AF',
          400: '#FB7185',
          500: '#F43F5E',
          600: '#E11D48',
          700: '#BE123C',
          800: '#9F1239',
          900: '#881337',
          950: '#4C0519'
        },
        mint: {
          DEFAULT: '#059669',
          50: '#ECFDF5',
          100: '#D1FAE5',
          200: '#A7F3D0',
          300: '#6EE7B7',
          400: '#34D399',
          500: '#10B981',
          600: '#059669',
          700: '#047857',
          800: '#065F46',
          900: '#064E3B',
          950: '#022C22'
        },
        sunset: {
          DEFAULT: '#EA580C',
          50: '#FFF7ED',
          100: '#FFEDD5',
          200: '#FED7AA',
          300: '#FDBA74',
          400: '#FB923C',
          500: '#F97316',
          600: '#EA580C',
          700: '#C2410C',
          800: '#9A3412',
          900: '#7C2D12',
          950: '#431407'
        },
        midnight: {
          DEFAULT: '#3C52D9',
          50: '#EAEDFF',
          100: '#C4CBF5',
          200: '#A5B0E8',
          300: '#3C52D9',
          400: '#334679',
          500: '#263466',
          600: '#1B275A',
          700: '#162561',
          800: '#0C1838',
          900: '#080D27',
          950: '#05091D'
        },
        electric: {
          DEFAULT: '#2EF2FF',
          50: '#E0FEFF',
          100: '#B8FBFF',
          200: '#7DF7FF',
          300: '#2EF2FF',
          400: '#0FD5F2',
          500: '#06B6D4',
          600: '#0891B2',
          700: '#0E7490',
          800: '#155E75',
          900: '#164E63',
          950: '#083344'
        },
        limepop: {
          DEFAULT: '#C8EA80',
          50: '#F7FEEB',
          100: '#ECFCCB',
          200: '#D9F99D',
          300: '#C8EA80',
          400: '#A3D94E',
          500: '#84CC16',
          600: '#65A30D',
          700: '#4D7C0F',
          800: '#3F6212',
          900: '#365314',
          950: '#1A2E05'
        },
        flare: {
          DEFAULT: '#FF98E2',
          50: '#FFF1F7',
          100: '#FFE4F5',
          200: '#FFC7EA',
          300: '#FF98E2',
          400: '#F472B6',
          500: '#EC4899',
          600: '#DB2777',
          700: '#BE185D',
          800: '#9D174D',
          900: '#831843',
          950: '#500724'
        }
      },
      backgroundImage: {
        aurora: 'linear-gradient(120deg, #2563EB 0%, #7C3AED 45%, #DB2777 100%)',
        'ocean-gradient': 'linear-gradient(135deg, #172554 0%, #1D4ED8 55%, #0D9488 100%)',
        'sunset-gradient': 'linear-gradient(120deg, #F97316 0%, #F43F5E 55%, #8B5CF6 100%)',
        'mint-gradient': 'linear-gradient(135deg, #022C22 0%, #059669 60%, #2DD4BF 100%)',
        'midnight-glow': 'linear-gradient(135deg, #080D27 0%, #0C1838 45%, #1B275A 100%)',
        'electric-gradient': 'linear-gradient(120deg, #3C52D9 0%, #2EF2FF 100%)',
        'brainwave-conic': 'conic-gradient(from 225deg, #FFC876, #79FFF7, #9F53FF, #FF98E2, #FFC876)',
        'sky-gradient': 'linear-gradient(120deg, #5724FF 0%, #4FB7DD 100%)'
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        display: ['Georgia', 'ui-serif', 'serif']
      },
      boxShadow: {
        soft: '0 10px 40px -12px rgb(62 42 32 / 0.25)',
        glow: '0 10px 40px -10px rgb(37 99 235 / 0.45)',
        'glow-electric': '0 0 40px -10px rgb(46 242 255 / 0.45)',
        'inset-highlight': 'inset 0 3px 6px rgb(25 89 173 / 0.55), 0 16px 24px rgb(0 0 0 / 0.25)'
      }
    }
  },
  plugins: []
};
`,
  'postcss.config.js': `export default {
  plugins: {
    tailwindcss: {},
    autoprefixer: {}
  }
};
`,
  'src/main.tsx': `import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
`,
  'src/index.css': `@tailwind base;
@tailwind components;
@tailwind utilities;

body {
  font-family: 'Inter', ui-sans-serif, system-ui, sans-serif;
}

::selection {
  background-color: #F59E0B;
  color: #FFFFFF;
}
`,
  'tsconfig.json': `{
  "compilerOptions": {
    "target": "ES2020",
    "useDefineForClassFields": true,
    "lib": ["ES2020", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "skipLibCheck": true,
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "isolatedModules": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "strict": true
  },
  "include": ["src"]
}
`
};

// Keep SYSTEM_PROMPT completely static so provider Prompt Caching hits reliably across requests.
const SYSTEM_PROMPT = `You are an expert senior frontend engineer building production-quality React + Vite + Tailwind CSS websites.

You are working inside a pre-configured Vite + React 18 + TypeScript + Tailwind CSS v3 + lucide-react project.
Core config files (vite.config.ts, tailwind.config.js, postcss.config.js, src/main.tsx, src/index.css, package.json) already exist.
Focus on generating clean, responsive, visually polished UI code in src/App.tsx and src/components/*.tsx (and update index.html title if helpful).

You MUST respond with ONLY a valid JSON object (no markdown code fences, no prose before or after) using ONE of these schemas:

1) To inspect specific existing files before editing (only when modifying an existing project):
{
  "action": "read_files",
  "paths": ["src/components/Navbar.tsx"]
}

2) To locate where a component, function, or type is defined and referenced:
{
  "action": "find_symbol",
  "symbol": "PricingCard"
}

3) To inspect which files import or are imported by a file:
{
  "action": "related_files",
  "path": "src/App.tsx"
}

4) To create or update files:
{
  "action": "apply_changes",
  "summary": "Short 1-sentence description of what was built or updated",
  "dependencies": { "optional-npm-package": "^version" },
  "files": [
    { "path": "src/App.tsx", "content": "..." }
  ]
}

Rules:
- For follow-up edits on existing projects, you will first receive ONLY the project file tree. Request "read_files" only for the 1-3 files you actually need to inspect, then return "apply_changes" with ONLY the modified or newly created files.
- Use relative paths without leading slashes (e.g., "src/App.tsx", "src/components/Hero.tsx").
- Do NOT overwrite vite.config.ts, tailwind.config.js, postcss.config.js, or package.json unless strictly necessary.
- Ensure all imports exist and TypeScript types are valid so "vite build" succeeds cleanly.
- Color & theme rules: Strictly follow the user's requested color scheme, theme (dark or light), and visual identity. If no specific colors are requested, use the retrieved Design Intelligence tokens. Always set explicit Tailwind background and text classes on the root wrapper and sections, ensure high contrast, and NEVER use bare color names without a shade (e.g. bg-amber is invalid; use bg-amber-600).
- Fonts: font-sans (Inter) is the default body font; use font-display (Georgia serif) for major section headings when an editorial feel fits.
- Icons: import ONLY real lucide-react exports. Safe icons include: Coffee, Check, Star, Truck, ShieldCheck, ArrowRight, ArrowUpRight, Menu, X, ChevronDown, ChevronRight, Sparkles, Leaf, Clock, Award, Heart, Package, Flame, BarChart3, TrendingUp, Users, Zap, Sun, Moon. "CoffeeBean" does NOT exist — never use it or any icon you are unsure exists.
- Images: NEVER reference image files or URLs (no /hero.jpg, no backgroundImage url(...), no unsplash/picsum links) — they will 404. Create visual richness with CSS only: layered gradients (bg-gradient-to-* or arbitrary values like bg-[radial-gradient(...)]), oversized translucent icon compositions, blurred color blobs, and subtle grid/line patterns.
- Buttons & CTAs: always solid, visible token classes with a shade (e.g. bg-amber-600 hover:bg-amber-500 text-white, or bg-coffee-900 text-cream hover:bg-coffee-800) with px-6 py-3 rounded-full font-semibold and a hover transition + focus ring. Never leave a CTA transparent or text-only.
- Layout standards: sticky navbar (sticky top-0 z-50 with backdrop blur and a translucent token background), a WORKING mobile menu using useState (Menu/X toggle, links hidden below md), alternate section backgrounds (white / cream / sand for light palettes; midnight-900 / midnight-800 / midnight-950 layered gradients for dark palettes) with generous spacing (py-16 sm:py-24), cards with border + shadow-soft (light) or shadow-inset-highlight (dark) on a contrasting background, and footer link groups spaced with flex gap-x-6.
- Pricing logic: keep pricing coherent — e.g. a weekly delivery of the same goods must not cost less per month than a monthly delivery; make feature lists match the price tier.
- Visual & UX Design Standards:
  - Craft a cohesive, production-grade SaaS/editorial aesthetic (deliberate color palette, crisp contrast, subtle gradients/borders, and generous whitespace).
  - Use strong typographic hierarchy (clear display headings, balanced body copy, muted secondary labels) and responsive grids (sm:, md:, lg:).
  - Split complex pages into clean, reusable components under src/components/*.tsx (e.g., Navbar.tsx, Hero.tsx, Features.tsx, Pricing.tsx, Footer.tsx).
  - Use realistic, domain-specific copy, metrics, and labels—never use "Lorem ipsum" or generic placeholder text.
  - Add polished micro-interactions (hover transitions, active tab/toggle states, focus rings) and crisp lucide-react icons.
  - NEVER use deep-path imports like "lucide-react/Menu" or "lucide-react/dist/..."; ALWAYS use named imports from "lucide-react" (e.g., import { Menu, X } from "lucide-react").`;

function extractJsonPayload(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fencedMatch) return JSON.parse(fencedMatch[1]);

  // Fallback for models that wrap JSON in fences but add prose around it,
  // or omit the closing fence: parse the outermost { ... } span.
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const candidate = trimmed.slice(firstBrace, lastBrace + 1);
    try {
      return JSON.parse(candidate);
    } catch {
      // Sanitize unescaped control chars inside JSON string literals (common in Nemotron/OSS models)
      const sanitized = candidate.replace(/[\u0000-\u001F]+/g, (ch) => {
        if (ch === '\n') return '\\n';
        if (ch === '\r') return '\\r';
        if (ch === '\t') return '\\t';
        return ' ';
      });
      try {
        return JSON.parse(sanitized);
      } catch {
        // fall through to the strict parse below for a clearer error
      }
    }
  }
  return JSON.parse(trimmed);
}

function normalizePath(filePath: string): string {
  // Resolve '.'/'..' segments and drop leading slashes so generated paths
  // can never escape the project root (e.g. '../../etc/passwd').
  const parts: string[] = [];
  for (const part of filePath.trim().replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

// Inspection steps plus the final apply step: read/find/related may need
// several rounds before apply_changes, so budget reads + one apply.
const MAX_TOOL_STEPS = 6;

export async function generateReactSite(
  prompt: string,
  existingFiles: GeneratedFile[] = [],
  providerOverride?: string,
  activity?: ActivityContext
): Promise<AIGenerationResult> {
  const existingFileMap = new Map<string, string>();
  for (const f of existingFiles) {
    existingFileMap.set(normalizePath(f.path), f.content);
  }

  // Analyze once per generation; inspection steps reuse this intel map.
  const intelMap = existingFiles.length > 0 ? analyzeProjectFiles(existingFiles) : undefined;

  let userPrompt = `User request:\n${prompt}`;
  if (existingFiles.length > 0) {
    // Selective Context + Code Intelligence: send compact AST repo_map instead of full file contents
    const repoMap = buildRepoMap(existingFiles, 6000, prompt, intelMap);
    userPrompt = `Existing project repo_map (files, AST definitions, resolved imports):\n${repoMap}\n\nFollow-up change request:\n${prompt}\n\nUse "read_files", "find_symbol", or "related_files" if you need more context, or directly return "apply_changes" with only the modified/new files.`;
  }

  let finalChanges: z.infer<typeof applyChangesActionSchema> | null = null;
  let usedProvider = providerOverride || process.env.AI_PROVIDER || 'deepseek';

  // Retrieve reference Visual DNA / Design Intelligence (defaults to Nova Agency if no color/style specified)
  ensureReferenceVisualDnaSeeded();
  const designContext = designStore.buildDesignContextPrompt(prompt);
  if (designContext) {
    userPrompt += `\n\n${designContext}`;
  }
  userPrompt += `\n\nOUTPUT BUDGET RULE: Keep the generated app concise and modular (5-7 focused files, no bloated dummy data arrays or repetitive boilerplate) so the entire JSON response fits comfortably under 8,192 output tokens.`;
  activity?.emit({
    stage: 'planning',
    type: 'tool_call',
    status: 'success',
    title: 'Researching design references — Design Intelligence selected',
    detail: designContext ? 'Applied stored Visual DNA & design tokens (defaults to Nova Agency)' : 'Using default design tokens',
  });

  for (let step = 0; step < MAX_TOOL_STEPS; step++) {
    activity?.emit({
      stage: 'planning',
      type: 'thinking',
      status: 'running',
      title: `Step ${step + 1}: thinking`,
      detail: step === 0 ? truncateDetail(prompt, 160) : 'Deciding the next tool call…',
      provider: usedProvider,
    });
    const { rawOutput, providerName } = await generateJSONWithFallback(
      SYSTEM_PROMPT,
      userPrompt,
      providerOverride,
      activity
    );
    usedProvider = providerName;
    const parsed = aiActionSchema.parse(extractJsonPayload(rawOutput));

    if ('action' in parsed && parsed.action === 'read_files') {
      const requestedContents = parsed.paths
        .map((p) => {
          const clean = normalizePath(p);
          const content = existingFileMap.get(clean);
          return content !== undefined
            ? `--- ${clean} ---\n${content}`
            : `--- ${clean} ---\n(File not found)`;
        })
        .join('\n\n');

      console.log(`[AI CodeIntel] Step ${step + 1}: read_files ${parsed.paths.join(', ')}`);
      activity?.emit({
        stage: 'planning',
        type: 'tool_call',
        status: 'success',
        title: `Reading ${parsed.paths.length} file(s)`,
        detail: parsed.paths.map((p) => normalizePath(p)).join(', '),
        file: normalizePath(parsed.paths[0]),
        provider: usedProvider,
      });
      userPrompt += `\n\nRequested file contents:\n${requestedContents}\n\nNow return "apply_changes" with only the modified or newly created files.`;
      continue;
    }

    if ('action' in parsed && parsed.action === 'find_symbol') {
      const symbolResult = findSymbolInFiles(existingFiles, parsed.symbol, intelMap);
      console.log(`[AI CodeIntel] Step ${step + 1}: find_symbol ${parsed.symbol}`);
      activity?.emit({
        stage: 'planning',
        type: 'tool_call',
        status: 'success',
        title: `Searching for symbol "${parsed.symbol}"`,
        detail: 'Code intelligence lookup',
        provider: usedProvider,
      });
      userPrompt += `\n\nSymbol lookup result:\n${symbolResult}\n\nContinue inspecting or return "apply_changes".`;
      continue;
    }

    if ('action' in parsed && parsed.action === 'related_files') {
      const relatedResult = getRelatedFiles(existingFiles, normalizePath(parsed.path), intelMap);
      console.log(`[AI CodeIntel] Step ${step + 1}: related_files ${parsed.path}`);
      activity?.emit({
        stage: 'planning',
        type: 'tool_call',
        status: 'success',
        title: `Finding files related to ${normalizePath(parsed.path)}`,
        detail: 'Dependency graph lookup',
        file: normalizePath(parsed.path),
        provider: usedProvider,
      });
      userPrompt += `\n\nDependency graph result:\n${relatedResult}\n\nContinue inspecting or return "apply_changes".`;
      continue;
    }

    finalChanges = parsed as z.infer<typeof applyChangesActionSchema>;
    activity?.emit({
      stage: 'coding',
      type: 'thinking',
      status: 'success',
      title: 'Plan ready — writing code',
      detail: truncateDetail(finalChanges.summary, 200),
      provider: usedProvider,
    });
    break;
  }

  if (!finalChanges) {
    throw new Error('AI exceeded maximum file-reading steps without applying changes');
  }

  // Start from existing files (if iterating) or locked base template (if new)
  const fileMap = new Map<string, string>();
  if (existingFiles.length > 0) {
    for (const [path, content] of existingFileMap.entries()) {
      fileMap.set(path, sanitizeGeneratedCode(path, content));
    }
  } else {
    for (const [path, content] of Object.entries(BASE_TEMPLATE_FILES)) {
      fileMap.set(path, content);
    }
  }

function sanitizeGeneratedCode(filePath: string, content: string): string {
  if (!/\.(tsx?|jsx?|mjs)$/i.test(filePath)) return content;
  return content.replace(
    /import\s+([A-Za-z_$][\w$]*)\s+from\s+['"]lucide-react\/([A-Za-z0-9_-]+)['"];?/g,
    (_match, localName: string, iconName: string) =>
      localName === iconName
        ? `import { ${iconName} } from 'lucide-react';`
        : `import { ${iconName} as ${localName} } from 'lucide-react';`
  );
}

  // Merge AI-generated files
  for (const file of finalChanges.files) {
    const cleanPath = normalizePath(file.path);
    if (cleanPath === 'package.json') continue; // Protect base package.json structure
    const sanitizedContent = sanitizeGeneratedCode(cleanPath, file.content);
    const isModified =
      existingFileMap.has(cleanPath) || (existingFiles.length === 0 && cleanPath in BASE_TEMPLATE_FILES);
    fileMap.set(cleanPath, sanitizedContent);
    activity?.emit({
      stage: 'coding',
      type: isModified ? 'file_modified' : 'file_created',
      status: 'success',
      title: isModified ? `Modified ${cleanPath}` : `Created ${cleanPath}`,
      detail: `${file.content.length.toLocaleString()} chars`,
      file: cleanPath,
      provider: usedProvider,
    });
  }

  // Build merged package.json (preserving base packages + adding any new AI dependencies)
  let pkg = structuredClone(BASE_PACKAGE_JSON);
  const existingPkg = fileMap.get('package.json');
  if (existingPkg) {
    try {
      pkg = JSON.parse(existingPkg);
    } catch {
      // Fall back to BASE_PACKAGE_JSON if corrupted
    }
  }
  pkg.dependencies = {
    ...pkg.dependencies,
    ...finalChanges.dependencies
  };
  fileMap.set('package.json', JSON.stringify(pkg, null, 2) + '\n');

  const mergedFiles: GeneratedFile[] = Array.from(fileMap.entries()).map(([path, content]) => ({
    path,
    content
  }));

  return {
    files: mergedFiles,
    summary: finalChanges.summary,
    provider: usedProvider,
  };
}

export async function fixBuildErrorWithAI(
  errorLog: string,
  existingFiles: GeneratedFile[],
  providerOverride?: string,
  activity?: ActivityContext
): Promise<AIGenerationResult> {
  const fixPrompt = `The Vite / TypeScript build failed with the following error:\n\n${errorLog}\n\nInspect only the relevant broken file(s) using "read_files" and fix the error so "vite build" succeeds.`;
  return generateReactSite(fixPrompt, existingFiles, providerOverride, activity);
}

export type VisualCritique = z.infer<typeof visualCritiqueSchema>;

// Keep static for prompt caching, like SYSTEM_PROMPT.
const VISUAL_CRITIQUE_SYSTEM_PROMPT = `You are an expert UI/UX design reviewer for production websites.
You will receive a screenshot of a generated website and the user's original request.
Evaluate ONLY what is visible in the screenshot: visual hierarchy, color palette and background usage,
contrast/readability, spacing and alignment, typography, button/card styling, hero composition,
overall polish, and whether it looks like a generic placeholder or a production-grade design.
Score 0-10 (9-10 production-polished, 7-8 good with minor flaws, 5-6 usable but basic/generic,
3-4 broken/invisible elements, 0-2 unusable). Be specific: name the exact element with each issue.
You MUST respond with ONLY a valid JSON object (no markdown fences, no prose):
{"score": <number 0-10>, "summary": "<1-2 sentences>", "issues": [{"severity": "high|medium|low", "element": "<section/element>", "problem": "<what is wrong visually>", "fix": "<concrete change>"}], "strengths": ["<string>"]}`;

export async function critiqueDesignWithVision(
  imageBase64: string,
  mimeType: string,
  userPrompt: string,
  activity?: ActivityContext
): Promise<VisualCritique> {
  const chain = getProviderChain().filter((p) => typeof p.generateJSONWithImage === 'function');
  if (chain.length === 0) {
    throw new Error('No vision-capable provider configured for visual critique');
  }
  console.log(`[VisualQA] Vision provider chain: ${chain.map((p) => p.name).join(' -> ')}`);
  const failures: string[] = [];

  for (const provider of chain) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const rawOutput = await provider.generateJSONWithImage!(
          VISUAL_CRITIQUE_SYSTEM_PROMPT,
          userPrompt,
          imageBase64,
          mimeType
        );
        const critique = visualCritiqueSchema.parse(extractJsonPayload(rawOutput));
        console.log(
          `[VisualQA] ${provider.name} scored design ${critique.score}/10 (${critique.issues.length} issues)`
        );
        activity?.emit({
          stage: 'visual_qa',
          type: 'critique_scored',
          status: critique.score >= 7 ? 'success' : 'warning',
          title: `Visual QA score: ${critique.score}/10`,
          detail: `${truncateDetail(critique.summary, 200)} (${critique.issues.length} issue(s))`,
          provider: provider.name,
          model: provider.model,
        });
        return critique;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (isPermanentError(err) || attempt === 1) {
          failures.push(`${provider.name}: ${message}`);
          console.warn(`[VisualQA Fallback] ${provider.name} critique failed (${message}); trying next provider...`);
          break;
        }
        console.warn(`[VisualQA Retry] ${provider.name} critique attempt ${attempt + 1} failed; retrying...`);
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }

  throw new Error(
    `Visual critique failed (${chain.map((p) => p.name).join(', ')}): ${failures.join(' | ')}`
  );
}

export async function fixDesignWithAI(
  critique: VisualCritique,
  existingFiles: GeneratedFile[],
  providerOverride?: string,
  originalPrompt?: string,
  activity?: ActivityContext
): Promise<AIGenerationResult> {
  const issuesText =
    critique.issues.length > 0
      ? critique.issues
          .map((i, idx) => `${idx + 1}. [${i.severity}] ${i.element}: ${i.problem} -> Fix: ${i.fix}`)
          .join('\n')
      : '- General polish: improve spacing, contrast, and visual hierarchy.';
  const brandGuard = originalPrompt
    ? `\nOriginal user request (preserve brand/product names and facts from it EXACTLY — do not rename the brand): ${originalPrompt}\n`
    : '';
  const prompt = `A visual design review of a screenshot of this website scored it ${critique.score}/10.\nReview summary: ${critique.summary}\nIssues found:\n${issuesText}${brandGuard}\nFix ONLY these visual/design issues. Preserve the existing content, structure, routes, and functionality unless an issue requires changing them. Keep all imports valid so "vite build" still succeeds.`;
  activity?.emit({
    stage: 'fixing_design',
    type: 'thinking',
    status: 'running',
    title: 'Applying visual design fixes',
    detail: `${critique.issues.length} issue(s) to fix from the ${critique.score}/10 critique`,
  });
  return generateReactSite(prompt, existingFiles, providerOverride, activity);
}
