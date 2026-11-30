import React, { useEffect, useState, useCallback, useRef } from 'react';
import { LoadingSpinner, Checkbox } from '../components/ui';
import { useWallet } from '@/contexts/WalletContext';
import { getFiatSettings, saveFiatSettings } from '../services/settings';
import type { FiatCurrency } from '@breeztech/breez-sdk-spark';
import SlideInPage from '../components/layout/SlideInPage';
import { ChevronUpIcon, ChevronDownIcon, DragHandleIcon } from '../components/Icons';
import { logger, LogCategory } from '@/services/logger';
import { useTranslation } from 'react-i18next';
import { currencySymbol, fiatName } from '../utils/fiatDisplay';

interface FiatCurrenciesPageProps {
  onBack: () => void;
}

const FiatCurrenciesPage: React.FC<FiatCurrenciesPageProps> = ({ onBack }) => {
  const { t, i18n } = useTranslation('common');
  const wallet = useWallet();
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [currencies, setCurrencies] = useState<FiatCurrency[]>([]);
  const [selectedCurrencies, setSelectedCurrencies] = useState<string[]>([]);
  const [draggedItem, setDraggedItem] = useState<string | null>(null);

  useEffect(() => {
    const loadData = async () => {
      try {
        setIsLoading(true);

        // Load saved settings
        const settings = getFiatSettings();
        setSelectedCurrencies(settings.selectedCurrencies);

        // Load available currencies from SDK
        const fiatCurrencies = (await wallet.listFiatCurrencies()).currencies;
        setCurrencies(fiatCurrencies);
      } catch (error) {
        logger.error(LogCategory.SDK, 'Failed to load fiat currencies', {
          error: error instanceof Error ? error.message : String(error),
        });
        setLoadError(true);
      } finally {
        setIsLoading(false);
      }
    };

    loadData();
  }, [wallet]);

  const handleToggleCurrency = useCallback((currencyId: string) => {
    setSelectedCurrencies(prev => {
      let newSelection: string[];
      if (prev.includes(currencyId)) {
        // Remove currency
        newSelection = prev.filter(id => id !== currencyId);
      } else {
        // Add currency at the end
        newSelection = [...prev, currencyId];
      }
      // Save immediately
      saveFiatSettings({ selectedCurrencies: newSelection });
      return newSelection;
    });
  }, []);

  // Pointer events rather than HTML5 drag and drop: a touch screen never starts that drag.
  const rowRefs = useRef(new Map<string, HTMLElement>());

  const handleDragStart = useCallback((e: React.PointerEvent, currencyId: string) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDraggedItem(currencyId);
  }, []);

  const handleDragMove = useCallback((e: React.PointerEvent) => {
    if (!draggedItem) return;
    const over = [...rowRefs.current].find(([, el]) => {
      const rect = el.getBoundingClientRect();
      return e.clientY >= rect.top && e.clientY <= rect.bottom;
    });
    const targetId = over?.[0];
    if (!targetId || targetId === draggedItem) return;

    setSelectedCurrencies(prev => {
      const draggedIndex = prev.indexOf(draggedItem);
      const targetIndex = prev.indexOf(targetId);

      if (draggedIndex === -1 || targetIndex === -1) return prev;

      const newOrder = [...prev];
      newOrder.splice(draggedIndex, 1);
      newOrder.splice(targetIndex, 0, draggedItem);
      return newOrder;
    });
  }, [draggedItem]);

  const handleDragEnd = useCallback(() => {
    setDraggedItem(null);
    setSelectedCurrencies(prev => {
      saveFiatSettings({ selectedCurrencies: prev });
      return prev;
    });
  }, []);

  const handleMoveUp = useCallback((currencyId: string) => {
    setSelectedCurrencies(prev => {
      const index = prev.indexOf(currencyId);
      if (index <= 0) return prev;

      const newOrder = [...prev];
      [newOrder[index - 1], newOrder[index]] = [newOrder[index], newOrder[index - 1]];

      saveFiatSettings({ selectedCurrencies: newOrder });
      return newOrder;
    });
  }, []);

  const handleMoveDown = useCallback((currencyId: string) => {
    setSelectedCurrencies(prev => {
      const index = prev.indexOf(currencyId);
      if (index === -1 || index >= prev.length - 1) return prev;

      const newOrder = [...prev];
      [newOrder[index], newOrder[index + 1]] = [newOrder[index + 1], newOrder[index]];

      saveFiatSettings({ selectedCurrencies: newOrder });
      return newOrder;
    });
  }, []);

  // Get currency info helper
  const getCurrencyInfo = (currencyId: string): FiatCurrency | undefined => {
    return currencies.find(c => c.id === currencyId);
  };

  // Separate selected and unselected currencies
  const selectedCurrencyList = selectedCurrencies
    .map(id => getCurrencyInfo(id))
    .filter((c): c is FiatCurrency => c !== undefined);

  const unselectedCurrencyList = currencies
    .filter(c => !selectedCurrencies.includes(c.id))
    .sort((a, b) => a.id.localeCompare(b.id));

  return (
    <SlideInPage title={t('pages.fiatCurrencies')} closeStyle="back" onClose={onBack} slideFrom="right">
      {isLoading ? (
        <div className="flex items-center justify-center py-12">
          <LoadingSpinner />
        </div>
      ) : loadError ? (
        <div className="p-4 text-center text-spark-text-muted">
          {t('labels.fiatLoadFailed')}
        </div>
      ) : (
        <div className="p-4 space-y-2">
          {/* Selected currencies - with drag handles */}
          {selectedCurrencyList.map((currency, index) => (
            <div
              key={currency.id}
              ref={(el) => { if (el) rowRefs.current.set(currency.id, el); else rowRefs.current.delete(currency.id); }}
              className={`flex items-center gap-3 p-3 bg-spark-dark border border-spark-border rounded-xl transition-all ${draggedItem === currency.id ? 'opacity-50' : ''
                }`}
            >
              {/* Checkbox */}
              <Checkbox
                checked={selectedCurrencies.includes(currency.id)}
                onChange={() => handleToggleCurrency(currency.id)}
              />

              {/* Currency info */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-display font-semibold text-spark-text-primary">
                    {currency.id}
                  </span>
                  {currencySymbol(currency.id, i18n.language, currency.info.symbol?.grapheme) !== currency.id && (
                    <span className="text-spark-text-muted">
                      ({currencySymbol(currency.id, i18n.language, currency.info.symbol?.grapheme)})
                    </span>
                  )}
                </div>
                <p className="text-sm text-spark-text-muted truncate">
                  {fiatName(currency.id, i18n.language, currency.info.name)}
                </p>
              </div>

              {/* Reorder buttons (mobile-friendly) */}
              <div className="flex flex-col gap-0.5">
                <button
                  onClick={() => handleMoveUp(currency.id)}
                  disabled={index === 0}
                  className="p-1 text-spark-text-muted hover:text-spark-text-primary disabled:opacity-30 disabled:cursor-not-allowed"
                  aria-label={t('a11y.moveUp')}
                >
                  <ChevronUpIcon />
                </button>
                <button
                  onClick={() => handleMoveDown(currency.id)}
                  disabled={index === selectedCurrencyList.length - 1}
                  className="p-1 text-spark-text-muted hover:text-spark-text-primary disabled:opacity-30 disabled:cursor-not-allowed"
                  aria-label={t('a11y.moveDown')}
                >
                  <ChevronDownIcon />
                </button>
              </div>

              {/* Drag handle */}
              <div
                data-testid={`fiat-drag-${currency.id}`}
                onPointerDown={(e) => handleDragStart(e, currency.id)}
                onPointerMove={handleDragMove}
                onPointerUp={handleDragEnd}
                onPointerCancel={handleDragEnd}
                className="touch-none cursor-grab active:cursor-grabbing text-spark-text-muted hover:text-spark-text-secondary p-3 -m-2"
              >
                <DragHandleIcon />
              </div>
            </div>
          ))}

          {/* Unselected currencies */}
          {unselectedCurrencyList.map((currency) => (
            <div
              key={currency.id}
              className="flex items-center gap-3 p-3 bg-spark-dark/50 border border-spark-border/50 rounded-xl"
            >
              {/* Checkbox */}
              <Checkbox
                checked={false}
                onChange={() => handleToggleCurrency(currency.id)}
              />

              {/* Currency info */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-display font-medium text-spark-text-secondary">
                    {currency.id}
                  </span>
                  {currencySymbol(currency.id, i18n.language, currency.info.symbol?.grapheme) !== currency.id && (
                    <span className="text-spark-text-muted">
                      ({currencySymbol(currency.id, i18n.language, currency.info.symbol?.grapheme)})
                    </span>
                  )}
                </div>
                <p className="text-sm text-spark-text-muted truncate">
                  {fiatName(currency.id, i18n.language, currency.info.name)}
                </p>
              </div>

              {/* Invisible placeholders to match selected row height */}
              <div className="flex flex-col gap-0.5 invisible">
                <div className="p-1"><ChevronUpIcon /></div>
                <div className="p-1"><ChevronDownIcon /></div>
              </div>
              <div className="p-1 invisible">
                <DragHandleIcon />
              </div>
            </div>
          ))}
        </div>
      )}
    </SlideInPage>
  );
};

export default FiatCurrenciesPage;
