import React, { useCallback, useEffect, useState } from 'react';
import type {
  CrossChainReceiveInfo,
  CrossChainRoutePair,
  ReceivePaymentResponse,
  SdkError,
} from '@breeztech/breez-sdk-spark';
import {
  PrimaryButton,
  QRCodeContainer,
  CopyableText,
  FormError,
  AMOUNT_FIELD_CLASS,
} from '../../../components/ui';
import { SpinnerIcon, CopyIcon, CheckIcon } from '../../../components/Icons';
import { CrossChainAssetStep } from '../../../components/crossChain/CrossChainAssetStep';
import { CrossChainChainStep } from '../../../components/crossChain/CrossChainChainStep';
import { useWallet } from '../../../contexts/WalletContext';
import { useStableBalance } from '../../../contexts/StableBalanceContext';
import { useToast } from '../../../contexts/ToastContext';
import { SatAmount } from '../../../components/SatAmount';
import { FiatAmount } from '../../../components/FiatAmount';
import { useCrossChainRouteGroups } from '../../../hooks/useCrossChainRouteGroups';
import { useSheetBack, useSheetFullSnap, useSheetOwnsScroll } from '../../../components/ui/sheets/BottomSheetCardContext';
import {
  assetDisplayName,
  assetMatchesGroup,
  buildGroupLookup,
  chainGroupKey as chainGroupKeyWith,
  crossChainCardClass,
  crossChainFriendlyError,
  isCrossChainDisabled,
  landsInThisWallet,
} from '../../../utils/crossChainRoutes';
import { formatChainName, formatReceiveAmount, formatCrossChainAmount, parseCrossChainAmount } from '../../../utils/crossChainFormat';
import { copyToClipboard } from '../../../utils/clipboard';
import { normalizeDecimalInput } from '../../../utils/decimalInput';
import { formatTokenAmount } from '../../../utils/tokenFormatting';
import { getProviderDisplayName } from '../../../utils/paymentDescription';
import { logger, LogCategory } from '@/services/logger';
import { formatError } from '@/utils/formatError';
import { Trans, useTranslation } from 'react-i18next';

type WorkflowStep = 'amount' | 'loading' | 'asset' | 'chain' | 'provider' | 'generating' | 'result';

const QUICK_USD_AMOUNTS = [10, 50, 200];

interface CrossChainReceiveWorkflowProps {
  /** Whether the USD tab is the one on screen. Kept mounted while it is not,
   *  so a trip to BTC and back does not discard a typed amount or a quote. */
  active: boolean;
  /** True while the flow is still on its amount form, which is where the tabs
   *  still belong. */
  onRestingChange?: (resting: boolean) => void;
}

