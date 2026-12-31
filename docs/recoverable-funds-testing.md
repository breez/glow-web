# Recoverable Funds Testing

Recover Funds sends funds that have left the Spark balance to a Bitcoin address
you choose. Funds leave the balance when someone else puts part of the wallet's
tree on-chain, for example the operators' watchtower.

This guide walks through every case on local regtest. Each case gives its
setup, the steps, and the text each screen should show. Its unhappy paths
follow, each with the command that forces it.

## Before you start

Most of these cases also run as Playwright tests, described under Recoverable
funds in [e2e/README.md](../e2e/README.md).

### What you need

- Docker, running.
- A login to GitHub's registry with an account that can read
  `ghcr.io/breez/spark-operator`. The first `regtest:up` builds the operator
  images from it. With the GitHub CLI, give its token the `read:packages`
  scope, then hand that token to Docker:

  ```
  gh auth refresh -h github.com -s read:packages
  gh auth token | docker login ghcr.io -u <your GitHub username> --password-stdin
  ```

  A plain `docker login` signs in to Docker Hub instead, which doesn't help.
- On an Apple Silicon Mac, Docker Desktop's "Use Rosetta for x86_64/amd64
  emulation on Apple Silicon" setting turned on. It is on by default in current
  versions. The operator images are built for Intel and run through Rosetta.
- A Rust toolchain. The first `regtest:up` builds the cluster runner, which
  takes a few minutes.
- Node 24.

### Start the environment

```
npm run regtest:up
npm run dev
```

Restart `npm run dev` if it was already running. The cluster's ports change on
every `regtest:up`, and Vite reads them only at start.

Open http://localhost:5173/?network=regtest and restore the test wallet:

```
legal winner thank year wave sausage worth useful legal winner thank yellow
```

It is a public test phrase, so never send real funds to it. Every setup command
below gives funds to this wallet.
[local-regtest/README.md](../local-regtest/README.md) explains the environment.

### Rules for test wallets

- Keep test wallets away from Send. There is no Spark service provider (SSP)
  locally, so preparing a send can lock the wallet's funds for about 10 minutes.
- Turn on dev mode for Case 1 only: tap the version line at the bottom of
  Settings 5 times. Recover Funds needs no dev mode.
- Glow checks a running recovery every 5 seconds on regtest. If nothing moves,
  mine more blocks.
- Mining 2016 blocks in one go lets the operators publish their own copy of a
  refund before Glow's confirms. Their copy pays its fee out of the funds, so
  Received can differ from the review. That is expected. Mine to the refund's
  timelock first and let Glow's refund confirm, and Received is at least the
  review's figure: what is left of the exit fee goes to your address too.
- The explorer at http://localhost:3001 shows what happened on-chain.
- To start over, run `npm run regtest:down` and `npm run regtest:up`, restart
  `npm run dev`, and clear the site's data in the browser. Glow keeps its
  recovery records in the browser, and a fresh chain does not match them.

### Test builds on a phone

- Don't install App Store Glow 1.3.0 over a test build. The test build's
  wallet data is newer than 1.3.0 can open.
- Finish a unilateral exit or recovery on the build that started it, or a
  newer one. An older build may not see it. It isn't lost: the newer build
  picks it up again.

### Helper commands

| Command | What it does |
|---|---|
| `npm run regtest:recoverable -- <cosigned\|exit-fee\|zero-timelock\|both> [sats]` | gives the wallet funds to recover |
| `npm run regtest:operators -- down\|up` | cuts Glow off from the operators, or reconnects it |
| `npm run regtest:indexer -- down\|up` | stops or starts the chain indexer Glow reads |
| `npm run regtest:send -- <addr> <sats> [--no-mine]` | sends coins and confirms them, or leaves them unconfirmed |
| `npm run regtest:hold -- [txid...]` | keeps those transactions, or the whole mempool, out of blocks |
| `npm run regtest:release` | lets every held transaction into blocks again |
| `npm run regtest:mine -- <blocks>` | mines blocks |
| `npm run regtest:address` | gives a fresh address to recover to |

