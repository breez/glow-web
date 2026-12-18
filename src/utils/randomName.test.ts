import { describe, expect, it } from 'vitest';
import { randomInt } from './randomName';

describe('randomInt', () => {
  it('stays in range and reaches every value', () => {
    for (const n of [1, 3, 25, 26, 9000]) {
      const seen = new Set<number>();
      for (let i = 0; i < 20_000; i++) {
        const value = randomInt(n);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThan(n);
        seen.add(value);
      }
      if (n <= 26) expect(seen.size).toBe(n);
    }
  });
});
