/**
 * Quota rules (PROJECT_PROPOSAL §5.11, §5.12). Pure: the ledger (Valkey) supplies the counters.
 * OpenRouter free tier without credits: 20 requests/min and 50 requests/day, reset 00:00 UTC.
 * Batch work may not spend the interactive reserve kept for Q&A and voice.
 */
export interface QuotaLimits {
  /** Requests per UTC day (0 = unlimited). */
  readonly daily: number;
  /** Requests per minute (0 = unlimited). */
  readonly perMinute: number;
  /** Daily requests only interactive tasks may use. */
  readonly interactiveReserve: number;
  /** Notional monthly cost cap in USD (claude-cli capacity guard; 0 = none). */
  readonly monthlyBudgetUsd: number;
}

export interface QuotaUsage {
  readonly today: number;
  readonly thisMinute: number;
  readonly monthCostUsd: number;
}

export type QuotaDecision = { readonly ok: true } | { readonly ok: false; readonly reason: string; readonly resetAt: Date };

export const nextUtcMidnight = (now: Date): Date => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
const nextMinute = (now: Date): Date => new Date(Math.floor(now.getTime() / 60_000) * 60_000 + 60_000);
const nextUtcMonth = (now: Date): Date => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

/** Stop routing to claude-cli at 90 % of the budget, keeping the rest for the owner's own use. */
export const BUDGET_STOP_RATIO = 0.9;

export function decideQuota(limits: QuotaLimits, usage: QuotaUsage, interactive: boolean, now: Date): QuotaDecision {
  if (limits.perMinute > 0 && usage.thisMinute >= limits.perMinute) {
    return { ok: false, reason: 'per-minute limit', resetAt: nextMinute(now) };
  }
  if (limits.daily > 0) {
    const allowed = interactive ? limits.daily : Math.max(0, limits.daily - limits.interactiveReserve);
    if (usage.today >= allowed) {
      return { ok: false, reason: interactive ? 'daily limit' : 'daily limit (interactive reserve kept)', resetAt: nextUtcMidnight(now) };
    }
  }
  if (limits.monthlyBudgetUsd > 0 && usage.monthCostUsd >= limits.monthlyBudgetUsd * BUDGET_STOP_RATIO) {
    return { ok: false, reason: 'monthly budget guard', resetAt: nextUtcMonth(now) };
  }
  return { ok: true };
}