`regtest:recoverable` sends the wallet a leaf, waits until Glow has picked it
up, then moves it out of Spark:

- `cosigned`: the watchtower moves the leaf on-chain. The operators co-sign
  the recovery, so it needs no exit fee.
- `exit-fee`: the leaf's parent goes on-chain. The recovery needs an exit fee
  from another wallet, and has 50 blocks to get its next transaction confirmed.
  After that the watchtower takes the leaf, and the operators co-sign its
  recovery instead.
- `zero-timelock`: the watchtower puts the leaf's own transaction on-chain.
  The operators co-sign its recovery too.
- `both`: `cosigned` and `exit-fee`.

Open Glow with the test wallet while it runs. It waits up to 10 minutes for
Glow to pick up the leaf, then prints what the Recoverable Funds row should
show. The co-signed leaf is ₿200 000 and the others are ₿150 000, unless you
pass `sats`.

`regtest:operators -- down` stops only the proxy the browser uses. The other
regtest commands still reach the operators during the outage. After every
outage, run the same command with `up`.

## Case 1: recoverable funds inside your own unilateral exit

The watchtower moves a leaf on-chain while your unilateral exit is running.
Glow folds the leaf back into the unilateral exit as a co-signed recovery.

**Setup.** The leaf must be in the wallet when the unilateral exit starts, so
this case runs the scenario commands one at a time.

```
npm run regtest:fund -- 200000 2
npm run regtest:renewed-leaf -- 200000
```

Open Glow and wait until the balance includes the new leaf. Then run:

```
npm run regtest:parent-exit
npm run regtest:address
```

`regtest:parent-exit` refuses a leaf that Glow has not picked up yet. If it
does, wait for the balance and run it again.

**Steps**

1. Turn on dev mode. In Settings, tap Start Unilateral Exit. Enter the address,
   pick a rate, tap Get Quote, then tap Continue.
   Glow shows "Send from another wallet" with ₿X, a QR code, the exit fee
   address with a Copy button, and "Waiting for your payment".
2. Pay the exit fee with `npm run regtest:send -- <exit fee address> <X>`.
   Tap Exit Spark.
   Glow shows "Building and signing the exit...", then the tracker:
   "Processing", "Days left", "Processed transactions", "Processed sats" and
   "Current status". The note below them reads "You can close this. Open Glow
   regularly until the exit finishes."
3. Wait about 5 seconds for the first transaction to go out. Close Glow. Run
   `npm run regtest:watchtower-exit`. It mines past the watchtower's timelock
   in one go, so the watchtower wins. Reopen Glow.
4. No card appears: Glow rebuilds the unilateral exit on its own.
   "Current status" shows "Updating automatically" for a moment. The wallet
   list row reads "Transactions in progress" and "N of M processed". The leaf
   comes back as a co-signed recovery inside the unilateral exit. It never
   shows as Recoverable Funds.
5. Mine to the end with `npm run regtest:mine -- 2016`. Then run
   `npm run regtest:mine -- 1` every few seconds until the row changes: the
   last transactions go out only after the timelock, and what is left at the
   exit fee address goes to your address after them.
   The sheet closes and the row becomes "BTC Transfer". Its details show
   "Unilateral Exit", "Balance Exited", "Exit Fee Paid", "Network Fees" and
   "Received", with no "Unspent Exit Fee".

**Unhappy paths**

- **Operators down when the watchtower moves the leaf.** In step 3, close
  Glow, run `npm run regtest:operators -- down`, then run
  `npm run regtest:watchtower-exit`. Reopen Glow and mine ten blocks one at a
  time, about 10 seconds apart, with `npm run regtest:mine -- 1`.
  Expect no card. The row still reads "Transactions in progress" and keeps
  its amount: Glow holds on to the leaf while it can't reach the operators.
  Run `npm run regtest:operators -- up`, then keep mining one block at a time.
  Within six blocks the leaf comes back as a co-signed recovery inside the
  unilateral exit, as in step 4, and it never shows as Recoverable Funds.
