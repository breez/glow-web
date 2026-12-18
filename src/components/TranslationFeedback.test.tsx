import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import i18n from 'i18next';
import { ToastProvider } from '@/contexts/ToastContext';
import TranslationFeedback from './TranslationFeedback';

vi.mock('@/utils/safeAreaInsets', () => ({ safeAreaTop: '40px', safeAreaTopInset: '40px', safeAreaBottom: '0px' }));
vi.mock('@/services/translationFeedback', () => ({
  findTranslatedText: () => ({ text: 'Settings', keys: ['common:settings.title'] }),
  sendFeedback: vi.fn(),
}));

describe('translation feedback chip', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await i18n.changeLanguage('en');
  });

  // happy-dom drops CSS math from style.top, so read what React writes instead.
  it('stays below the status bar when held near the top of the screen', () => {
    const setTop = vi.spyOn(CSSStyleDeclaration.prototype, 'top', 'set');
    render(
      <ToastProvider>
        <TranslationFeedback />
      </ToastProvider>,
    );

    fireEvent.pointerDown(document.body, { clientX: 200, clientY: 30 });
    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(screen.getByRole('button', { name: 'Translation Feedback' })).toBeInTheDocument();
    expect(setTop).toHaveBeenLastCalledWith('max(-26px, calc(40px + 0.5rem))');
  });
});
