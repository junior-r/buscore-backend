import { describe, expect, it } from 'vitest';
import { jobProgress, stageProgress } from './job-progress';

describe('jobProgress', () => {
  it('moves through the transcription band with the provider progress', () => {
    expect(jobProgress('TRANSCRIBING_REMOTE', 0)).toBe(0.15);
    expect(jobProgress('TRANSCRIBING_REMOTE', 0.5)).toBe(0.475);
    expect(jobProgress('TRANSCRIBING_REMOTE', 1)).toBe(0.8);
  });

  it('never goes backwards between consecutive states', () => {
    const order = ['UPLOADING', 'UPLOADED', 'PREPARING', 'READY_FOR_TRANSCRIPTION', 'SUBMITTING', 'TRANSCRIBING_REMOTE', 'TRANSCRIPT_RECEIVED', 'INDEXING', 'ENRICHING', 'COMPLETED'];
    const values = order.map((s) => jobProgress(s, null)!);
    expect([...values].sort((a, b) => a - b)).toEqual(values);
  });

  it('clamps bad provider values and has no bar for failures', () => {
    expect(jobProgress('TRANSCRIBING_REMOTE', 7)).toBe(0.8);
    expect(jobProgress('TRANSCRIBING_REMOTE', Number.NaN)).toBe(0.15);
    expect(jobProgress('FAILED_PERMANENT', null)).toBeNull();
    expect(jobProgress('CANCELLED', 0.4)).toBeNull();
  });

  it('reports step progress only while transcribing', () => {
    expect(stageProgress('TRANSCRIBING_REMOTE', 0.42)).toBe(0.42);
    expect(stageProgress('TRANSCRIBING_REMOTE', null)).toBeNull();
    expect(stageProgress('INDEXING', 0.42)).toBeNull();
  });
});