- **Sheet closed or page reloaded.** Close the sheet or reload the page while
  the unilateral exit runs. Reopening it lands on the tracker.
- **Indexer down.** Run `npm run regtest:indexer -- down`. The tracker stops
  moving and shows no error. That is by design: Glow logs it. Run
  `npm run regtest:indexer -- up` and the tracker moves again.

## Case 2a: the Recoverable Funds row

**Setup**

```
npm run regtest:recoverable -- cosigned
```

**Steps**

1. Open the wallet list, without dev mode.
   A row "Recoverable Funds" shows ₿200 000 and "Tap to recover". Its group
   heading reads "Recovery".
2. Check the heading again on a wallet that has started a unilateral exit
   (Case 1). It reads "Unilateral Exit".

**Other states**

- **A pending unilateral exit or recovery** (Case 2c, step 2): the row is
  hidden.
- **A unilateral exit running** (Case 1, after step 2): run
  `npm run regtest:recoverable -- cosigned`. The row shows only the new funds,
  without "Tap to recover".
- **Funds the running unilateral exit covers** (Case 1, step 4): the row never
  lists them.

## Case 2b: funds the operators co-sign

**Setup**

```
npm run regtest:recoverable -- cosigned
npm run regtest:address
```

**Steps**

1. Tap the Recoverable Funds row.
   The sheet "Recover Funds" opens on the address field. Continue stays
   disabled while the field is empty. A Spark address or a Lightning invoice
   shows "That is not an on-chain Bitcoin address".
2. Paste the address and tap Continue. Pick a rate and tap Get Quote.
   Glow shows "Reading current fee rates...", then "Working out what can be
   recovered...". The review shows "You'll receive", "To address", "Funds" and
   "Network fee", with the button "Recover Funds".
3. Tap Recover Funds.
   Glow shows "Building and signing the recovery...", then "Funds sent" and
   "₿X on its way". Tap Done. The wallet list row reads "BTC Transfer" and
   "Waiting for a confirmation".
4. Run `npm run regtest:mine -- 1`.
   The row becomes a finished "BTC Transfer". Its details show "Recovery",
   "Received" and "Funds Recovered".

**Unhappy paths**

- **Operators down before the quote.** Run `npm run regtest:operators -- down`,
  then tap Get Quote.
  Expect "Nothing can be recovered right now" and "Try again later.", and
  only a Back button.
- **Operators down after the quote.** Tap Get Quote, run
  `npm run regtest:operators -- down`, then tap Recover Funds.
  Expect "Could not recover the funds" and "Please try again.", with no
  Details. Recover Funds stays, to try again.
- **Sheet closed during the build.** Tap Recover Funds and close the sheet
  while "Building and signing the recovery..." shows.
  Glow keeps the recovery, and its "BTC Transfer" row appears.
- **The watchtower took the leaf's own transaction.** In the setup, run
  `npm run regtest:recoverable -- zero-timelock` instead, then follow the
  steps. Expect the same screens: the operators co-sign it too, and the
  details show "Funds Recovered" ₿150 000.

## Case 2c: funds that need an exit fee

**Setup**

```
npm run regtest:recoverable -- exit-fee
npm run regtest:address
```

From here the watchtower takes the leaf once 50 more blocks are mined, unless
the recovery's next transaction has confirmed. Mine one block at a time, as the
steps do, until the tracker opens in step 5.

**Steps**

1. Tap the row, enter the address, pick a rate and tap Get Quote.
   The review adds a highlighted "Exit fee" and "To start the recovery you need
   to pay the exit fee from another wallet. These are the mining fees that move
   your funds on-chain, which takes several days." The button reads "Continue".
2. Tap Continue. If you set a PIN, enter it at "Recover funds".
   Glow shows "Send from another wallet" with ₿X, a QR code, the exit fee
   address with a Copy button, and "Waiting for your payment". Advanced holds
   "Save exit data", "Restore exit data" and "Cancel recovery". The wallet list
   row reads "Waiting for exit fee" and "Send ₿X to start".
