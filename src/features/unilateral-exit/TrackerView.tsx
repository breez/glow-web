import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BackupActions, ExitActionRow } from './BackupCard';
import { SimpleAlert } from '@/components/AlertCard';
import { SatAmount } from '@/components/SatAmount';
import { CollapsibleSection, PrimaryButton, SecondaryButton } from '@/components/ui';
import { RefreshIcon } from '@/components/Icons';
import { awaitsUpdate, isActive, isDiverged, isLanded, leftoverIdsOf, type ExitMode, type UnilateralExitPlan } from './model/plan';
import { blocksToFinish, exitStages, nextAction, planProgress, type NextAction, type PlanProgress } from './model/progress';
import { isFeeFailure } from './exitFee';
import { isCooperative } from './quote';
import { ErrorCard } from './steps/ReviewParts';
import { formatDaysLeft } from '@/utils/blockTime';
import { formatWithSpaces } from '@/utils/formatNumber';

/** One labelled figure. No icon and no marker: the label is the whole story. */
const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex items-center justify-between gap-3">
    <span className="text-spark-text-secondary text-sm shrink-0">{label}</span>
    <span className="text-sm text-spark-text-primary text-end">{children}</span>
  </div>
);

/**
 * `x/y`, tight: a spaced slash reads as two separate figures. Left-to-right
 * even in Arabic and Hebrew, or the digit groups trade places.
 */
const Ratio: React.FC<{ done: React.ReactNode; total: React.ReactNode }> = ({ done, total }) => (
  <span dir="ltr" className="font-mono [word-spacing:-0.4em]">
    {done}
    <span className="text-spark-text-muted">/</span>
    <span className="text-spark-text-secondary">{total}</span>
  </span>
);

/**
 * True once `active` has held for `delayMs`. A chain check that returns almost
 * at once never trips it, so the status line does not flicker on every poll.
 */
const useHeldFor = (active: boolean, delayMs: number): boolean => {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setHeld(true), delayMs);
    // Reset on the way out rather than in the body, which would set state
    // synchronously during the effect and cascade a render.
    return () => {
      clearTimeout(timer);
      setHeld(false);
    };
  }, [active, delayMs]);
  return held;
};

/** Long enough that a fast pass stays invisible, short enough to explain a slow one. */
const CHECKING_VISIBLE_AFTER_MS = 600;

const ExitSummary: React.FC<{
  plan: UnilateralExitPlan;
  blocksLeft: number | null;
  progress: PlanProgress;
  next: NextAction | null;
  isAdvancing: boolean;
}> = ({ plan, blocksLeft, next, isAdvancing, progress }) => {
  const { t } = useTranslation('common');
  const stages = exitStages(plan);

  const isChecking = useHeldFor(isAdvancing, CHECKING_VISIBLE_AFTER_MS);
  // A diverged exit sends nothing until its rebuild replaces the set, so the
  // set's next step is not what it is doing. Nor is it once the set has
  // landed and only leaves it left out remain, which Glow tries again by
  // itself for up to a week.
  const diverged = isDiverged(plan);
  const paused = diverged && awaitsUpdate(plan);
  const retrying = isActive(plan) && isLanded(plan.exit) && leftoverIdsOf(plan).length > 0;
  const statusText = isChecking
    ? t('exit.checkingChain')
    : diverged || retrying
      ? paused
        ? t('exit.updateNeeded')
        : t('exit.updatingAutomatically')
      : next === null
        ? t('exit.waitingConfirmations')
        : next.blocks > 0
          ? t('exit.waitingTimelock')
          : t('exit.sendingTransactions', { count: next.transactions });

  return (
    <div className="space-y-6">
      <div className="text-center py-4">
        <p className="text-spark-text-muted text-sm mb-2">
          {paused ? t('exit.paused') : t('exit.processing')}
        </p>
        <SatAmount
          sats={stages.moved}
          className="text-4xl font-bold text-spark-text-primary"
        />
      </div>

      <div
        className="bg-spark-dark border border-spark-border rounded-2xl p-4 space-y-3"
        data-testid="unilateral-exit-stages"
      >
        {/* Nothing in flight to count down, and no telling when a leftover lands. */}
        {!retrying && (
          <>
            <Row label={t('exit.daysLeft')}>
              <span data-testid="unilateral-exit-eta">
                {blocksLeft === null ? t('exit.almostThere') : formatDaysLeft(blocksLeft)}
              </span>
            </Row>
            <div className="border-t border-spark-border/50" />
          </>
        )}
        <Row label={t('exit.processedTransactions')}>
          <Ratio done={progress.confirmed} total={progress.total} />
        </Row>
        <div className="border-t border-spark-border/50" />
        <Row label={t('exit.processedSats')}>
          {/* Only what reached the destination: anything mid-flight is not the
              user's to spend yet. */}
          <Ratio
            done={formatWithSpaces(stages.delivered)}
            total={formatWithSpaces(stages.moved)}
          />
        </Row>
        <div className="border-t border-spark-border/50" />
        <Row label={t('exit.currentStatus')}>
          <span data-testid="unilateral-exit-status">{statusText}</span>
        </Row>
      </div>
    </div>
  );
};

