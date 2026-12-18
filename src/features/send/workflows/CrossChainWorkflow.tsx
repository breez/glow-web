import { useTranslation } from 'react-i18next';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import type {
  CrossChainAddressDetails,
  CrossChainRoutePair,
  PrepareSendPaymentResponse,
  SdkError,
} from '@breeztech/breez-sdk-spark';
import { PrimaryButton, SecondaryButton } from '../../../components/ui';
import { useSheetBack, useSheetOwnsScroll } from '../../../components/ui/sheets/BottomSheetCardContext';
import { SpinnerIcon } from '../../../components/Icons';
import { FeeBreakdownCard } from '../../../components/FeeBreakdownCard';
import { CrossChainAssetStep } from '../../../components/crossChain/CrossChainAssetStep';
import { CrossChainChainStep } from '../../../components/crossChain/CrossChainChainStep';
import { useWallet, useWalletInfo } from '../../../contexts/WalletContext';
import { useStableBalance } from '../../../contexts/StableBalanceContext';
import { useFiatData } from '../../../contexts/FiatDataContext';
import { SatAmount } from '../../../components/SatAmount';
import { FiatAmount } from '../../../components/FiatAmount';
import { useCrossChainRouteGroups } from '../../../hooks/useCrossChainRouteGroups';
import { buildTokenDisplayConfig, formatTokenAmount } from '../../../utils/tokenFormatting';
import { logger, LogCategory } from '@/services/logger';
import { getProviderDisplayName } from '../../../utils/paymentDescription';
import { truncateAddress, formatChainName, formatCrossChainAmount, formatReceiveAmount } from '../../../utils/crossChainFormat';
import {
  assetDisplayName,
  assetMatchesGroup,
  buildGroupLookup,
  chainGroupKey as chainGroupKeyWith,
  crossChainCardClass,
  crossChainFriendlyError,
  isCrossChainDisabled,
} from '../../../utils/crossChainRoutes';
import { formatError } from '@/utils/formatError';

type WorkflowStep = 'loading' | 'asset' | 'chain' | 'provider' | 'confirm';

interface CrossChainWorkflowProps {
  addressDetails: CrossChainAddressDetails;
  amountSats: number;
  feesIncluded: boolean;
  tokenIdentifier?: string | null;
  onBack: () => void;
  onRun: (runner: () => Promise<void>) => Promise<void>;
}

interface ProviderQuote {
  route: CrossChainRoutePair;
  response: PrepareSendPaymentResponse | null;
  error: string | null;
  loading: boolean;
}