3. Pay part of it with `npm run regtest:send -- <exit fee address> <Y>`, where
   Y is less than X.
   Glow shows "₿Y received". The row reads "Send ₿Z more". Z is a little more
   than X minus Y, because each extra coin adds an input to pay for. Glow never
   asks for less than ₿546, the least common wallets send.
4. Pay the rest without mining:
   `npm run regtest:send -- <exit fee address> <Z> --no-mine`.
   Glow shows "Exit fee sent", "Waiting for a confirmation" and "You can
   close this. Come back to start the recovery once the fee confirms." The row
   reads "Exit fee sent" and "Waiting for a confirmation".
5. Run `npm run regtest:mine -- 1`.
   The row reads "Exit fee received" and "Tap to start", and the button reads
   "Recover Funds". Tap it. The tracker opens with "You can close this. Open
   Glow regularly until the recovery finishes."
6. Run `npm run regtest:mine -- 2016`, then mine one block at a time as in
   Case 1, step 5.
   The row becomes a finished "BTC Transfer". Its details show "Recovery",
   "Funds Recovered" and "Exit Fee Paid".

**Unhappy paths**

- **Indexer down at the start.** In step 5, once the button reads
  Recover Funds, run `npm run regtest:indexer -- down`. Then tap Recover Funds.
  Expect "Nothing can be recovered right now" and "Try again later.", with the
  Recover Funds button still there. Run `npm run regtest:indexer -- up` and tap
  it again. If Glow shows "Could not start the recovery" and "Please try
  again." instead, the SDK failed rather than skipped the funds. The button stays
  in both cases. Note which one you saw.
- **Passkey prompt cancelled (passkey wallet only).** Cancel the passkey
  prompt at the unlock.
  Expect "Sign-in failed" and "Please try again.", with a Try Again button.
- **Nothing worth moving at the start.** Expect "Nothing is worth recovering
  right now" and "At N sat/vB these funds would cost more to move on-chain than
  they are worth. Cancel the recovery under Advanced and start again at a lower
  rate. The fee you sent counts toward it." The row reads "Nothing to recover"
  and "Tap to cancel". No helper forces this: the start quotes again at the
  rate the review accepted.
- **Page reloaded while pending.** Reload in step 2 or 3. The pending recovery
  is still there, with its amounts.
- **Recovery cancelled.** In step 2 or later, tap Cancel recovery under
  Advanced. The sheet closes. Coins already sent stay at the exit fee address
  for the next recovery (Case 2d).
- **Watchtower wins while the recovery runs.** This needs leaves the
  watchtower has not moved yet, so it uses the scenario commands. It needs
  two. With one, the recovery's first transaction is that leaf's own, and
  `regtest:watchtower-exit` confirms it in its first block, so the watchtower
  has nothing to publish.

  ```
  npm run regtest:renewed-leaf -- 200000
  npm run regtest:renewed-leaf -- 200000
  ```

  Once Glow shows both leaves in the balance, run
  `npm run regtest:parent-exit -- <leaf id>` for each, with the IDs the
  commands printed. Then recover the funds as in steps 1 to 5. Once the
  tracker opens, wait about 5 seconds, close Glow, run
  `npm run regtest:watchtower-exit -- <first leaf id>`, and reopen it.
  Expect the same as Case 1, step 4. If the second leaf needs exit fee of its
  own, Glow asks for it once the rest has landed: the row reads "Waiting for
  exit fee" and "Send ₿X more", and the sheet shows "The recovery needs more".
  After the fee confirms, Glow adds the leaf to the recovery on its own.
  Without the fee, the leaf goes to Recoverable Funds after about a week
  (1008 blocks).

## Case 2d: no exit fee to send

The exit fee address is shared, and it already holds enough from an earlier
recovery.

**Setup.** Run Case 2c to step 2, setup included, and pay the full amount
with `npm run regtest:send -- <exit fee address> <X>`. Then tap Cancel recovery
under Advanced. The leaf's 50 blocks keep running, so mine one block at a time
until the tracker opens.