const CrossChainReceiveWorkflow: React.FC<CrossChainReceiveWorkflowProps> = ({ active, onRestingChange }) => {
  const { t } = useTranslation('common');
  const wallet = useWallet();
  const stableBalance = useStableBalance();
  const { showToast } = useToast();
  const isSheetFull = useSheetFullSnap();

  const [step, setStep] = useState<WorkflowStep>('amount');
  const [usdInput, setUsdInput] = useState('');
  const [routes, setRoutes] = useState<CrossChainRoutePair[]>([]);
  const [selectedAsset, setSelectedAsset] = useState<string | null>(null);
  const [selectedChain, setSelectedChain] = useState<string | null>(null);
  const [selectedRoute, setSelectedRoute] = useState<CrossChainRoutePair | null>(null);
  const [receiveResult, setReceiveResult] = useState<ReceivePaymentResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Pending selections (user highlights, then clicks Continue)
  const [pendingAsset, setPendingAsset] = useState<string | null>(null);
  const [pendingChain, setPendingChain] = useState<string | null>(null);
  const [pendingProvider, setPendingProvider] = useState<string | null>(null);
  const [amountCopied, setAmountCopied] = useState(false);

  // The provider and result steps cap and scroll themselves, same as the
  // asset / chain steps do from inside their own components.
  useSheetOwnsScroll(active && (step === 'provider' || step === 'result'));

  useEffect(() => { onRestingChange?.(step === 'amount'); }, [step, onRestingChange]);

  const { uniqueAssets, chainGroupKey, getChainsForAsset } = useCrossChainRouteGroups(routes);
  const chainsForAsset = selectedAsset ? getChainsForAsset(selectedAsset) : [];
  const routesForSelection = selectedAsset && selectedChain
    ? routes.filter(r => assetMatchesGroup(r.asset, selectedAsset) && chainGroupKey(r) === selectedChain)
    : [];

  // The sender deposits in the source asset's base units. Source assets here
  // are USD stablecoins, so the typed dollar value maps directly.
  const usdValue = parseFloat(usdInput);
  const canContinue = Number.isFinite(usdValue) && usdValue > 0;

  // Comma-locale keypads offer only "," as the separator, so normalize before
  // the two-decimal guard or the key the keypad shows is the one we drop.
  const handleAmountChange = (value: string) => {
    const normalized = normalizeDecimalInput(value);
    if (/^\d*\.?\d{0,2}$/.test(normalized)) setUsdInput(normalized);
  };

  // Single-step receive: create the order and surface the deposit address.
  // `usdInput` is the deposit the sender sends (exact-in), not the amount the
  // merchant receives. The SDK's crossChain receive has no exact-out / fees-
  // included mode yet (route.exactOutEligible is a flag with no parameter to
  // drive it), so the received amount comes back lower. Flip to merchant-enters-
  // received-amount once the SDK supports it.
  const generateOrder = useCallback(async (route: CrossChainRoutePair) => {
    setSelectedRoute(route);
    setStep('generating');
    setError(null);
    // `amount` is denominated in the route's source asset (`route.decimals`),
    // matching prepare_payment_link. Source assets are USD stablecoins, so the
    // typed dollar value carries over at parity across differing precisions.
    const amount = parseCrossChainAmount(usdInput, route.decimals);
    try {
      const res = await wallet.receivePayment({
        paymentMethod: { type: 'crossChain', route, amount },
      });
      setReceiveResult(res);
      setStep('result');
    } catch (err) {
      logger.error(LogCategory.PAYMENT, 'Failed to create cross-chain receive order', { error: formatError(err) });
      setError(crossChainFriendlyError(err, t('receive.crossChain.createFailed')));
      setStep('amount');
    }
  }, [wallet, usdInput, t]);

  // Advance from chain selection. Only >1 provider opens a provider step;
  // otherwise create the order directly (today routes are Orchestra-only).
  const selectChain = useCallback((asset: string, chainKey: string, allRoutes: CrossChainRoutePair[]) => {
    setSelectedChain(chainKey);
    const lookup = buildGroupLookup(allRoutes);
    const matching = allRoutes.filter(r => assetMatchesGroup(r.asset, asset) && chainGroupKeyWith(r, lookup) === chainKey);
    if (matching.length === 1) {
      generateOrder(matching[0]);
    } else {
      setStep('provider');
    }
  }, [generateOrder]);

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
  }, [selectChain]);

  const stableTokenIdentifier = stableBalance.isActive ? stableBalance.tokenIdentifier : null;

  const fetchRoutes = useCallback(async () => {
    setStep('loading');
    setError(null);
    try {
      const listed = await wallet.getCrossChainRoutes({ type: 'receive' });
      // In sats mode a route that only lands a token fails on every receive,
      // and its funds would be ones Glow can't show or spend anyway.
      const fetched = listed?.filter(route => landsInThisWallet(route, stableTokenIdentifier));
      if (!fetched || fetched.length === 0) {
        setError(t('receive.crossChain.noRoutes'));
        setStep('amount');
        return;
      }
      setRoutes(fetched);
      const assets = [...new Set(fetched.map(r => assetDisplayName(r.asset)))].sort();
      if (assets.length === 1) {
        selectAsset(assets[0], fetched);
      } else {
        setStep('asset');
      }
    } catch (err) {
      logger.error(LogCategory.PAYMENT, 'Failed to fetch cross-chain receive routes', {
        error: formatError(err),
        docsUrl: (err as SdkError).docsUrl,
      });
      setError(isCrossChainDisabled(err)
        ? t('receive.crossChain.usdDisabled')
        : t('send.crossChain.routesFetchFailed', { error: err instanceof Error ? err.message : t('labels.unknownError') }));
      setStep('amount');
    }
  }, [wallet, selectAsset, stableTokenIdentifier, t]);

  // Back navigation — respect skipped steps
  const goBackToAmount = () => {
    setSelectedAsset(null);
    setSelectedChain(null);
    setSelectedRoute(null);
    setPendingAsset(null);
    setPendingChain(null);
    setPendingProvider(null);
    setError(null);
    setStep('amount');
  };

  const goBackFromChain = () => {
    setSelectedChain(null);
    setPendingChain(null);
    setError(null);
    if (uniqueAssets.length > 1) {
      setSelectedAsset(null);
      setPendingAsset(null);
      setStep('asset');
    } else {
      goBackToAmount();
    }
  };

  const goBackFromProvider = () => {
    setPendingProvider(null);
    setError(null);
    if (chainsForAsset.length > 1) {
      setSelectedChain(null);
      setPendingChain(null);
      setStep('chain');
    } else {
      goBackFromChain();
    }
  };

  // Back from the deposit address to the choice that produced it. The order
  // already made just expires unpaid.
  const goBackFromResult = () => {
    setReceiveResult(null);
    setSelectedRoute(null);
    setAmountCopied(false);
    if (routesForSelection.length > 1) {
      setStep('provider');
    } else {
      goBackFromProvider();
    }
  };

  // The asset and chain steps lend their own.
  useSheetBack(step === 'provider' ? goBackFromProvider : step === 'result' ? goBackFromResult : undefined);

  // Received amount lands as a stable token (USDB) or as BTC sats, depending on
  // the SDK's auto-pick. `route.decimals` is the *source* asset, so it can't be
  // reused here — branch on `tokenIdentifier` and format the destination asset.
  const formatReceived = (info: CrossChainReceiveInfo): React.ReactNode => {
    const amount = BigInt(info.expectedReceivedAmount);
    if (info.tokenIdentifier) {
      if (stableBalance.tokenIdentifier === info.tokenIdentifier && stableBalance.displayConfig) {
        return <FiatAmount text={`~${formatTokenAmount(amount, stableBalance.displayConfig)}`} />;
      }
      return `~$${formatReceiveAmount(amount, 6)}`;
    }
    // The hanging "~" takes no width, so the margin keeps it off the preceding word.
    return <SatAmount sats={Number(amount)} approximate className="ms-[1ch]" />;
  };

  const resultInfo = receiveResult?.crossChainInfo;
  const resultAssetName = selectedRoute ? assetDisplayName(selectedRoute.asset) : '';
  const resultChainName = selectedRoute ? formatChainName(selectedRoute.chain) : '';
  // The amount the sender transfers. `resultDepositUsd` is the rounded $X.XX
  // display; `resultDepositAmount` (bare, full precision) is what the copy button
  // and the QR/EIP-681 carry for the sender to pay — e.g. shows "$1.06" but the
  // real deposit (and copy) is "1.0558" when the SDK doesn't floor to the cent.
  const resultDepositAmount = selectedRoute && resultInfo
    ? formatCrossChainAmount(BigInt(resultInfo.depositAmount), selectedRoute.decimals)
    : usdInput;
  const resultDepositUsd = selectedRoute && resultInfo
    ? `$${formatReceiveAmount(BigInt(resultInfo.depositAmount), selectedRoute.decimals)}`
    : `$${usdInput}`;
  // Plain deposit address for copy/paste (MetaMask etc.). The QR keeps the
  // EIP-681 URI so scanners auto-fill the amount; falls back to the URI if the
  // SDK omitted the structured info.
  const resultDepositAddress = resultInfo?.depositAddress ?? receiveResult?.paymentRequest ?? '';
  const resultShareMessage = t('receive.crossChain.shareMessage', { amount: resultDepositAmount, asset: resultAssetName, chain: resultChainName, address: resultDepositAddress });
  const copyDepositAmount = () => {
    void copyToClipboard(resultDepositAmount);
    setAmountCopied(true);
    setTimeout(() => setAmountCopied(false), 2000);
    showToast('success', t('receive.amountCopied'));
  };

  // Steps are content-sized: the sheet re-measures and re-snaps per step, so a
  // short step is not padded out to the tallest one. `pt-6` is the step padding
  // the other receive tabs use. The selection lists cap themselves against the
  // viewport (see CrossChainAssetStep) rather than against this container.
  if (!active) return null;

  return (
    <div className="pt-6">
      {/* Step 1: Amount */}
      {step === 'amount' && (
        <div>
          <div>
            <label className="block text-sm font-medium text-spark-text-primary mb-2">{t('send.amount')}</label>
            <input
              type="text"
              inputMode="decimal"
              enterKeyHint="done"
              value={usdInput}
              onChange={(e) => handleAmountChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (canContinue) fetchRoutes();
                }
              }}
              placeholder={t('receive.crossChain.enterUsd')}
              className={AMOUNT_FIELD_CLASS}
              data-testid="cross-chain-receive-amount-input"
            />

            {/* Quick amount buttons */}
            <div className="flex gap-2 mt-3">
              {QUICK_USD_AMOUNTS.map((quickAmount) => {
                const isSelected = parseFloat(usdInput) === quickAmount;
                return (
                  <button
                    key={quickAmount}
                    onClick={() => setUsdInput(String(quickAmount))}
                    className={`flex-1 py-2 rounded-lg text-sm font-mono font-medium transition-all ${
                      isSelected
                        ? 'bg-spark-primary text-white'
                        : 'bg-transparent border border-spark-border text-spark-text-secondary hover:text-spark-text-primary hover:border-spark-border-light'
                    }`}
                  >
                    ${quickAmount}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-4 pt-6">
            <FormError error={error} />
            <PrimaryButton onClick={() => fetchRoutes()} className="w-full" disabled={!canContinue} data-testid="cross-chain-receive-continue">
              {t('actions.continue')}
            </PrimaryButton>
          </div>
        </div>
      )}

      {/* Loading routes / creating order */}
      {(step === 'loading' || step === 'generating') && (
        <div className="flex flex-col items-center justify-center py-12 space-y-3">
          <SpinnerIcon size="lg" className="text-spark-primary animate-spin" />
          <p className="text-sm text-spark-text-secondary">
            {step === 'loading' ? t('send.crossChain.fetchingRoutes') : t('receive.crossChain.creating')}
          </p>
        </div>
      )}

      {/* Step 2: Asset selection */}
      {step === 'asset' && (
        <CrossChainAssetStep
          assets={uniqueAssets}
          pending={pendingAsset}
          onPendingChange={setPendingAsset}
          onBack={goBackToAmount}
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
          onContinue={() => { if (pendingChain && selectedAsset) selectChain(selectedAsset, pendingChain, routes); }}
          error={error}
        />
      )}

      {/* Step 4: Provider selection (only when >1 provider) */}
      {step === 'provider' && (
        <div className="flex flex-col" style={{ maxHeight: isSheetFull ? '85dvh' : '60dvh' }}>
          <div className="mb-4 min-h-0 flex flex-col">
            <label className="block text-sm font-medium text-spark-text-primary mb-2 shrink-0">
              {t('send.crossChain.selectProvider', { asset: selectedAsset, chain: formatChainName(routesForSelection[0]?.chain ?? '') })}
            </label>
            <div className="space-y-2 overflow-y-auto overscroll-y-none touch-pan-y min-h-0 pe-1">
              {routesForSelection.map(r => (
                <button
                  key={r.provider}
                  onClick={() => setPendingProvider(r.provider)}
                  className={crossChainCardClass(pendingProvider === r.provider)}
                >
                  <span className="font-display font-medium text-spark-text-primary">
                    {getProviderDisplayName(r.provider)}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="shrink-0 pt-2">
            <PrimaryButton
              onClick={() => {
                const r = routesForSelection.find(x => x.provider === pendingProvider);
                if (r) generateOrder(r);
              }}
              className="w-full"
              disabled={!pendingProvider}
            >
              {t('actions.continue')}
            </PrimaryButton>
          </div>
        </div>
      )}

      {/* Step 5: Result. Capped like the selection lists: content past 90% of
          the viewport stops the sheet fitting it, which left a short screen's
          deposit address below the fold. */}
      {step === 'result' && receiveResult && selectedRoute && (
        <div
          className="pb-2 flex flex-col items-center gap-4 overflow-y-auto overscroll-y-none touch-pan-y min-h-0"
          style={{ maxHeight: isSheetFull ? '85dvh' : '60dvh' }}
        >
          {/* Amount the sender transfers — the copyable hero (copies the bare
              number). The $ already signals dollars; the coin sits in the subtitle. */}
          <div className="text-center">
            <button
              onClick={copyDepositAmount}
              className="inline-flex items-center gap-2 group"
              title={t('receive.copyAmount')}
              data-testid="cross-chain-deposit-amount"
            >
              <span className="text-3xl font-mono font-bold text-spark-text-primary">
                {resultDepositUsd}
              </span>
              {amountCopied
                ? <CheckIcon size="sm" className="text-spark-success" />
                : <CopyIcon size="sm" className="text-spark-text-muted group-hover:text-spark-text-secondary transition-colors" />}
            </button>
            <p className="text-sm text-spark-text-secondary mt-1">
              {t('receive.crossChain.routeSummary', { asset: resultAssetName, chain: resultChainName, provider: getProviderDisplayName(selectedRoute.provider) })}
            </p>
          </div>

          <QRCodeContainer value={receiveResult.paymentRequest} />

          <CopyableText
            text={resultDepositAddress}
            textToShare={resultShareMessage}
            truncate
            showShare
            label={t('receive.depositAddress')}
            shareLabel="Deposit"
            onCopied={() => showToast('success', t('receive.addressCopied'))}
            onShareError={() => showToast('error', t('labels.shareFailed'))}
            data-testid="cross-chain-deposit-address"
          />

          {/* What lands in the wallet */}
          {resultInfo && (
            <p className="text-sm text-spark-text-muted">
              <Trans
                i18nKey="receive.crossChain.youllReceive"
                ns="common"
                components={{ amount: <span className="text-spark-text-primary font-mono">{formatReceived(resultInfo)}</span> }}
              />
            </p>
          )}
        </div>
      )}
    </div>
  );
};

export default CrossChainReceiveWorkflow;
