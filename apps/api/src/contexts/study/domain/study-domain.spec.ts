import { describe, expect, it } from 'vitest';
import { cloze, dedupKey, deterministicCards } from './cards';
import { replay } from './scheduling';

const t = (iso: string) => new Date(iso);

describe('FSRS replay', () => {
  it('schedules a new card and grows the interval with good reviews', () => {
    const first = replay([{ rating: 3, reviewedAt: t('2026-11-23T10:00:00Z') }])!;
    expect(first).toMatchObject({ reps: 1, lapses: 0, state: 1 });
    expect(first.due.getTime()).toBeGreaterThan(t('2026-11-23T10:00:00Z').getTime());
    const later = replay([
      { rating: 3, reviewedAt: t('2026-11-23T10:00:00Z') },
      { rating: 3, reviewedAt: t('2026-11-23T10:10:00Z') },
      { rating: 3, reviewedAt: t('2026-11-25T10:00:00Z') },
    ])!;
    expect(later.state).toBe(2);
    expect(later.due.getTime() - t('2026-11-25T10:00:00Z').getTime()).toBeGreaterThan(2 * 86_400_000);
  });

  it('"Again" counts a lapse once the card is in review', () => {
    const s = replay([
      { rating: 4, reviewedAt: t('2026-11-01T10:00:00Z') },
      { rating: 1, reviewedAt: t('2026-11-20T10:00:00Z') },
    ])!;
    expect(s.lapses).toBe(1);
    expect(s.state).toBe(3);
  });

  it('is independent of arrival order (offline batches synced late)', () => {
    const reviews = [
      { rating: 3 as const, reviewedAt: t('2026-11-23T10:00:00Z') },
      { rating: 2 as const, reviewedAt: t('2026-11-24T10:00:00Z') },
      { rating: 4 as const, reviewedAt: t('2026-11-27T10:00:00Z') },
    ];
    expect(replay([reviews[2]!, reviews[0]!, reviews[1]!])).toEqual(replay(reviews));
    expect(replay([])).toBeNull();
  });
});

describe('deterministic cards', () => {
  const concept = {
    id: 'c1',
    name: 'MOSFET',
    aliases: ['transistor de potencia'],
    definition: 'Transistor de efecto de campo que conmuta la corriente de la fase.',
    mentions: [{ sessionId: 's1', startMs: 5000, quote: 'Cada fase tiene dos MOSFET: el del lado alto y el del lado bajo.' }],
  };

  it('builds a definition card and a cloze card from the grounded quote', () => {
    const cards = deterministicCards(concept);
    expect(cards.map((c) => c.type)).toEqual(['DEFINITION', 'CLOZE']);
    expect(cards[0]).toMatchObject({ front: '¿Qué es «MOSFET»?', back: concept.definition, quoteStartMs: 5000 });
    expect(cards[1]).toMatchObject({ front: 'Completa: «Cada fase tiene dos _____: el del lado alto y el del lado bajo.»', back: 'MOSFET' });
  });

  it('cloze matches whole words, accents and case insensitively, longest name first', () => {
    expect(cloze('El díodo de cuerpo conduce', ['diodo'])).toEqual({ front: 'El _____ de cuerpo conduce', answer: 'díodo' });
    expect(cloze('Los MOSFETs del VRM', ['MOSFET'])).toBeNull();
    expect(cloze('la fase del VRM conmuta', ['fase', 'fase del VRM'])?.answer).toBe('fase del VRM');
  });

  it('no grounded mention, no cards; dedup keys ignore accents and spacing', () => {
    expect(deterministicCards({ ...concept, mentions: [] })).toEqual([]);
    expect(dedupKey('c1', 'QA', '¿Qué  es el díodo?')).toBe(dedupKey('c1', 'QA', '¿qué es el diodo?'));
    expect(dedupKey('c1', 'QA', 'x')).not.toBe(dedupKey('c1', 'CLOZE', 'x'));
  });
});