const CrossChainWorkflow: React.FC<CrossChainWorkflowProps> = ({
  addressDetails,
  amountSats,
  feesIncluded,
  tokenIdentifier,
  onBack,
  onRun,
}) => {
  const { t } = useTranslation(['critical', 'common']);
  const wallet = useWallet();
  const walletInfo = useWalletInfo();
  const stableBalance = useStableBalance();
  const { fiatCurrencies } = useFiatData();
  const [step, setStep] = useState<WorkflowStep>('loading');
  const [routes, setRoutes] = useState<CrossChainRoutePair[]>([]);
  const [selectedAsset, setSelectedAsset] = useState<string | null>(null);
  const [selectedChain, setSelectedChain] = useState<string | null>(null);
  const [prepareResponse, setPrepareResponse] = useState<PrepareSendPaymentResponse | null>(null);
  const [providerQuotes, setProviderQuotes] = useState<Map<string, ProviderQuote>>(new Map());
  const [error, setError] = useState<string | null>(null);
  // Pending selections (user highlights, then clicks Continue)
  const [pendingAsset, setPendingAsset] = useState<string | null>(null);
  const [pendingChain, setPendingChain] = useState<string | null>(null);
  const [pendingProvider, setPendingProvider] = useState<string | null>(null);

  // Stable balance detection
  const useUsdb = stableBalance.isActive && !!stableBalance.tokenIdentifier && stableBalance.btcFiatRate > 0 && !!stableBalance.displayConfig;
  const effectiveAmount = tokenIdentifier
    ? BigInt(amountSats)
    : useUsdb
      ? BigInt(Math.round(amountSats * stableBalance.btcFiatRate * (10 ** stableBalance.displayConfig!.decimals) / 100_000_000))
      : BigInt(amountSats);
  const effectiveTokenId = tokenIdentifier ?? (useUsdb ? stableBalance.tokenIdentifier! : undefined);

  // Derived asset/chain groupings (shared with the receive workflow)
  const { uniqueAssets, chainGroupKey, getChainsForAsset } = useCrossChainRouteGroups(routes);
  const chainsForAsset = useMemo(
    () => (selectedAsset ? getChainsForAsset(selectedAsset) : []),
    [selectedAsset, getChainsForAsset],
  );

  const routesForSelection = useMemo(
    () => {
      if (!selectedAsset || !selectedChain) return [];
      return routes.filter(r => assetMatchesGroup(r.asset, selectedAsset) && chainGroupKey(r) === selectedChain);
    },
    [routes, selectedAsset, selectedChain, chainGroupKey]
  );

  // Prepare a single route
  const prepareRoute = useCallback(async (route: CrossChainRoutePair): Promise<PrepareSendPaymentResponse> => {
    return wallet.prepareSendPayment({
      paymentRequest: { type: 'crossChain', address: addressDetails.address, route },
      amount: effectiveAmount,
      feePolicy: feesIncluded ? 'feesIncluded' : undefined,
      tokenIdentifier: effectiveTokenId,
    });
  }, [wallet, addressDetails.address, effectiveAmount, effectiveTokenId, feesIncluded]);

  // Prepare all providers in parallel for provider step
  const prepareAllProviders = useCallback((providerRoutes: CrossChainRoutePair[]) => {
    const initial = new Map<string, ProviderQuote>();
    providerRoutes.forEach(r => {
      initial.set(r.provider, { route: r, response: null, error: null, loading: true });
    });
    setProviderQuotes(new Map(initial));

    providerRoutes.forEach(async (r) => {
      try {
        const response = await prepareRoute(r);
        setProviderQuotes(prev => {
          const next = new Map(prev);
          next.set(r.provider, { route: r, response, error: null, loading: false });
          return next;
        });
      } catch (err) {
        logger.error(LogCategory.PAYMENT, 'Failed to prepare cross-chain payment', { error: formatError(err), provider: r.provider });
        setProviderQuotes(prev => {
          const next = new Map(prev);
          next.set(r.provider, { route: r, response: null, error: crossChainFriendlyError(err, t('common:send.crossChain.quoteFailedShort')), loading: false });
          return next;
        });
      }
    });
  }, [prepareRoute, t]);

  // Advance from asset selection (asset is the display group name, e.g. "USDT" not "USDT0")
  const selectAsset = useCallback((asset: string, allRoutes: CrossChainRoutePair[]) => {
    setSelectedAsset(asset);
    const lookup = buildGroupLookup(allRoutes);
    const matching = allRoutes.filter(r => assetMatchesGroup(r.asset, asset));
    const chainKeys = [...new Set(matching.map(r => chainGroupKeyWith(r, lookup)))];
    if (chainKeys.length === 1) {
      selectChain(asset, chainKeys[0], allRoutes);
    } else {
      setStep('chain');
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Advance from chain selection (chainKey is contract address or chain name, lowercased)
  const selectChain = useCallback((asset: string, chainKey: string, allRoutes: CrossChainRoutePair[]) => {
    setSelectedChain(chainKey);
    const lookup = buildGroupLookup(allRoutes);
    const matching = allRoutes.filter(r => assetMatchesGroup(r.asset, asset) && chainGroupKeyWith(r, lookup) === chainKey);
    if (matching.length === 1) {
      // Single provider — show loading, prepare, and go to confirm
      setStep('loading');
      setError(null);
      prepareRoute(matching[0])
        .then(response => {
          setPrepareResponse(response);
          setStep('confirm');
        })
        .catch(err => {
          logger.error(LogCategory.PAYMENT, 'Failed to prepare cross-chain payment', { error: formatError(err) });
          setError(crossChainFriendlyError(err, t('common:send.crossChain.quoteFailedShort')));
          // Show provider step so user can see the error and go back
          const quotes = new Map<string, ProviderQuote>();
          quotes.set(matching[0].provider, { route: matching[0], response: null, error: crossChainFriendlyError(err, t('common:send.crossChain.quoteFailedShort')), loading: false });
          setProviderQuotes(quotes);
          setStep('provider');
        });
    } else {
      prepareAllProviders(matching);
      setStep('provider');
    }
  }, [prepareRoute, prepareAllProviders, t]);

  // Fetch routes on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const fetched: CrossChainRoutePair[] = await wallet.getCrossChainRoutes({
          type: 'send',
          addressDetails,
        });
        if (cancelled) return;

        if (!fetched || fetched.length === 0) {
          setError(t('common:send.crossChain.noRoutesAny'));
          setStep('asset');
          return;
        }

        setRoutes(fetched);

        // Enter wizard — auto-skip steps with single option
        const assets = [...new Set(fetched
          .map(r => assetDisplayName(r.asset))
        )].sort();
        if (assets.length === 0) {
          setError(t('common:send.crossChain.noRoutes'));
          setStep('asset');
        } else if (assets.length === 1) {
          selectAsset(assets[0], fetched);
        } else {
          setStep('asset');
        }
      } catch (err) {
        if (cancelled) return;
        logger.error(LogCategory.PAYMENT, 'Failed to fetch cross-chain routes', {
          error: formatError(err),
          docsUrl: (err as SdkError).docsUrl,
        });
        setError(isCrossChainDisabled(err)
          ? t('common:receive.crossChain.usdDisabled')
          : t('common:send.crossChain.routesFetchFailed', { error: err instanceof Error ? err.message : t('common:labels.unknownError') }));
        setStep('asset');
      }
    })();
    return () => { cancelled = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Back navigation — respect skipped steps
  const goBackFromChain = () => {
    setSelectedAsset(null);
    setSelectedChain(null);
    setPendingChain(null);
    if (uniqueAssets.length > 1) {
      setStep('asset');
    } else {
      onBack();
    }
  };

  const goBackFromProvider = () => {
    setSelectedChain(null);
    setPrepareResponse(null);
    setProviderQuotes(new Map());
    setPendingProvider(null);
    setError(null);
    if (chainsForAsset.length > 1) {
      setStep('chain');
    } else {
      goBackFromChain();
    }
  };

  const goBackFromConfirm = () => {
    setPrepareResponse(null);
    setPendingProvider(null);
    setError(null);
    if (routesForSelection.length > 1) {
      prepareAllProviders(routesForSelection);
      setStep('provider');
    } else {
      goBackFromProvider();
    }
  };

  // The asset and chain steps lend their own.
  useSheetBack(step === 'provider' ? goBackFromProvider : step === 'confirm' ? goBackFromConfirm : undefined);
  // The provider list caps and scrolls itself, same as the asset / chain steps.
  useSheetOwnsScroll(step === 'provider');

  const handleSend = () => {
    if (!prepareResponse) return;
    const response = prepareResponse;
    onRun(async () => {
      await wallet.sendPayment({ prepareResponse: response });
    });
  };

  // Extract quote details from prepare response
  const method = prepareResponse?.paymentMethod;
  const quote = method?.type === 'crossChainAddress' ? method : null;
  const confirmedRoute = quote?.route ?? null;

  // The quote's amountIn is in the token whenever the send spends one: the
  // request's (a conversion to sats clears it from the response), or the stable
  // token the SDK pays in when a sats request falls short. It spends only a
  // token the wallet holds, so its metadata is at hand.
  const sourceTokenId = effectiveTokenId ?? prepareResponse?.tokenIdentifier ?? null;
  const sourceTokenConfig = useMemo(() => {
    if (!sourceTokenId) return null;
    if (sourceTokenId === stableBalance.tokenIdentifier && stableBalance.displayConfig) {
      return stableBalance.displayConfig;
    }
    const metadata = walletInfo?.tokenBalances.get(sourceTokenId)?.tokenMetadata;
    return metadata ? buildTokenDisplayConfig(metadata, fiatCurrencies) : null;
  }, [sourceTokenId, stableBalance.tokenIdentifier, stableBalance.displayConfig, walletInfo, fiatCurrencies]);

  // Provider-step derived state. Failed providers are hidden from the list; if
  // *every* provider fails we surface a single reason + retry instead of a list
  // of dead cards.
  const providerList = [...providerQuotes.values()];
  const isProviderReady = (pq: ProviderQuote) =>
    !pq.loading && !!pq.response && pq.response.paymentMethod.type === 'crossChainAddress';
  const visibleProviders = providerList.filter(pq => pq.loading || isProviderReady(pq));
  const anyProviderLoading = providerList.some(pq => pq.loading);
  const anyProviderReady = providerList.some(isProviderReady);
  const allProvidersFailed =
    providerList.length > 0 && !anyProviderLoading && !providerList.some(isProviderReady);
  const providerFailureReason = (() => {
    const errs = providerList.map(pq => pq.error ?? '').filter(Boolean);
    if (errs.some(e => e.toLowerCase().includes('too small')))
      return t('send.crossChain.amountTooSmallHint');
    if (errs.some(e => e.toLowerCase().includes('too large')))
      return t('send.crossChain.amountTooLargeHint');
    return t('common:send.crossChain.quoteFailedHint');
  })();

  return (
    <>
      {/* Loading */}
      {step === 'loading' && (
        <div className="flex flex-col items-center justify-center py-12 space-y-3">
          <SpinnerIcon size="lg" className="text-spark-primary animate-spin" />
          <p className="text-sm text-spark-text-secondary">{t('common:send.crossChain.fetchingRoutes')}</p>
        </div>
      )}

      {/* Step 2: Asset selection */}
      {step === 'asset' && (
        <CrossChainAssetStep
          assets={uniqueAssets}
          pending={pendingAsset}
          onPendingChange={setPendingAsset}
          onBack={onBack}
          onContinue={() => { if (pendingAsset) selectAsset(pendingAsset, routes); }}
          error={error}
        />
      )}

      {/* Step 3: Chain selection */}
      {step === 'chain' && (
        <CrossChainChainStep
          chains={chainsForAsset}
          chainGroupKey={chainGroupKey}
          selectedAsset={selectedAsset}
          pending={pendingChain}
          onPendingChange={setPendingChain}
          onBack={goBackFromChain}
          onContinue={() => { if (pendingChain) selectChain(selectedAsset!, pendingChain, routes); }}
          error={error}
        />
      )}

      {/* Step 4: Provider selection */}
      {step === 'provider' && (
        <div className="flex flex-col" style={{ maxHeight: '60dvh' }}>
          {allProvidersFailed ? (
            <div className="mb-4 p-4 bg-spark-warn-surface border border-spark-warn-border rounded-xl">
              <p className="text-sm font-medium text-spark-warn-title mb-1">{t('common:send.crossChain.quoteFailed')}</p>
              <p className="text-sm text-spark-warn-text">{providerFailureReason}</p>
            </div>
          ) : (
            <div className="mb-4 min-h-0 flex flex-col">
              <label className="block text-sm font-medium text-spark-text-primary mb-2 shrink-0">
                {t('common:send.crossChain.selectProvider', { asset: selectedAsset, chain: formatChainName(routesForSelection[0]?.chain ?? '') })}
              </label>
              <div className="space-y-2 overflow-y-auto overscroll-y-none touch-pan-y min-h-0 pe-1">
                {visibleProviders.map((pq) => {
                  const key = pq.route.provider;
                  const pMethod = pq.response?.paymentMethod;
                  const pQuote = pMethod?.type === 'crossChainAddress' ? pMethod : null;
                  const ready = isProviderReady(pq);
                  return (
                    <button
                      key={key}
                      disabled={!ready}
                      onClick={() => { if (ready) setPendingProvider(key); }}
                      className={`${crossChainCardClass(pendingProvider === key)} ${!ready ? 'opacity-70' : ''}`}
                    >
                      <span className="font-display font-medium text-spark-text-primary">
                        {getProviderDisplayName(pq.route.provider)}
                      </span>
                      {pq.loading && (
                        <div className="flex items-center gap-2 mt-2">
                          <SpinnerIcon size="xs" className="animate-spin text-spark-text-secondary" />
                          <span className="text-xs text-spark-text-secondary">{t('common:send.crossChain.gettingQuote')}</span>
                        </div>
                      )}
                      {ready && pQuote && (
                        <div className="mt-2 space-y-1.5">
                          <div className="flex justify-between items-center">
                            <span className="text-sm text-spark-text-secondary">{t('common:send.crossChain.receiving')}</span>
                            <span className="font-mono text-sm text-spark-text-primary">
                              ~{formatReceiveAmount(BigInt(pQuote.estimatedOut), pq.route.decimals)} {pq.route.asset}
                            </span>
                          </div>
                          <div className="border-t border-spark-border/50" />
                          <div className="flex justify-between items-center">
                            <span className="text-sm text-spark-text-secondary">{t('common:send.crossChain.fee')}</span>
                            <span className="font-mono text-sm text-spark-text-primary">
                              {formatCrossChainAmount(BigInt(pQuote.feeAmount), pq.route.decimals)} {pq.route.asset}
                            </span>
                          </div>
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div className="flex flex-col gap-3 shrink-0 pt-2">
            {allProvidersFailed ? (
              <>
                <PrimaryButton onClick={() => prepareAllProviders(routesForSelection)} className="w-full">
                  {t('common:actions.tryAgain')}
                </PrimaryButton>
                <SecondaryButton onClick={onBack} className="w-full">
                  {t('common:send.changeAmount')}
                </SecondaryButton>
              </>
            ) : anyProviderReady ? (
              // Nothing to continue with while every card is still quoting, and
              // a greyed button beside those spinners reads as a failed tap.
              <PrimaryButton
                onClick={() => {
                  const pq = pendingProvider ? providerQuotes.get(pendingProvider) : null;
                  if (pq?.response) {
                    setPrepareResponse(pq.response);
                    setStep('confirm');
                  }
                }}
                className="w-full"
                disabled={!pendingProvider}
              >
                {t('common:actions.continue')}
              </PrimaryButton>
            ) : null}
          </div>
        </div>
      )}

      {/* Step 5: Confirm */}
      {step === 'confirm' && quote && confirmedRoute && (
        <>
          {/* Amount header */}
          <div className="text-center py-4">
            <p className="text-spark-text-muted text-sm mb-2">{t('send.youAreSending')}</p>
            <div className="flex items-baseline justify-center gap-2">
              <span className="text-4xl font-mono font-bold text-spark-text-primary">
                {sourceTokenConfig ? (
                  <span className="inline-flex items-center">
                    <span className="text-[0.8em] opacity-70 mr-px">{sourceTokenConfig.symbol}</span>
                    <FiatAmount text={formatTokenAmount(BigInt(quote.amountIn), sourceTokenConfig, { bare: true })} />
                  </span>
                ) : !sourceTokenId && (
                  <SatAmount sats={Number(quote.amountIn)} />
                )}
              </span>
            </div>
          </div>

          <FeeBreakdownCard
            useRawStrings
            items={[
              {
                label: t('common:send.crossChain.receiving'),
                value: `~${formatReceiveAmount(BigInt(quote.estimatedOut), confirmedRoute.decimals)} ${confirmedRoute.asset}`,
              },
              {
                label: t('common:send.crossChain.chain'),
                value: `${formatChainName(confirmedRoute.chain)}`,
              },
              {
                label: t('common:send.crossChain.provider'),
                value: getProviderDisplayName(confirmedRoute.provider),
              },
              {
                label: t('common:send.crossChain.address'),
                value: truncateAddress(quote.recipientAddress, 20),
              },
              {
                label: t('common:send.crossChain.fee'),
                value: `${formatCrossChainAmount(BigInt(quote.feeAmount), confirmedRoute.decimals)} ${confirmedRoute.asset}`,
              },
            ]}
            className="mb-6"
          />

          {error && (
            <div className="mb-4 p-3 bg-spark-warn-surface border border-spark-warn-border rounded-xl text-sm text-spark-warn-text">
              {error}
            </div>
          )}

          <PrimaryButton onClick={handleSend} className="w-full">
            {t('common:send.crossChain.send')}
          </PrimaryButton>
        </>
      )}

    </>
  );
};

export default CrossChainWorkflow;
