import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from 'i18next';
import { Payment } from '@breeztech/breez-sdk-spark';
import { depositNeedsAction, type ExtendedPayment } from '../utils/depositHelpers';
import { formatWithSpaces } from '../utils/formatNumber';
import { SatAmount } from './SatAmount';
import { FiatAmount } from './FiatAmount';
import { ArrowDownIcon, ArrowUpIcon, LightningBoltIcon } from './Icons';
import { useStableBalance } from '../contexts/StableBalanceContext';
import { useFiatData } from '../contexts/FiatDataContext';
import { useContactsContext } from '../contexts/ContactsContext';
import { formatTokenAmount, buildTokenDisplayConfig, tokenAmountDisplaysAsZero, withAssetDecimals } from '../utils/tokenFormatting';
import { getPaymentDescription, isRefundedConversion } from '../utils/paymentDescription';
import { getCrossChainOutcome } from '../utils/crossChainFormat';
import { splitUnconfirmedSends } from '../utils/unconfirmedSendHelpers';
import { useUnconfirmedSends } from '../hooks/useUnconfirmedSends';
import type { UnilateralExitEntry } from '../features/unilateral-exit/listEntries';

// Hoisted static JSX elements (rendering-hoist-jsx optimization)
const ReceiveIcon = <ArrowDownIcon size="sm" />;

const SendIcon = <ArrowUpIcon size="sm" />;

const LightningIcon = <LightningBoltIcon size="xs" />;

// Hoisted helper functions (rendering-hoist-jsx optimization)
// `narrow` + `numeric: 'always'` reproduces the previous English exactly
// ("5m ago", "1y ago") while giving every other language the case agreement
// and unit abbreviations it needs, which six hand-translated strings would not.
const formatTimeAgo = (timestamp: number): string => {
  const diffSeconds = Math.floor(Date.now() / 1000) - timestamp;
  if (diffSeconds < 60) return i18n.t('labels.justNow');
  const rtf = new Intl.RelativeTimeFormat(i18n.language, { numeric: 'always', style: 'narrow' });
  if (diffSeconds < 3600) return rtf.format(-Math.floor(diffSeconds / 60), 'minute');
  if (diffSeconds < 86400) return rtf.format(-Math.floor(diffSeconds / 3600), 'hour');
  if (diffSeconds < 2592000) return rtf.format(-Math.floor(diffSeconds / 86400), 'day');
  if (diffSeconds < 31536000) return rtf.format(-Math.floor(diffSeconds / 2592000), 'month');
  return rtf.format(-Math.floor(diffSeconds / 31536000), 'year');
};

const getMethodIcon = (payment: Payment): React.ReactNode => {
  return payment.method === 'lightning' ? LightningIcon : null;
};

const exitEntryTestId: Record<UnilateralExitEntry['kind'], string> = {
  recoverable: 'recoverable-funds-entry',
  active: 'unilateral-exit-entry',
  recovery: 'recovery-entry',
  archived: 'unilateral-exit-complete',
};

const isInFlight = ({ kind }: UnilateralExitEntry) => kind === 'active' || kind === 'recovery';

const SkeletonTransactionRow: React.FC<{ index: number }> = ({ index }) => (
  <li
    className="flex items-center gap-3 px-3 py-3 rounded-xl animate-skeleton-item"
    style={{ animationDelay: `${index * 100}ms` }}
  >
    <div className="w-10 h-10 rounded-xl bg-spark-surface animate-pulse shrink-0" />
    <div className="flex-1 min-w-0 space-y-2">
      <div className="h-4 w-32 rounded-sm bg-spark-surface animate-pulse" />
      <div className="h-3 w-20 rounded-sm bg-spark-surface animate-pulse" />
    </div>
    <div className="h-4 w-16 rounded-sm bg-spark-surface animate-pulse shrink-0" />
  </li>
);

interface TransactionListProps {
  transactions: Payment[];
  onPaymentSelected: (payment: Payment) => void;
  isSyncing?: boolean;
  /** Rows for the exit group. An exit is not a payment the sdk reports. */
  exitEntries?: UnilateralExitEntry[];
  onExitSelected?: (entry: UnilateralExitEntry) => void;
  exitGroupTitle?: string;
}

