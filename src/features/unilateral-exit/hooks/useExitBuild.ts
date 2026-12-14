import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BreezSdk, PrepareRecoverFundsResponse } from '@breeztech/breez-sdk-spark';
import { holdIdleLock } from '@/services/appLock';
import { logger, LogCategory } from '@/services/logger';
import { formatError } from '@/utils/formatError';
import { asKeptRecovery, type ExitMode, type UnilateralExitPlan, type WalletKey } from '../model/plan';
import { buildFromQuote, fundingInputsOf, mergeFunding, planFromBuild, planTakingIn } from '../building';
import { buildRecoveryBump } from '../recoveries';
import { quoteLeaves } from '../quoting';
import { requiredFundingOf, sentSince } from '../exitFee';
import { keepRecovery, setUnilateralExitPlan } from '../engine/api';
import { loadExitState, restoreExitState } from '../exitState';
import {
  builtExitFeeRecord,
  exitFeeRecordOf,
  isCooperative,
  isCooperativeLeaf,
  needsFunding,
  quoteFigures,
  willReceiveSat,
} from '../quote';
import type { useContinueExit } from './useContinueExit';
import type { useExitFeeAddress, useFeeKey } from './useExitFeeAddress';
import type { useExitQuote } from './useExitQuote';
import type { UnilateralExitPhase } from './useExitWizard';

interface BuildInputs {
  wallet: BreezSdk;
  walletKey: WalletKey | null;
  network: string;
  plan: UnilateralExitPlan | null;
  mode: ExitMode | undefined;
  /** A new exit takes in the recovery under way in `plan`. */
  takesIn: boolean;
  bumping: boolean;
  bumpTarget: UnilateralExitPlan | null;
  phase: UnilateralExitPhase;
  goTo: (phase: UnilateralExitPhase) => void;
  quoting: Pick<
    ReturnType<typeof useExitQuote>,
    'quote' | 'setStartError' | 'setShortfall' | 'setSplitOff' | 'forgetQuote' | 'quoteAgain' | 'showQuote'
  >;
  feeKey: Pick<ReturnType<typeof useFeeKey>, 'key' | 'holdsPhrase' | 'forgetPhrase'>;
  feeAddress: Pick<ReturnType<typeof useExitFeeAddress>, 'confirmedUtxos' | 'sent'>;
  continuing: Pick<ReturnType<typeof useContinueExit>, 'continueExit' | 'clearContinueError'>;
}

/** Builds a quote; `background` keeps the build behind the screen it started from. */
type BuildQuote = (target: PrepareRecoverFundsResponse, background: boolean) => Promise<boolean>;