**Steps**

1. Tap the Recoverable Funds row again. Enter the address, pick the same rate
   and tap Get Quote.
   The review shows the exit fee, but no longer asks you to pay it from
   another wallet: the address already covers it. Glow learns the address
   from a finished recovery that paid an exit fee, such as Case 2c. Without
   one, the review still asks, and step 2 opens on "Exit fee received" anyway.
2. Tap Continue.
   The pending screen opens on "Exit fee received", with the button
   "Recover Funds" and nothing to send. The row reads "Exit fee received" and
   "Tap to start".
3. Tap Recover Funds and finish as in Case 2c, steps 5 and 6.

**Unhappy paths.** The same as in Case 2c.

## Case 2e: both at once

**Setup**

```
npm run regtest:recoverable -- both
npm run regtest:address
```

The exit-fee leaf has 50 blocks, as in Case 2c: mine one block at a time until
the tracker opens.

**Steps**

1. Tap the row, which shows ₿350 000. Enter the address, pick a rate and tap
   Get Quote.
   The review shows "Funds", "Network fee" and "Exit fee", and "₿x goes to this
   address now. The other ₿y needs the exit fee from another wallet, then takes
   several days." The button reads "Recover Funds".
2. Tap Recover Funds.
   The co-signed part goes out first: a row "BTC Transfer" with "Waiting for a
   confirmation" appears. If you set a PIN, enter it. The pending screen then
   asks for the exit fee for the rest.
3. Finish the rest as in Case 2c, from step 2.

**Unhappy paths**

- **Operators refuse to co-sign.** Tap Get Quote, run
  `npm run regtest:operators -- down`, then tap Recover Funds.
  Glow goes on with the exit-fee part: the unlock, then the pending screen for
  that part only. The co-signed funds stay recoverable, and the pending
  recovery's start tries them again.
- **Sheet closed after the co-signed part.** Close the sheet once the
  "BTC Transfer" row appears.
  The web has no PIN, so Glow saves the pending recovery for the rest at once,
  even when the sheet closes during the build. The list shows the
  "BTC Transfer" row and the pending recovery's row for the exit-fee part,
  ₿150 000.

## Case 2f: nothing co-signed, or nothing to recover

Each check has its own setup. Regtest fee rates are flat, so two of them fake a
rate on `/v1/fees/recommended`: use a Playwright route, or a response override
in Chrome DevTools (Network panel, right-click the request, Override content).

- **Nobody co-signed.** Run `npm run regtest:recoverable -- cosigned`. Tap
  Get Quote, run `npm run regtest:operators -- down`, then tap Recover Funds.
  Expect "Could not recover the funds" and "Please try again.".
- **The fee eats the funds.** Run `npm run regtest:recoverable -- cosigned`.
  Fake a rate of about 50 000 sat/vB, then tap Get Quote.
  Expect "Nothing is worth recovering right now" and "At this fee rate these
  funds would cost more to move on-chain than they are worth. Try a lower fee
  rate, or wait for the network to get cheaper."
- **Indexer down at the quote.** Run `npm run regtest:recoverable -- cosigned`,
  then `npm run regtest:indexer -- down`, then tap Get Quote.
  Expect the usual review: co-signed funds quote without the indexer. Run
  `npm run regtest:indexer -- up` afterwards.
- **Already recovered.** Run `npm run regtest:recoverable -- cosigned`. Open
  the wallet in two browser tabs: http://localhost:5173/?network=regtest and
  http://127.0.0.1:5173/?network=regtest keep separate storage. Recover in the
  first, run `npm run regtest:mine -- 1` and wait about 10 seconds for the
  indexer to see the block. In the second, tap the row and Get Quote before it
  syncs. Quoted sooner, the second tab still offers the funds.
  Expect "Nothing left to recover" and "These funds were already recovered."
