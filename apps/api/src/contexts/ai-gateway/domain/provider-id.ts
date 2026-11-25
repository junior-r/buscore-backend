export const PROVIDER_IDS = ['openrouter', 'claude-cli', 'opencode-cli', 'ollama'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];