export function useExitBuild(inputs: BuildInputs) {
  const { wallet, walletKey, network, plan, mode, takesIn, bumping, bumpTarget, phase, goTo } = inputs;
  const { quote, figures } = inputs.quoting.quote;
  const { setStartError, setShortfall, setSplitOff, forgetQuote, quoteAgain, showQuote } = inputs.quoting;
  const { key: fundingKey, holdsPhrase, forgetPhrase } = inputs.feeKey;
  const { confirmedUtxos, sent } = inputs.feeAddress;
  const { continueExit, clearContinueError } = inputs.continuing;
  const [buildError, setBuildError] = useState<string | null>(null);
  const [sentSat, setSentSat] = useState(0);
  /** The quote and the money at the address the fee step last saw. */
  const tried = useRef<{ quote: PrepareRecoverFundsResponse; sat: number; inputs: number } | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshing = useRef(false);
  const refreshAgain = useRef(false);
  /** Moves on when a tapped build takes over, so a refresh still running gives way. */
  const generation = useRef(0);
  /** The last quote `refresh` took, which it builds itself. */
  const ownQuote = useRef<PrepareRecoverFundsResponse | null>(null);
  const isFunding = phase === 'fund' || phase === 'topUp';
  // What `refresh` reads after each await, since it outlives the render that started it.
  const latest = useRef({ isFunding, quote, plan, quoteAgain, showQuote, buildQuote: (async () => false) as BuildQuote });

  // Builds `target`: an exit under way from the coins at its fee address, or,
  // when the quote needs no funding, any exit straight away. A bump keeps to its
  // own recovery, whatever the exit beside it waits on. In the background the
  // build stays on the screen it started from, and its outcome counts only while
  // the sheet, that screen and that quote are still up and no tap has taken
  // over. Says whether it left the fee step.
  const buildQuote: BuildQuote = useCallback(
    async (target, background) => {
      if (!walletKey || (bumping && !bumpTarget)) return false;
      const funded = needsFunding(target);
      if (funded && (!plan || !fundingKey || !holdsPhrase())) return false;
      const mine = generation.current;
      const lands = () =>
        !background || (generation.current === mine && latest.current.isFunding && latest.current.quote === target);
      if (!background) {
        generation.current += 1;
        refreshing.current = false;
        setIsRefreshing(false);
        goTo('building');
        setBuildError(null);
        setStartError(null);
      }
      const release = holdIdleLock();
      try {
        // Before anything that reads the exit: a bump never writes to its slot.
        if (bumping && bumpTarget) {
          const next = await buildRecoveryBump(wallet, bumpTarget, target);
          keepRecovery(walletKey, next);
          setSentSat(willReceiveSat(next));
          goTo('sent');
          return true;
        }
        // The funding an earlier attempt was built from still pays: the sdk
        // follows a spent outpoint to what it became. Fresh coins at the same
        // address are offered alongside it.
        const funding =
          funded && plan && fundingKey
            ? {
                inputs: mergeFunding(plan.exit.fundingInputs, fundingInputsOf(confirmedUtxos, fundingKey.publicKeyHex)),
                secretKey: fundingKey.secretKey,
              }
            : null;
        await restoreExitState(wallet, plan, await loadExitState(walletKey.identityPubkey));
        const response = await buildFromQuote(wallet, target, funding);
        // What was sent since the build this replaces adds to what that one was
        // paid: a top-up for a higher fee, or the exit fee of an exit taking in a
        // recovery. Without a plan only a build that needs no funding gets here.
        const meta = {
          network,
          fundingAddressIndex: plan?.fundingAddressIndex ?? 0,
          mode,
          ...(plan ? builtExitFeeRecord(target, exitFeeRecordOf(plan), fundingKey?.address, sentSince(plan, confirmedUtxos)) : {}),
        };
        const built = takesIn && plan ? planTakingIn(target, response, plan, meta) : planFromBuild(target, response, plan, meta);
        // Only co-signed funds: kept beside the plan slot, since they need no
        // tracker of the exit's and hold up no exit.
        if (!plan && mode === 'recover' && response.transactions.every(isCooperative)) {
          keepRecovery(walletKey, built);
          setSentSat(willReceiveSat(asKeptRecovery(built)));
          goTo('sent');
          return true;
        }
        // Frozen against the leaves this exit moves: from here the operators stop
        // reporting them, so a later export is worth less. An exit already
        // holding a snapshot keeps it. One taking in a recovery moves the balance
        // too, which the recovery's snapshot predates.
        const exitStateSnapshot =
          (takesIn ? undefined : plan?.exitStateSnapshot) ??
          (await wallet
            .exportUnilateralExitState()
            .then(r => r.exitState)
            .catch(() => plan?.exitStateSnapshot));
        if (!lands()) return false;
        setUnilateralExitPlan(walletKey, { ...built, exitStateSnapshot });
        forgetPhrase();
        goTo('tracker');
        return true;
      } catch (e) {
        const message = formatError(e);
        logger.error(LogCategory.SDK, 'Failed to build unilateral exit', { error: message });
        if (!lands()) return false;
        const required = requiredFundingOf(message);
        if (background) {
          // A failure that names no amount leaves the last one up, and the next
          // change tries again. A quote that needs no funding has no amount to
          // keep: its error shows, and the tap takes it to the quote step.
          if (funded && required === null) return false;
          setBuildError(message);
          setShortfall(required === null ? null : { sat: required, inputs: sent.inputs });
          return false;
        }
        if (!funded) {
          setStartError(message);
          goTo('quote');
          return true;
        }
        setBuildError(message);
        setShortfall(required === null ? null : { sat: required, inputs: sent.inputs });
        goTo('fund');
        return false;
      } finally {
        release();
      }
    },
    [
      wallet,
      walletKey,
      fundingKey,
      confirmedUtxos,
      sent,
      network,
      plan,
      mode,
      takesIn,
      bumping,
      bumpTarget,
      holdsPhrase,
      forgetPhrase,
      goTo,
      setStartError,
      setShortfall,
    ],
  );
  useLayoutEffect(() => {
    latest.current = { isFunding, quote, plan, quoteAgain, showQuote, buildQuote };
  });
  // A sheet that closes takes no build that was still running.
  useEffect(
    () => () => {
      latest.current = { ...latest.current, isFunding: false };
      generation.current += 1;
    },
    [],
  );

  // The reviewed quote, from the tap or the fee step. A leftover's fee screen
  // has no quote: its button continues the exit.
  const build = useCallback(async () => {
    if (!bumping && !takesIn && !fundingKey && plan?.status.type === 'needsExitFee') return continueExit();
    if (quote) await buildQuote(quote, false);
  }, [bumping, takesIn, fundingKey, plan, quote, continueExit, buildQuote]);

  // The coins at the fee address moved under the same quote, and the exit's own
  // steps may have confirmed with them. Quotes again and builds in the
  // background, and goes round again while more changes land. A quote with
  // nothing worth moving is not built: the last figures stay up.
  const refresh = useCallback(async () => {
    if (refreshing.current) {
      refreshAgain.current = true;
      return;
    }
    const mine = generation.current;
    const current = () => generation.current === mine;
    refreshing.current = true;
    setIsRefreshing(true);
    try {
      do {
        refreshAgain.current = false;
        const from = latest.current.quote;
        if (!latest.current.isFunding || !from) break;
        const fresh = await latest.current.quoteAgain();
        if (!current() || !latest.current.isFunding) break;
        if (fresh && !quoteFigures(fresh, { resuming: latest.current.plan }).isWorthMoving) continue;
        if (fresh) {
          ownQuote.current = fresh;
          latest.current.showQuote(fresh);
          // Current from here: any later render already holds it.
          latest.current = { ...latest.current, quote: fresh };
        }
        // A quote that failed builds the last one, which the coins may already pay.
        const target = fresh ?? (latest.current.quote === from ? from : null);
        if (!target) break;
        const left = await latest.current.buildQuote(target, true);
        if (left || !current()) break;
      } while (refreshAgain.current);
    } finally {
      if (current()) {
        refreshing.current = false;
        setIsRefreshing(false);
      }
    }
  }, []);

  // A quote that needs funding goes on to the phrase and the fee address. One
  // that needs none has nothing to sign and nothing to wait for, so it builds.
  // A recovery sends its co-signed part on this tap, before the exit fee
  // (guide: recovering without funding).
  const continueFromQuote = useCallback(async () => {
    if (!figures || !quote || !walletKey) return;
    if (!figures.needsFunding) return build();
    if (mode !== 'recover' || plan || figures.recoverableSat === 0) {
      goTo('unlock');
      return;
    }
    goTo('building');
    setStartError(null);
    const release = holdIdleLock();
    try {
      const at = { feeRateSatPerVbyte: quote.feeRateSatPerVbyte, destination: quote.destination };
      const cosigned = await quoteLeaves(wallet, quote.leaves.filter(isCooperativeLeaf).map(leaf => leaf.leafId), at);
      const response = await buildFromQuote(wallet, cosigned, null);
      keepRecovery(walletKey, planFromBuild(cosigned, response, null, { network, fundingAddressIndex: 0, mode }));
      setSplitOff(true);
      goTo('unlock');
    } catch (e) {
      // The rest needs no co-signer, so it goes ahead. The co-signed funds stay
      // recoverable, and the pending recovery's start tries them again.
      logger.warn(LogCategory.SDK, 'Failed to recover the co-signed funds, continuing with the rest', { error: formatError(e) });
      setSplitOff(true);
      goTo('unlock');
    } finally {
      release();
    }
  }, [figures, quote, walletKey, mode, plan, build, wallet, network, goTo, setStartError, setSplitOff]);

  // Only a build can tell whether what a resumed exit holds pays the new rate,
  // so a reviewed quote builds once on arriving here. After that a change in
  // the coins at the fee address refreshes, on the pay screen too. Amounts, not
  // objects, since every pass emits a fresh plan. A leftover's fee screen holds
  // no unlocked key: it waits for the tap.
  useEffect(() => {
    if (!isFunding || !quote || !fundingKey) return;
    const last = tried.current;
    tried.current = { quote, sat: sent.sat, inputs: sent.inputs };
    if (quote === ownQuote.current || last?.quote === quote) {
      if (last?.sat !== sent.sat || last?.inputs !== sent.inputs) void refresh();
      return;
    }
    void build();
  }, [isFunding, quote, fundingKey, sent.sat, sent.inputs, build, refresh]);

  // Keeps the destination and the leaves, and re-enters at the fee step: the
  // reason to rebuild by hand is almost always to pay more.
  const rebuild = useCallback(() => {
    forgetQuote();
    setBuildError(null);
    // The failed tap that offered this belongs to the tracker, not the wizard's screens.
    clearContinueError();
    goTo('fee');
  }, [forgetQuote, clearContinueError, goTo]);

  return { build, buildError, continueFromQuote, sentSat, rebuild, isRefreshing };
}
