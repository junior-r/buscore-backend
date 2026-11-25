import { describe, expect, it } from 'vitest';
import { evaluateFreeFirst, type FreeFirstSettings } from './free-first-policy';

const locked: FreeFirstSettings = {
  enabledProviders: ['openrouter', 'claude-cli'],
  openRouterModels: ['inclusionai/ling-3.2-flash:free', 'liquid/lfm-3-1.7b:free'],
  openRouterFreeOnly: true,
  openRouterAllowPaid: false,
  claudeCliAuthMode: 'subscription',
  claudeCliAllowedOrigins: ['OWNER', 'SYSTEM'],
  anthropicApiCredentialPresent: false,
};

const codes = (s: FreeFirstSettings) => evaluateFreeFirst(s).violations.map((v) => v.code);

describe('evaluateFreeFirst', () => {
  it('accepts the locked setup and prints the boot summary', () => {
    const report = evaluateFreeFirst(locked);
    expect(report.violations).toEqual([]);
    expect(report.summary).toBe(
      'FREE_FIRST: openrouter=free-only claude-cli=subscription-only paid-overrides=none',
    );
  });

  it('rejects an Anthropic API credential in the environment', () => {
    expect(codes({ ...locked, anthropicApiCredentialPresent: true })).toEqual(['ANTHROPIC_API_CREDENTIAL']);
  });

  it('rejects paid OpenRouter models', () => {
    expect(codes({ ...locked, openRouterModels: ['openai/gpt-5', 'x/y:free'] })).toEqual(['OPENROUTER_PAID_MODEL']);
  });

  it('rejects disabling free-only without the explicit owner override', () => {
    expect(codes({ ...locked, openRouterFreeOnly: false })).toEqual(['OPENROUTER_FREE_ONLY_DISABLED']);
  });

  it('allows paid models only with OPENROUTER_ALLOW_PAID, and warns', () => {
    const report = evaluateFreeFirst({ ...locked, openRouterAllowPaid: true, openRouterModels: ['openai/gpt-5'] });
    expect(report.violations).toEqual([]);
    expect(report.warnings).toHaveLength(1);
  });

  it('rejects a non-subscription claude-cli auth mode', () => {
    expect(codes({ ...locked, claudeCliAuthMode: 'api-key' })).toEqual(['CLAUDE_CLI_AUTH_MODE']);
  });

  it('rejects claude-cli serving classmates', () => {
    expect(codes({ ...locked, claudeCliAllowedOrigins: ['OWNER', 'MEMBER'] })).toEqual(['CLAUDE_CLI_ORIGIN']);
  });

  it('ignores provider rules for disabled providers', () => {
    expect(codes({ ...locked, enabledProviders: [], claudeCliAuthMode: 'x', openRouterModels: ['paid/x'] })).toEqual([]);
  });
});
