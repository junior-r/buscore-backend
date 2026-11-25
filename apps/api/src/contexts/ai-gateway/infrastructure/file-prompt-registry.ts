import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Prompt, PromptRegistry } from '../application/ports/gateway-state.port';

const KEY = /^[a-z0-9][a-z0-9-]{1,78}$/;

/**
 * Prompts as Markdown files `prompts/<id>/<version>.md` (PROJECT_PROPOSAL §5.7), loaded and hashed
 * at boot. Front matter: `id`, `version`, `temperature`, `maxOutputTokens`; body sections
 * `## System` and `## User` (the user part may use `{{placeholders}}`). A malformed file stops the
 * boot: better than discovering it in the middle of an enrichment batch.
 */
export class FilePromptRegistry implements PromptRegistry {
  private readonly prompts = new Map<string, Prompt>();

  constructor(dir: string) {
    for (const id of readdirSync(dir)) {
      const folder = join(dir, id);
      if (!statSync(folder).isDirectory()) continue;
      for (const file of readdirSync(folder).filter((f) => f.endsWith('.md'))) {
        const prompt = parsePrompt(readFileSync(join(folder, file), 'utf8'), `${id}/${file}`);
        if (prompt.id !== id || `${prompt.version}.md` !== file) throw new Error(`prompt ${id}/${file}: front matter id/version must match the path`);
        this.prompts.set(`${prompt.id}@${prompt.version}`, prompt);
      }
    }
  }

  get(id: string, version: string): Prompt {
    const prompt = this.prompts.get(`${id}@${version}`);
    if (!prompt) throw new Error(`unknown prompt ${id}@${version}`);
    return prompt;
  }

  list(): Prompt[] {
    return [...this.prompts.values()];
  }
}

export function parsePrompt(source: string, where: string): Prompt {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source.replace(/\r\n/g, '\n'));
  if (!match) throw new Error(`prompt ${where}: missing front matter`);
  const meta = Object.fromEntries(
    (match[1] ?? '')
      .split('\n')
      .map((line) => line.split(/:\s*/, 2))
      .filter((kv): kv is [string, string] => kv.length === 2)
      .map(([k, v]) => [k.trim(), v.trim()]),
  );
  const body = match[2] ?? '';
  const system = section(body, 'System');
  const user = section(body, 'User');
  const id = meta['id'] ?? '';
  const version = meta['version'] ?? '';
  const temperature = Number(meta['temperature'] ?? '0.2');
  const maxOutputTokens = Number(meta['maxOutputTokens'] ?? '4000');
  if (!KEY.test(id) || !/^v\d+$/.test(version)) throw new Error(`prompt ${where}: invalid id/version`);
  if (!system || !user) throw new Error(`prompt ${where}: needs "## System" and "## User" sections`);
  if (!(temperature >= 0 && temperature <= 1) || !(maxOutputTokens >= 256 && maxOutputTokens <= 32_000)) throw new Error(`prompt ${where}: invalid temperature/maxOutputTokens`);
  return { id, version, temperature, maxOutputTokens, system, user, sha256: createHash('sha256').update(source).digest('hex') };
}

function section(body: string, name: string): string {
  const re = new RegExp(`^## ${name}\\s*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm');
  return (re.exec(body)?.[1] ?? '').trim();
}