const TransactionList: React.FC<TransactionListProps> = ({
  transactions,
  onPaymentSelected,
  isSyncing,
  exitEntries = [],
  onExitSelected,
  exitGroupTitle,
}) => {
  const { t } = useTranslation('common');
  const stableBalance = useStableBalance();
  const { fiatCurrencies } = useFiatData();
  const { findContactByAddress } = useContactsContext();
  const unconfirmedSends = useUnconfirmedSends();
  // Split transactions into unconfirmed sends, pending deposits and regular payments
  const sections = useMemo(() => {
    const { unconfirmed, rest } = splitUnconfirmedSends(transactions, unconfirmedSends);
    const confirming: Payment[] = [];
    const pendingApproval: Payment[] = [];
    const regular: Payment[] = [];

    for (const tx of rest) {
      if (tx.method === 'deposit' && tx.status === 'pending') {
        // Approval means a decision to make. A deposit that is merely waiting,
        // for confirmations or for its own claim to go through, is not one.
        if (depositNeedsAction(tx)) {
          pendingApproval.push(tx);
        } else {
          confirming.push(tx);
        }
      } else {
        regular.push(tx);
      }
    }

    return [
      { title: t('transactions.unconfirmed'), items: unconfirmed },
      { title: t('transactions.pendingConfirmation'), items: confirming },
      { title: t('transactions.pendingApproval'), items: pendingApproval },
      { title: t('transactions.title'), items: regular },
    ];
  }, [transactions, unconfirmedSends, t]);

  if (!transactions.length && !unconfirmedSends.length && exitEntries.length === 0) {
    if (isSyncing) {
      return (
        <div className="px-4 py-3 flex-1 overflow-hidden" style={{ maskImage: 'linear-gradient(to bottom, black 50%, transparent 100%)', WebkitMaskImage: 'linear-gradient(to bottom, black 50%, transparent 100%)' }}>
          <div className="flex items-center gap-2 mb-3">
            <h2 className="text-sm font-semibold text-spark-text-muted tracking-wide uppercase">{t('transactions.title')}</h2>
            <div className="flex-1 h-px bg-linear-to-r rtl:bg-linear-to-l from-spark-border to-transparent" />
          </div>
          <ul className="space-y-2">
            {Array.from({ length: 20 }, (_, i) => (
              <SkeletonTransactionRow key={i} index={i} />
            ))}
          </ul>
        </div>
      );
    }
    return (
      <div className="flex flex-col items-center justify-center py-20 px-6" data-testid="empty-state">
        <h3 className="text-lg font-semibold text-spark-text-primary mb-2">{t('transactions.emptyTitle')}</h3>
        <p className="text-spark-text-muted text-sm text-center max-w-xs">
          {t('transactions.emptyBody')}
        </p>
      </div>
    );
  }

  // The exit's own rows. Kept beside the payment renderer rather than folded
  // into it: an exit carries a plan, not a Payment, and shares only the shape.
  const renderExitEntry = (entry: UnilateralExitEntry, index: number) => (
    <li
      key={entry.id}
      className={`transaction-item flex items-center gap-3 px-3 py-3 rounded-xl animate-list-item ${entry.inert ? '' : 'cursor-pointer'}`}
      style={{ animationDelay: `${Math.min(index * 30, 240)}ms` }}
      onClick={entry.inert ? undefined : () => onExitSelected?.(entry)}
      data-testid={exitEntryTestId[entry.kind]}
    >
      <div
        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-spark-electric/15 text-spark-electric ${
          isInFlight(entry) ? 'animate-pulse' : ''
        }`}
      >
        {SendIcon}
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <p className="text-[15px] font-medium text-spark-text-primary truncate">{entry.title}</p>
          {isInFlight(entry) && (
            <span className="shrink-0 w-1.5 h-1.5 rounded-full bg-spark-warning animate-pulse" />
          )}
        </div>
        {/* With nothing under the title, the line is left out so the title centers on the amount. */}
        {(entry.timestamp !== undefined || entry.subtitle) && (
          <div className="flex items-center gap-1 text-xs text-spark-text-muted mt-0.5 min-h-4">
            {entry.timestamp !== undefined && <span>{formatTimeAgo(entry.timestamp)}</span>}
            {entry.subtitle && (
              <span className={`truncate ${entry.isAction ? 'text-spark-electric' : ''}`}>{entry.subtitle}</span>
            )}
          </div>
        )}
      </div>

      <span className="font-mono font-semibold text-[15px] shrink-0 inline-flex items-center text-spark-electric">
        <SatAmount sats={entry.amountSat} />
      </span>
    </li>
  );

  const renderTransactionItem = (tx: Payment, index: number) => {
    // A refunded conversion lists as its refund, a receive. It shows as the
    // send it began as, like a refunded cross-chain send, with the chip
    // saying the money came back.
    const isRefunded = isRefundedConversion(tx);
    const isReceive = tx.paymentType === 'receive' && !isRefunded;
    const isFailed = tx.status === 'failed';
    const isRemembered = (tx as ExtendedPayment).isUnconfirmedSend === true;
    // A refunded cross-chain receive is a failed payment, and its chip says
    // where the deposit went.
    const crossChainOutcome = getCrossChainOutcome(tx);
    const isPending = !isFailed && (tx.status === 'pending' || tx.conversionDetails?.status === 'pending');
    const needsAction = depositNeedsAction(tx);
    // An unclaimed deposit has no time of its own, so the row says where it
    // stands instead of dating itself by the fetch. A matured deposit sits
    // with the ones still gaining confirmations, so it says which it is.
    const deposit = (tx as ExtendedPayment).depositInfo;
    // Confirmed, and the claim that follows is under way. The row leaves for
    // Payments once that lands, so the chip names the work, not the milestone.
    const isProcessing = !needsAction && deposit?.isMature === true;
    const isConfirming = deposit?.isMature === false;
    const outcomeLabel = crossChainOutcome === 'refunded' || isRefunded
      ? t('paymentDetails.refunded')
      : isFailed || crossChainOutcome ? t('transactions.failed') : null;
    const subtitle = needsAction
      ? t('transactions.tapToClaim')
      : deposit
        ? null
        : formatTimeAgo(tx.timestamp);
    const amountClass = isFailed
      ? 'text-spark-text-muted line-through'
      : isReceive
        ? 'text-spark-success'
        : 'text-spark-electric';

    return (
      <li
        key={tx.id || `${tx.timestamp}-${tx.amount}-${index}`}
        className={`transaction-item flex items-center gap-3 px-3 py-3 rounded-xl animate-list-item ${isRemembered ? '' : 'cursor-pointer'}`}
        style={{ animationDelay: `${Math.min(index * 30, 240)}ms` }}
        // A send the SDK does not list yet has no details to open.
        onClick={isRemembered ? undefined : () => onPaymentSelected(tx)}
        data-testid="transaction-item"
      >
        {/* Transaction type icon */}
        <div className={`
          w-10 h-10 rounded-xl flex items-center justify-center shrink-0
          ${isReceive ? 'bg-spark-success/15 text-spark-success' : 'bg-spark-electric/15 text-spark-electric'}
          ${isPending ? 'animate-pulse' : ''}
        `}>
          {isReceive ? ReceiveIcon : SendIcon}
        </div>

        {/* Transaction details */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <p className="text-[15px] font-medium text-spark-text-primary truncate">
              {getPaymentDescription(tx, findContactByAddress, stableBalance.displayConfig?.fiatCurrencyName)}
            </p>
            <span className="text-spark-text-muted shrink-0">{getMethodIcon(tx)}</span>
            {isPending && (
              <span className="shrink-0 w-1.5 h-1.5 rounded-full bg-spark-warning animate-pulse" />
            )}
          </div>
          {/* min-h holds the line when there is no subtitle, so a row without
              one keeps its title on the same baseline as every other row. A
              chip's box reaches the bottom of its line where a date's text
              leaves space, so a chip row adds that space back under it. */}
          <div className={`flex items-center gap-1 text-xs text-spark-text-muted mt-0.5 min-h-4 ${isProcessing || isConfirming || outcomeLabel ? 'pb-1' : ''}`}>
            {/* The call to action borrows the amount's color so the row gains
                no color of its own. */}
            {(isProcessing || isConfirming) && (
              <span className="px-1.5 py-0.5 rounded-sm bg-spark-text-muted/15 text-[10px] leading-3 font-medium uppercase">
                {isProcessing ? t('transactions.processing') : t('transactions.confirming')}
              </span>
            )}
            {outcomeLabel && (
              <span className="px-1.5 py-0.5 rounded-sm bg-spark-primary/15 text-spark-primary text-[10px] leading-3 font-medium uppercase">
                {outcomeLabel}
              </span>
            )}
            {subtitle && <span className={needsAction ? amountClass : ''}>{subtitle}</span>}
            {(() => {
              if (isFailed || tx.fees <= 0) return null;
              let feeText: string;
              if (tx.details?.type === 'token') {
                const feeBigInt = BigInt(tx.fees);
                const config = withAssetDecimals(
                  stableBalance.displayConfig ?? buildTokenDisplayConfig(tx.details.metadata, fiatCurrencies),
                  tx.details.metadata.decimals,
                );
                if (tokenAmountDisplaysAsZero(feeBigInt, config)) return null;
                feeText = formatTokenAmount(feeBigInt, config);
              } else {
                feeText = formatWithSpaces(Number(tx.fees));
              }
              return (
                <>
                  <span>·</span>
                  <span>{t('transactions.fee', { amount: feeText })}</span>
                </>
              );
            })()}
          </div>
        </div>

        {/* Amount - right aligned */}
        <span
          dir="ltr"
          className={`font-mono font-semibold text-[15px] shrink-0 inline-flex items-center ${amountClass}`}
          data-testid="transaction-amount"
        >
          {isReceive ? '+' : '-'}
          {(tx.details?.type === 'token' || tx.conversionDetails)
            ? (() => {
                const formatted = stableBalance.formatPaymentAmount(tx);
                // Style the leading currency symbol (e.g. $, €) to match ₿ treatment.
                // The tail is digits only, so it takes the same tightening as a sats
                // row: a converted payment reaches this branch as "₿6 507". A
                // symbol-last format (no match) keeps its space before the ticker.
                const match = formatted.match(/^([^\d-]+)(.*)/);
                if (match) return <><span className="text-[0.8em] opacity-70">{match[1]}</span><span className="[word-spacing:-0.4em]">{match[2]}</span></>;
                return <FiatAmount text={formatted} />;
              })()
            : <SatAmount sats={Number(tx.amount)} />
          }
        </span>
      </li>
    );
  };

  return (
    <div className="px-4 py-3">
      {exitEntries.length > 0 && (
        <>
          <div className="flex items-center gap-2 mb-3">
            <h2 className="text-sm font-semibold text-spark-text-muted tracking-wide uppercase">
              {exitGroupTitle ?? t('exit.unilateralExit')}
            </h2>
            <div className="flex-1 h-px bg-linear-to-r rtl:bg-linear-to-l from-spark-border to-transparent" />
          </div>
          <ul className="space-y-2 mb-6">{exitEntries.map(renderExitEntry)}</ul>
        </>
      )}
      {sections.map(({ title, items }) => items.length > 0 && (
        <React.Fragment key={title}>
          <div className="flex items-center gap-2 mb-3">
            <h2 className="text-sm font-semibold text-spark-text-muted tracking-wide uppercase">
              {title}
            </h2>
            <div className="flex-1 h-px bg-linear-to-r rtl:bg-linear-to-l from-spark-border to-transparent" />
          </div>
          <ul className="space-y-2 not-last:mb-6">
            {items.map((tx, index) => renderTransactionItem(tx, index))}
          </ul>
        </React.Fragment>
      ))}
    </div>
  );
};

export default TransactionList;
