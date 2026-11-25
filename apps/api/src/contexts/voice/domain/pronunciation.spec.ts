import { describe, expect, it } from 'vitest';
import { speakable } from './pronunciation';

describe('speakable', () => {
  it('expands quantities, active-low signals, rails and part numbers', () => {
    expect(speakable('El VCORE ronda 1.2 V y el condensador es de 100nF.')).toBe('El V core ronda 1,2 voltios y el condensador es de 100 nanofaradios.');
    // PROJECT_PROPOSAL §5.10: "SLP_S3#" → "S-L-P S3 negado".
    expect(speakable('Revisa SLP_S3# y PWR_BTN_N antes de PP3V3_S5.')).toBe('Revisa S L P S3 negado y P W R B T N negado antes de PP3V3 S5.');
    expect(speakable('Cambia el IRF3205 del VRM.')).toBe('Cambia el I R F 3 2 0 5 del VRM.');
    expect(speakable('menos de 10 Ω, señal PG')).toBe('menos de 10 ohmios, señal P G');
  });

  it('keeps acronyms read as words and plain text untouched', () => {
    expect(speakable('El MOSFET del lado alto y la CPU.')).toBe('El MOSFET del lado alto y la CPU.');
    expect(speakable('sin cambios aquí')).toBe('sin cambios aquí');
  });
});