- **Some funds left out.** Run `npm run regtest:recoverable -- both`. Fake a
  rate that eats the exit-fee leaf but not the co-signed one (try about
  1 000 sat/vB), then tap Get Quote.
  Expect "Some funds stay behind" and "₿X is left out of this recovery."

## Case 2g: speeding up a stuck recovery

### A co-signed recovery

**Setup.** Run Case 2b to step 3 and do not mine. To mine other blocks in the
meantime, first hold the recovery with `npm run regtest:hold`. With no txid, it
holds everything in the mempool.

**Steps**

1. Tap the "BTC Transfer" row. Under Advanced, tap Rebuild at a higher fee. It
   is offered only while nothing has confirmed.
   The rates start above the recovery's own rate.
2. Pick a rate, tap Get Quote, then tap Continue Recovery.
   Glow shows "Building and signing the recovery...", then "Fee raised" and
   "₿X on its way".
3. Run `npm run regtest:mine -- 1`. If you held anything, run
   `npm run regtest:release`.

**Unhappy paths**

- **Operators refuse.** Tap Get Quote, run `npm run regtest:operators -- down`,
  then tap Continue Recovery.
  Expect "Could not continue the recovery" and "Please try again.", with no
  fee advice: the operators being down is not a fee problem.
- **The rate eats a leaf.** Fake a rate of about 50 000 sat/vB, then tap
  Get Quote.
  Expect "Nothing to rebuild right now" and "Glow keeps your recovery moving on
  its own.".
- **The original confirms first.** Open Rebuild at a higher fee. Run
  `npm run regtest:release`, then `npm run regtest:mine -- 1`.
  The sheet closes.

### A recovery with an exit-fee part

**Setup.** Run Case 2c to step 5. Once the tracker opens, wait about 5 seconds
and run `npm run regtest:hold`. It keeps the recovery's first transaction out
of blocks. The leaf's 50 blocks keep running while it is held, so mine one
block at a time, as the steps do.

**Steps**

1. On the tracker, under Advanced, tap Rebuild at a higher fee. Pick a higher
   rate, tap Get Quote, then tap Continue. The rates start above the
   recovery's own rate.
   Glow tries once with the coins already at the exit fee address.
2. When those fall short, Glow shows "The recovery needs more" and "At N sat/vB,
   the recovery needs more funds at its fee address." The breakdown
   shows "Exit fee at N sat/vB", "You've already sent" and "Still to send",
   with the button "Top Up to Continue".
3. Tap Top Up to Continue.
   Glow shows "Send to Continue Recovery" with ₿X and a QR code.
4. Pay without mining:
   `npm run regtest:send -- <exit fee address> <X> --no-mine`.
   Glow shows "Exit fee sent" and "Waiting for a confirmation" instead of the
   amount, and Continue Recovery stays disabled.
5. Run `npm run regtest:mine -- 1` and tap Continue Recovery. Glow shows
   "Building and signing the recovery...", then the tracker. Run
   `npm run regtest:release` to clear the hold.

**Unhappy paths**

- **Network fees went up.** Fake a rate above the recovery's own rate before
  step 1. The card reads "Network fees went up" instead of
  "The recovery needs more".

## Covered by unit tests only

These have no local setup:

- A quote that skips funds as `fundsNotFound`.
- A leaf the operators stopped but have not relabelled yet, which quotes as
  `notRecoverable` for a moment. The window is too short to hit by hand.
- Funds no recovery can move, which the review calls "These funds can't be
  recovered.". No helper leaves funds like that: the operators co-sign every
  kind it makes.
- The "Update needed" card, which shows when a rebuild keeps failing across a
  block, and updating from it while the operators are down. Cutting the
  operators off doesn't force it: the SDK then quotes from saved data, so the
  rebuild goes through.
- A transaction the SDK could not read on-chain while building a unilateral
  exit or recovery. Glow builds it again each block until the read goes
  through. A passkey wallet needs a tap for that, and the tracker asks with
  "Glow could not check part of your exit on-chain. Please update your
  unilateral exit to continue." No helper fails a single chain read:
  `regtest:indexer -- down` fails them all.
