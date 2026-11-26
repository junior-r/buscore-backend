import { describe, expect, it } from 'vitest';
import { buildCandidateChain, type RoutingInput } from './routing-policy';

const base: Omit<RoutingInput, 'task' | 'origin'> = {
  externalAiAllowed: true,
  route: undefined,
  enabledProviders: ['openrouter', 'claude-cli'],
  claudeCliAllowedOrigins: ['OWNER', 'SYSTEM'],
};

describe('vision routing', () => {
  it('detailed analysis for the owner: claude-cli (subscription) first, then OpenRouter :free', () => {
    expect(buildCandidateChain({ ...base, task: 'VISION', origin: 'OWNER' }).chain).toEqual(['claude-cli', 'openrouter']);
  });

  it("a classmate's photo never reaches the owner's CLI", () => {
    const r = buildCandidateChain({ ...base, task: 'VISION', origin: 'MEMBER' });
    expect(r.chain).toEqual(['openrouter']);
    expect(r.excluded).toEqual([{ provider: 'claude-cli', reason: 'ORIGIN_NOT_ALLOWED' }]);
  });

  it('quick analysis is OpenRouter :free only, even for the owner', () => {
    expect(buildCandidateChain({ ...base, task: 'VISION_QUICK', origin: 'OWNER' }).chain).toEqual(['openrouter']);
  });

  it('no external provider when the linked category forbids external AI', () => {
    expect(buildCandidateChain({ ...base, task: 'VISION', origin: 'OWNER', externalAiAllowed: false }).chain).toEqual([]);
  });
});
