import { z } from 'zod';

export interface GeneratedFile {
  path: string;
  content: string;
}

export interface AIGenerationResult {
  files: GeneratedFile[];
  summary: string;
  provider: string;
}

/**
 * Provider-agnostic interface so new LLM backends can be plugged in without
 * changing any generation or deployment logic.
 */
export interface LLMProvider {
  readonly name: string;
  generateJSON(systemPrompt: string, userPrompt: string): Promise<string>;
}

const readFilesActionSchema = z.object({
  action: z.literal('read_files'),
  paths: z.array(z.string().min(1)).min(1)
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

const aiActionSchema = z.union([readFilesActionSchema, applyChangesActionSchema]);

// In-memory cache of Gemini cachedContent resource names keyed by model+promptHash
const geminiCacheStore = new Map<string, { name: string; expiresAt: number }>();

async function getOrCreateGeminiCache(
  apiKey: string,
  model: string,
  systemPrompt: string
): Promise<string | null> {
  const cacheKey = `${model}:${systemPrompt.length}`;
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

  async generateJSON(systemPrompt: string, userPrompt: string): Promise<string> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY is not configured in environment variables');
    }

    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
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
      body: JSON.stringify(requestBody)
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
}

class OpenAIProvider implements LLMProvider {
  readonly name = 'openai';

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

const PROVIDERS: Record<string, () => LLMProvider> = {
  gemini: () => new GeminiProvider(),
  openai: () => new OpenAIProvider(),
  anthropic: () => new AnthropicProvider()
};

export function getLLMProvider(providerName?: string): LLMProvider {
  const key = (providerName || process.env.AI_PROVIDER || 'gemini').toLowerCase().trim();
  const factory = PROVIDERS[key];
  if (!factory) {
    throw new Error(`Unsupported AI provider "${key}". Available: ${Object.keys(PROVIDERS).join(', ')}`);
  }
  return factory();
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
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>AI Generated App</title>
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
    extend: {}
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

You MUST respond with ONLY a valid JSON object using ONE of these two schemas:

1) To inspect specific existing files before editing (only when modifying an existing project):
{
  "action": "read_files",
  "paths": ["src/components/Navbar.tsx"]
}

2) To create or update files:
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
- Make the UI modern, responsive, and polished using Tailwind CSS utility classes and lucide-react icons.`;

function extractJsonPayload(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const jsonString = fencedMatch ? fencedMatch[1] : trimmed;
  return JSON.parse(jsonString);
}

function normalizePath(filePath: string): string {
  return filePath.replace(/^\/+/, '').replace(/\\/g, '/').trim();
}

const MAX_TOOL_STEPS = 3;

export async function generateReactSite(
  prompt: string,
  existingFiles: GeneratedFile[] = [],
  providerOverride?: string
): Promise<AIGenerationResult> {
  const provider = getLLMProvider(providerOverride);

  const existingFileMap = new Map<string, string>();
  for (const f of existingFiles) {
    existingFileMap.set(normalizePath(f.path), f.content);
  }

  let userPrompt = `User request:\n${prompt}`;
  if (existingFiles.length > 0) {
    // Selective Context: send only file paths first instead of dumping every file's content
    const fileTree = Array.from(existingFileMap.keys()).sort().join('\n');
    userPrompt = `Existing project file tree:\n${fileTree}\n\nFollow-up change request:\n${prompt}\n\nUse "read_files" if you need to inspect specific files, or directly return "apply_changes" with only the modified/new files.`;
  }

  let finalChanges: z.infer<typeof applyChangesActionSchema> | null = null;

  for (let step = 0; step < MAX_TOOL_STEPS; step++) {
    const rawOutput = await provider.generateJSON(SYSTEM_PROMPT, userPrompt);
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

      console.log(`[AI Selective Context] Step ${step + 1}: loaded ${parsed.paths.join(', ')}`);
      userPrompt += `\n\nRequested file contents:\n${requestedContents}\n\nNow return "apply_changes" with only the modified or newly created files.`;
      continue;
    }

    finalChanges = parsed as z.infer<typeof applyChangesActionSchema>;
    break;
  }

  if (!finalChanges) {
    throw new Error('AI exceeded maximum file-reading steps without applying changes');
  }

  // Start from existing files (if iterating) or locked base template (if new)
  const fileMap = new Map<string, string>();
  if (existingFiles.length > 0) {
    for (const [path, content] of existingFileMap.entries()) {
      fileMap.set(path, content);
    }
  } else {
    for (const [path, content] of Object.entries(BASE_TEMPLATE_FILES)) {
      fileMap.set(path, content);
    }
  }

  // Merge AI-generated files
  for (const file of finalChanges.files) {
    const cleanPath = normalizePath(file.path);
    if (cleanPath === 'package.json') continue; // Protect base package.json structure
    fileMap.set(cleanPath, file.content);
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
    provider: provider.name
  };
}
