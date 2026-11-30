import { describe, expect, it } from 'vitest';
import { renderLockdownStep } from './lockdownStep';

describe('renderLockdownStep', () => {
  it('bolds the labels and keeps any other markup as text', () => {
    const span = renderLockdownStep('Open <strong>Privacy & Security</strong> <img src=x onerror=alert(1)>');
    expect(span.querySelector('img')).toBeNull();
    expect(span.querySelector('strong')?.textContent).toBe('Privacy & Security');
    expect(span.textContent).toBe('Open Privacy & Security <img src=x onerror=alert(1)>');
  });
});