/** Scrolled into view as it appears: the tap that failed sits in the action bar, below the fold. */
const UpdateError: React.FC<{ mode: ExitMode; error: string }> = ({ mode, error }) => {
  const { t } = useTranslation('common');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.scrollIntoView?.({ block: 'nearest' }), [error]);
  return (
    <div ref={ref}>
      <ErrorCard title={t(`exit.couldNotUpdate_${mode}`)} error={error} testId="unilateral-exit-continue-error" />
    </div>
  );
};

/**
 * The update buttons, for the sheet's action bar: inside the scroller they
 * fell below the fold at the sheet's resting height.
 */
export const RedoActions: React.FC<{
  /** Rebuilds the exit in place, at its own fee rate. */
  onContinue: () => void;
  /** Opens the wizard, for a new fee rate. */
  onRebuild?: () => void;
  isContinuing: boolean;
  continueError: string | null;
  mode?: ExitMode;
}> = ({ onContinue, onRebuild, isContinuing, continueError, mode = 'exit' }) => {
  const { t } = useTranslation('common');
  return (
  <div className="space-y-3">
    <PrimaryButton onClick={onContinue} disabled={isContinuing} className="w-full" data-testid="unilateral-exit-rebuild">
      {isContinuing ? t('exit.updating') : t(`exit.updateAndContinue_${mode}`)}
    </PrimaryButton>
    {/* When the exit's own fee rate no longer works, the wizard can pick another. */}
    {continueError && isFeeFailure(continueError) && onRebuild && (
      <SecondaryButton onClick={onRebuild} className="w-full" data-testid="unilateral-exit-rebuild-wizard">
        {t('exit.chooseDifferentFee')}
      </SecondaryButton>
    )}
  </div>
  );
};

export const TrackerView: React.FC<{
  plan: UnilateralExitPlan;
  tipHeight: number | null;
  isAdvancing: boolean;
  /** Opens the wizard, for a new fee rate. Without it the tracker only follows. */
  onRebuild?: () => void;
  continueError?: string | null;
  /** The exit started while this sheet was open, so nothing has said yet that it can close. */
  justStarted?: boolean;
  /** Which flow this is, so each line can be worded for it. */
  mode?: ExitMode;
}> = ({ plan, tipHeight, isAdvancing, onRebuild, continueError = null, justStarted = false, mode = 'exit' }) => {
  const { t } = useTranslation('common');
  const { transactions } = plan.exit;
  const [advanced, setAdvanced] = useState(false);
  const progress = useMemo(() => planProgress(plan), [plan]);
  const next = useMemo(
    () => (tipHeight === null ? null : nextAction(transactions, tipHeight)),
    [transactions, tipHeight],
  );
  // A fee sweep still out is a block away, as the exit's own sweep is.
  const blocksLeft = useMemo(
    () => (tipHeight === null ? null : (blocksToFinish(transactions, tipHeight) ?? (plan.feeSweep ? 1 : null))),
    [transactions, tipHeight, plan.feeSweep],
  );
  // A co-signed recovery is Glow's own record, which the exit-data export does
  // not hold, so saving or restoring exit data would not bring it back.
  const isCosignedRecovery = transactions.length > 0 && transactions.every(isCooperative);
  const unverified = plan.status.type === 'needsUpdate' && plan.status.cause === 'unverified';
  // With everything confirmed, nothing is left at the old rate to pay more for.
  const rebuildRow = isActive(plan) && !isLanded(plan.exit) && onRebuild && (
    <ExitActionRow
      label={t('exit.rebuildHigherFee')}
      icon={<RefreshIcon size="md" />}
      onClick={onRebuild}
      testId="unilateral-exit-bump-fee"
    />
  );

  return (
    <div className="space-y-4" data-testid="unilateral-exit-tracker">
      <ExitSummary
        plan={plan}
        blocksLeft={blocksLeft}
        next={next}
        progress={progress}
        isAdvancing={isAdvancing}
      />

      {/* The engine only runs while the app is open, so leaving the sheet is
          fine but leaving Glow for good is not. */}
      {justStarted && isActive(plan) && !awaitsUpdate(plan) && (
        <p className="text-spark-text-muted text-xs text-center text-balance">
          {t(`exit.closeAndReturn_${mode}`)}
        </p>
      )}

      {/* A co-signed recovery has nothing here but the fee bump. */}
      {(!isCosignedRecovery || rebuildRow) && (
        <CollapsibleSection
          label={t('exit.advanced')}
          isVisible={advanced}
          onToggle={() => setAdvanced(v => !v)}
          bare
        >
          {isCosignedRecovery ? (
            rebuildRow
          ) : (
            <BackupActions frozen={plan.exitStateSnapshot} started>
              {rebuildRow}
            </BackupActions>
          )}
        </CollapsibleSection>
      )}

      {/* One box at a time: a failed update replaces the explanation the user read before tapping.
          A little room below, or the scroller's edge clips the box's border. */}
      {awaitsUpdate(plan) && (
        <div className="pb-1">
          {continueError ? (
            <UpdateError mode={mode} error={continueError} />
          ) : (
            <SimpleAlert variant="warning" hideIcon>
{unverified ? (
                <p>{t(`exit.unverifiedStep_${mode}`)}</p>
              ) : (
                <p>{t(`exit.movedToSafety_${mode}`)}</p>
              )}
            </SimpleAlert>
          )}
        </div>
      )}
    </div>
  );
};
