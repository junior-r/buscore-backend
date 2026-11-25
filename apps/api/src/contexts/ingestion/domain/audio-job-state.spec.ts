import { describe, expect, it } from 'vitest';
import { AUDIO_JOB_STATES, canTransition, TERMINAL_STATES, TRANSITIONS } from './audio-job-state';
import { hasAttemptsLeft } from './audio-job';

/** Every edge of PROJECT_PROPOSAL §6.1, and nothing else. */
const EXPECTED: [string, string][] = [
  ['UPLOADING', 'UPLOADED'],
  ['UPLOADING', 'CANCELLED'],
  ['UPLOADED', 'PREPARING'],
  ['UPLOADED', 'CANCELLED'],
  ['PREPARING', 'READY_FOR_TRANSCRIPTION'],
  ['PREPARING', 'FAILED_PERMANENT'],
  ['READY_FOR_TRANSCRIPTION', 'SUBMITTING'],
  ['READY_FOR_TRANSCRIPTION', 'WAITING_TRANSCRIPTION_API'],
  ['SUBMITTING', 'TRANSCRIBING_REMOTE'],
  ['SUBMITTING', 'WAITING_TRANSCRIPTION_API'],
  ['SUBMITTING', 'FAILED_PERMANENT'],
  ['WAITING_TRANSCRIPTION_API', 'SUBMITTING'],
  ['TRANSCRIBING_REMOTE', 'TRANSCRIPT_RECEIVED'],
  ['TRANSCRIBING_REMOTE', 'WAITING_TRANSCRIPTION_API'],
  ['TRANSCRIBING_REMOTE', 'SUBMITTING'],
  ['TRANSCRIBING_REMOTE', 'FAILED_PERMANENT'],
  ['TRANSCRIPT_RECEIVED', 'INDEXING'],
  ['INDEXING', 'ENRICHING'],
  ['ENRICHING', 'COMPLETED'],
  ['ENRICHING', 'COMPLETED_PARTIAL'],
  ['COMPLETED_PARTIAL', 'ENRICHING'],
  ['FAILED_PERMANENT', 'READY_FOR_TRANSCRIPTION'],
  ['FAILED_PERMANENT', 'UPLOADED'], // admin retry of a preparation failure (not in the §6.1 diagram)
];

describe('AudioJob transition table', () => {
  it('allows exactly the documented edges (full matrix)', () => {
    const allowed = new Set(EXPECTED.map(([a, b]) => `${a}>${b}`));
    for (const from of AUDIO_JOB_STATES) {
      for (const to of AUDIO_JOB_STATES) {
        expect(canTransition(from, to), `${from} → ${to}`).toBe(allowed.has(`${from}>${to}`));
      }
    }
  });

  it('WAITING_TRANSCRIPTION_API only resumes (never fails by itself)', () => {
    expect(TRANSITIONS.WAITING_TRANSCRIPTION_API).toEqual(['SUBMITTING']);
  });

  it('COMPLETED and CANCELLED are final; FAILED_PERMANENT only by admin retry', () => {
    expect(TRANSITIONS.COMPLETED).toEqual([]);
    expect(TRANSITIONS.CANCELLED).toEqual([]);
    expect(TERMINAL_STATES).toContain('FAILED_PERMANENT');
  });

  it('counts attempts against the maximum', () => {
    expect(hasAttemptsLeft({ attempt: 0 }, 3)).toBe(true);
    expect(hasAttemptsLeft({ attempt: 2 }, 3)).toBe(false);
  });
});
