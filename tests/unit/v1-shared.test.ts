import { describe, expect, it } from 'vitest';
import { deriveTitle } from '../../src/server/routes/v1/shared';

describe('v1 shared helpers', () => {
  it('derives the title from the first line of the prompt', () => {
    expect(deriveTitle('Add a health check endpoint')).toBe('Add a health check endpoint');
    expect(deriveTitle('  First line  \nsecond line')).toBe('First line');
  });

  it('falls back to the trimmed prompt when the first line is blank', () => {
    expect(deriveTitle('\n\nThird line')).toBe('Third line');
  });

  it('derives an empty title from an empty or whitespace-only prompt', () => {
    expect(deriveTitle('')).toBe('');
    expect(deriveTitle('   \n\t')).toBe('');
  });

  it('caps the title at 200 characters', () => {
    expect(deriveTitle('x'.repeat(300))).toHaveLength(200);
    expect(deriveTitle(`${'y'.repeat(250)}\nsecond`)).toHaveLength(200);
  });
});
