# Claude Code Guidelines

## Project Overview

Glow is a Bitcoin/Lightning wallet web app built with React + TypeScript + Vite, using the Breez Spark SDK (WASM).

## Comment Style

Same standard as spark-sdk's CLAUDE.md "Comment Style" section, condensed for this repo. Applies to any new or modified comment, JSDoc, commit message, or PR description.

0. **No em-dashes or en-dashes** anywhere (code, comments, commits, PRs). Use a colon for an aside, a period between independent clauses, comma + conjunction for contrast, parentheses for a parenthetical, "to" for ranges (`3 to 5 lines`).
1. **Cut what the code already says.** Default to no comment. Add one only for a non-obvious WHY: a hidden constraint, a workaround, a subtle invariant, surprising behavior. When a signature changes, audit nearby JSDoc for params/fields that no longer exist.
2. **Compact what stays.** Target 3 to 5 lines. Longer means it wants to be a linked doc, not an inline essay. No multi-paragraph docstrings.
3. **Calibrate to the reader.** Internal `//` comments: why the code is shaped this way, for whoever maintains the file. Commit messages and PR bodies: what changed and why, not what the code looks like.
4. **Don't leak internal-looking specifics.** No production identifiers, stack-trace excerpts, or one-off debugging breadcrumbs in committed comments. This covers commit trailers: no agent-session links or AI-attribution (`Claude-Session:`, `Co-authored-by: Claude`) on commits or PRs. Strip them even when a tool adds them by default, because an orphaned commit stays addressable by SHA and a later rewrite cannot take it back.
5. **Strip narrative; keep implementation facts.** No development history ("we used to..."), no PR-credit ("added for #1234"). State workarounds as present-tense facts: "Uses `bar()`: `foo()` deadlocks on the main thread." Pointers to active context are fine (an open upstream bug, a spec section, the issue a defense exists for, e.g. `(#213)`). Decision history belongs in the commit message.
6. **Frame what something IS,** not what happens downstream and not what lives elsewhere. Don't restate the type; document what `undefined`/absence means at the domain level.

## Key Paths (Hardcoded)

Assume these repos are checked out locally:

```
App:     ~/Documents/GitHub/glow-web
SDK:     ~/Documents/GitHub/spark-sdk
WASM:    ~/Documents/GitHub/spark-sdk/packages/wasm
Types:   ~/Documents/GitHub/spark-sdk/packages/wasm/bundler/breez_sdk_spark_wasm.d.ts
```

## SDK Integration

The app uses `@breeztech/breez-sdk-spark` for all wallet functionality. The SDK is a WASM module loaded at startup in `src/main.tsx`.

**Architecture — direct SDK pattern (no wrappers):**
- `src/hooks/useBreezSdk.ts` — owns the full SDK lifecycle: connect, disconnect, event listeners, mnemonic storage, data fetching
- `src/contexts/WalletContext.tsx` — provides `WalletProvider` (React context) and `useWallet()` hook
- `src/App.tsx` — wraps the app in `<WalletProvider client={sdk.sdk}>`
- Components call `useWallet()` to get the `BreezSdk` instance and call SDK methods directly

**How it works:**
```tsx
// In any component rendered after wallet connection:
import { useWallet } from '@/contexts/WalletContext';

const wallet = useWallet(); // Returns BreezSdk — guaranteed non-null

// Call SDK methods directly — no wrappers
const info = await wallet.getInfo({});
const parsed = await wallet.parse(input);
await wallet.sendPayment(preparedPayment);
```

**Key files:**
- `src/hooks/useBreezSdk.ts` — SDK lifecycle, state, event handling
- `src/contexts/WalletContext.tsx` — WalletProvider + useWallet()
- `src/main.tsx` — WASM init + app bootstrap

## Local SDK Development

When testing unreleased SDK changes (PRs, feature branches):

### Quick Setup (One Command)
```bash
# Build SDK and link to app
cd ~/Documents/GitHub/spark-sdk && git checkout <branch-name> && git pull origin <branch-name> && cd packages/wasm && make build && cd ~/Documents/GitHub/glow-web && npm link @breeztech/breez-sdk-spark
```

### Verify Link
```bash
ls -la node_modules/@breeztech/breez-sdk-spark
# Should show symlink → ../../../spark-sdk/packages/wasm
```

### After SDK Changes
```bash
cd ~/Documents/GitHub/spark-sdk/packages/wasm && make build
```

### Unlink (restore npm version)
```bash
npm unlink @breeztech/breez-sdk-spark && npm install
```

### Check SDK Types
```bash
# Find specific type definition
grep -A 10 "export interface TypeName" ~/Documents/GitHub/spark-sdk/packages/wasm/bundler/breez_sdk_spark_wasm.d.ts

# Find method signature
grep "methodName" ~/Documents/GitHub/spark-sdk/packages/wasm/bundler/breez_sdk_spark_wasm.d.ts
```

## Branch Strategy

| Branch | SDK Source | Deployment |
|--------|------------|------------|
| `main` | npm release | glow-app.co (prod) |
| `staging` | npm pre-release | breez-glow-staging.vercel.app |
| feature branches | `npm link` local | Local dev |

## Staging Environment

- **URL**: breez-glow-staging.vercel.app
- **Password**: Set via `VITE_STAGING_PASSWORD` env var in Vercel (Preview only)
- SDK version should track latest pre-release for integration testing

## Common Tasks

### Testing an SDK PR
1. Create feature branch: `git checkout -b feat/sdk-pr-XXX-description staging`
2. Build & link SDK (use Quick Setup above)
3. Fix any breaking changes in app code
4. Test locally with `npm run dev`
5. Open **draft** PR against `staging` branch
6. Once SDK PR merges and releases, update package.json and convert to ready

### PR Naming Convention
- Branch: `feat/sdk-pr-XXX-short-description`
- PR title: `feat: short description (SDK PR #XXX)`
- PR body should link to SDK PR and note it's blocked until SDK releases

### Adding New SDK Methods
Just call them directly — no wrapper files to update:
```tsx
const wallet = useWallet();
const result = await wallet.newSdkMethod({ param: value });
```

### Adding Side Menu Items
1. Add prop to `SideMenuProps` interface in `src/components/SideMenu.tsx`
2. Add to `menuItems` array in SideMenu component
3. Add prop to `WalletPageProps` in `src/pages/WalletPage.tsx`
4. Pass prop through WalletPage to SideMenu
5. Add screen type and case in `src/App.tsx`

### Adding Passkey & Labels items

The Settings → Passkey entry opens the **Passkey & Labels** hub at `src/pages/PasskeySettingsPage.tsx`. The hub has three sub-pages:

- Passkey: `src/pages/PasskeyManagementPage.tsx`
- Labels: `src/pages/LabelsPage.tsx`
- Local State: `src/pages/PasskeyLocalStatePage.tsx`

**Screen wiring (in `src/App.tsx`):**
The screen types `'passkeySettings'`, `'passkeyManagement'`, `'labels'`, and `'passkeyLocalState'` each layer on top of `renderSettingsPage()` + `renderPasskeySettingsPage()` so the back stack stays consistent.

**Adding a new sub-page to the hub:**
1. Create the page under `src/pages/`
2. Register a row inside `PasskeySettingsPage.tsx` that navigates to the new screen
3. Add a screen type string in `src/App.tsx` and a case that renders the new page on top of `renderPasskeySettingsPage()`

**Dev gating:**
The Settings entry is gated behind `isDevMode` (toggled via `useSecretTap`). Keep new hub items dev-only until they are ready for production.

**Switching active passkey label:**
Use `sdk.switchPasskeyLabel(label)` from `useBreezSdk` to switch the active label without bouncing through the home page. This triggers a fresh PRF prompt and reconnects the SDK with the new label.

```tsx
const { sdk } = useBreezSdk();
await sdk.switchPasskeyLabel(nextLabel);
```

### Passkey Metadata

Per-device passkey metadata lives in `src/services/passkeyService.ts` and `src/services/passkeyMetadata.ts`, persisted in `localStorage`:

Device-level keys (`passkeyService.ts`):

- `passkeyRegistered`: this device has ever successfully used a passkey
- `passkeyLabel`: active wallet label for the current passkey session
- `passkeyActiveCredentialId`: the cred we last signed in with; passed back as `allowCredentials` to pin the next derive
- `passkeyActiveCredentialRpId`: the RP ID that cred lives under; a ceremony targeting a different RP treats the pin as absent (a cross-RP pin never matches and dead-ends the OS sheet)
- `passkeyFirstSeenAt` / `passkeyLastSeenAt`: device-level timestamps for the first / most recent PRF ceremony
- `passkeyPendingSwitchFromCredentialId`: the cred we were signed in with before a switch attempt, used by the switch-recovery branch in `PasskeyPage`
- `passkeyAaguid:<credId>` / `passkeyBackupEligible:<credId>`: provider AAGUID + BE flag captured at create time, drives the provider icon + sync indicator in the management page
- `passkeyLabelLastUsed:<label>`: per-label last-used timestamp, surfaces on `LabelsPage` as a relative hint
- `passkeyCheckSnoozedUntil`: when a launch may go through the passkey again; written when the periodic re-auth does not go through

Per-credential metadata keys (`passkeyMetadata.ts`):

- `passkeyCredFirstSeenAt:<credId>` / `passkeyCredLastSeenAt:<credId>`: per-credential timestamps
- `passkeyUserName:<credId>`: per-credential picker label captured at create
- `passkeyHiddenCredentials`: JSON array of credential IDs the user opted to hide from the management page

The credential-IDs list itself is owned by the app, not the SDK (the SDK no longer tracks credentials). On web it lives in `LocalStorageCredentialRegistry` (`src/services/localStorageCredentialRegistry.ts`), one `localStorage` key per RP; on native the Capacitor passkey plugin owns it (Keychain / Block Store). Reach it via `getKnownCredentialIdsBase64()` (`passkeyService.ts`), which wraps `getPasskey().credentials().get()`.

Call `markPasskeyUsed()` after any successful PRF ceremony to update `passkeyLastSeenAt` (and seed `passkeyFirstSeenAt` on first use); `markCredentialUsed(credentialId)` does the per-credential equivalent.

### Build Notes
- `npm run dev` works with npm-linked SDK packages
- `npm run build` may fail with linked packages (vite polyfill resolution)
- Production builds require npm-published SDK version
- Type check: `npx tsc --noEmit`

## UI Conventions

The other UI sections are structural: which component to reuse, where to
register a screen. These are the editorial ones, collected from design
review so a decision gets made once and then applies to every flow.

They rest on five kinds of authority, and the tier decides who wins when
two of them disagree. A measurement beats a heuristic, a heuristic beats a
preference, and a preference everyone follows still beats a coin flip.

**Testable.** Pass or fail, and a machine can tell which.

- **WCAG 2.2** (W3C, 2023). 1.4.1 nothing rides on color alone. 2.5.8
  targets are 24px and 2.5.5 wants 44. 3.3.8 never makes the user
  transcribe or memorise to authenticate, so paste always works. Text
  contrast (1.4.3) and reduced motion (2.3.3) are open: both need a token
  or stylesheet change first, so they get their own PR. Do not write
  rules for them here.
- **Core Web Vitals** (Google; INP replaced FID in 2024). A tap answers
  inside 200ms or shows that it heard. The modern, measurable form of the
  400ms response threshold (Doherty & Thadani, IBM, 1982).

**Predictive.** Models that give a number before the screen exists.

- **Fitts's law** (Fitts, 1954). Time to hit a target falls with its size
  and nearness, so the primary action is large and at the bottom.
- **How phones are actually held** (Hoober, 2013; 1,333 observations:
  49% one-handed, 36% cradled). Design the bottom third for one thumb,
  and keep irreversible actions out of its sweep.

**Evidence, applied by analogy.** The findings are solid; the jump to a
screen is ours to defend.

- **Cognitive load** (Sweller, 1988 onward). Cut what the task does not
  need. This is one decision, one row.
- **Chunking** (Miller, 1956; Cowan, 2001). Grouped digits read in one
  pass, which is what the space separator buys.
- **Isolation effect** (von Restorff, 1933). The item that differs is the
  one remembered: one accent, one focus.
- **Proximity and common region** (Wertheimer, 1923; Palmer, 1992). Cause
  above effect, close enough to take in together.
- **Credibility is judged on appearance** (Fogg et al., 2003; 2,684
  people, 46% of credibility comments were about visual design). A screen
  that looks unlike the rest of the app reads as less safe, so in a wallet
  consistency is a security property, not a finish.
- **What goes wrong in crypto wallets** (Eskandari et al., 2015;
  Krombholz et al., 2016; Mai et al., SOUPS 2020; Voskobojnikov et al.,
  CHI 2021). People hold wrong mental models of where funds sit and what
  can be undone, and they lose money at backup and recovery. So: say what
  is irreversible before the action, name every state in words, and build
  recovery as a first-class flow.

**Inspection vocabulary.** Names for recurring notes. Two reviewers using
these agree on 5% to 65% of what they find (Hertzum & Jacobsen, 2003), so
they frame a concern, they do not settle it.

- **Nielsen's heuristics** (Nielsen, 1994): visibility of system status,
  speak the user's language, consistency and standards, error prevention,
  recognition over recall, aesthetic and minimalist design.
- **No deceptive patterns** (Brignull, 2023; Mathur et al., 2019; Gray et
  al., 2018; EU DSA Art. 25). No confirmshaming, no manufactured urgency,
  no pre-ticked consent. The one that bites self-custody is obstruction:
  leaving has to be as easy as arriving, which is what the account
  deletion guide and the unilateral exit are for.
- **Inclusive design** (Microsoft, 2016). The limit is usually
  situational, not permanent: one hand full, bright sun, a hurry, a panic.

**House style.** Ours. No research behind it, binding anyway, because
consistency is the whole of the argument. The groups below are this tier:
casing, copy length, no decorative icons, no red. They are preferences, so
argue them as preferences: a citation adds nothing here.

**Copy**

- Labels are Title Case, prose is sentence case. A label names a thing:
  the page title in the app bar, a CTA, a dialog that names the action.
  "Unilateral Exit", "Build Exit", "Delete Contact", "Export Database".
  All eleven page titles already read this way.
- Anything phrased as a sentence or a question keeps sentence case, even
  as a title: "Switch label?", "Erase and start over", "Sign-in failed",
  "Try a normal withdrawal first". So do section headings, body, field
  labels and helper text.
- A sentence earns its place by telling the user something the screen
  cannot. On the exit quote screen "To start the process you need to pay
  the exit fee. These are the mining fees required to move the Spark tree
  on-chain." stays: it says why the money leaves. Under an address field
  "Every exited sat is swept to this address" goes, and under a fee slider
  "A higher rate costs more" goes: the control already said it. Default to
  no sentence, and read the screen without it before keeping it.
- Write from where the user stands, not from the system. "From another
  wallet, to pay mining fees. Not part of what you receive" lists
  mechanics and leaves them to work out what it means for them. Say what
  they have to do, and what it costs them.
- The app is "Glow", and what it holds is "funds". Never call Glow "your
  wallet" or "your account": "Move your funds out of Glow", not "Move
  your wallet balance". "Wallet" is fine for someone else's ("from
  another wallet"). Code identifiers (`useWallet`, `WalletContext`) are
  exempt. So is the settings page's Account section, its row out to the
  deletion guide, and the guide itself: App Review reads that section to
  satisfy guideline 5.1.1(v), and Glow was rejected under it once
  already. An account someone holds on another site ("link your account
  on {{domain}}") is theirs to name, not ours.
- An error names what the user was doing and what to do next, in one
  voice: "Could not create the invoice. Please try again." Not "Failed to
  create invoice", which is the system reporting its own state and leaves
  them nowhere to go.
- Copy lives in `src/locales/en/`, never as a literal in the component.
  See "Strings: every one is a key" below for the namespace to use and
  the one command that fills the other languages.

**Chrome**

- No decorative icons: not above the title of a page or a dialog, which
  already says what it is, and not beside an error, a warning or a note
  (`FormError`, `SimpleAlert`, `AlertCard`), where a generic glyph repeats
  the words and narrows them. Icons that carry meaning stay: a row
  chevron, a copy button, a payment method, the passkey on the screen
  that creates one.
- A secondary action can take its own row under the primary CTA instead
  of sitting beside it. Give the primary the width when the choice is not
  symmetric. In a sheet, Back is not a button at all: pass the handler to
  `useSheetBack` and it becomes the header arrow.
- Every amount goes through `SatAmount`, hero displays included. A
  missing ₿ or a hand-grouped number is the first thing anyone notices on
  a screen about money. The amount rules are below.
- Use the accent for one thing. A screen with no `spark-primary` reads
  unfinished, and a screen where several elements are amber has no
  emphasis left. Give it to the amount being confirmed or the action the
  user came for; everything else is `spark-text-primary` /
  `spark-text-secondary` / `spark-text-muted`, in that order.
- No state rides on color or motion alone. A state worth showing gets a
  word: the failed and processing chips in `TransactionList` are the
  pattern, the unlabelled pulsing dot beside a pending payment is not
  (WCAG 1.4.1).
- No floating text. A sentence that has to be on screen gets a container:
  an `AlertCard`, a row's detail line, a field's helper. Prose sitting loose
  between cards belongs to nothing, reads as an afterthought, and is the
  first thing to go stale when the screen around it changes. Ask first
  whether the screen already says it, which it usually does.
- No success toast for money arriving or a claim going through. The
  balance and the payments list carry it, and a payment arriving gets the
  celebration, so a toast on top is the same news again over a screen
  already showing it. Toasts carry what no screen does: a copy
  confirmation, or a failure.

**Layout**

- A new tab or sheet matches the ones beside it. Padding and height come
  from the container: `BottomSheetCard` already gives its content
  `px-6 pt-3` and the safe-area bottom pad, so content adds no outer
  padding of its own and sets no fixed height. The height rules are in
  Bottom Sheets below.
- Put a control above what it changes. Switching Priority to Standard
  rewrites the fee breakdown, so the switch goes above the breakdown: a
  user who has scrolled past a number should never be the one to notice
  it moved. The name for this is visibility of system status; in a layout
  it comes down to cause above effect, close enough to see both at once.
- One decision, one row. `FeeRateSelector` is the shape: the options sit
  side by side, each one a label and a single line of detail. Stacking
  name, ETA and fee spends triple the height on a choice that turns on
  two numbers. Every row a screen does not have is a row nobody reads.
- A full page uses one of the two shells rather than its own scaffolding:
  `PageLayout` or `SlideInPage` (`src/components/layout/`). Back belongs
  to the shell's app bar, and a primary action belongs in the shell's
  `footer`, which is pinned above the safe area. A CTA inside the scroll
  area moves with the content, and a CTA that moves is one the user has to
  hunt for. `GetRefundPage` is the exception: it opens in `SlideInPage`
  but renders its buttons inline. New flows follow the shells rather than
  copy it.
- Tap targets are at least 44px on their short side, and the primary CTA
  keeps the full width at the bottom of the screen, where the thumb is
  (Fitts, 1954; Apple HIG; WCAG 2.5.5).
- Some positions are fixed: on the settings page the Account section
  stays last, above the version line. New sections go above it. It keeps
  that name for App Review; see the copy rules above.

**Reuse**

- A new screen should need no new component, color or text style. Read
  `src/components/ui/index.tsx` first: buttons, rows, tabs, dialogs,
  sheets and alerts are already there, and `spark-*` holds the colors. If
  nothing fits, that is worth raising, not worth a local one-off.
- One format, one helper: `SatAmount` and `formatWithSpaces` for amounts,
  `truncateAddress` for addresses (`start...end`, never a CSS `truncate`,
  which eats the tail the user checks). A formatter written inside a
  component is how the second shape starts, so export it instead.

## Colors: no red

The UI deliberately does not use red, even for destructive, warning, or
error states. Use the primary color (`spark-primary`, an amber/tan
`#d4a574`) instead. This was a deliberate rebrand (PR #287, "replace red
UI with primary color").

- `spark-warning` and `spark-error` both resolve to the amber palette,
  not red: `--color-spark-warning: var(--spark-primary)`, and the
  `spark-warn-*` tokens (`warn-surface`, `warn-border`, `warn-title`,
  `warn-text`) are amber-toned. Use these for warning/danger surfaces.
- `ConfirmDialog`'s `variant="danger"` renders as `bg-spark-primary`, not
  red. `AlertCard`'s `warning` / `error` variants use the amber
  `spark-warn-*` tokens.
- The raw `#ef4444` red is still defined as `--spark-error` but is unused
  in components; do not reach for it, `text-red-*` / `bg-red-*`, or any
  hard-coded red hex.
- Applies to standalone HTML in `public/` too (e.g. the account-deletion
  guide): warning boxes use the amber accent, never red.

## Bitcoin Symbol (₿) in Amount Displays

Every sat amount rendered as JSX goes through `SatAmount` (`src/components/SatAmount.tsx`). It supplies the ₿ symbol, the space-grouped digits, the mono font, and the `word-spacing` that corrects that font. Never hand-roll the markup: the parts have to agree, and assembling them by hand is how they drift.

```tsx
<SatAmount sats={amount} />          // inherits size, so wrap it to scale
<span className="text-4xl font-bold"><SatAmount sats={total} /></span>
```

**Plain text** (error messages, alerts, string props) cannot use a component, so prefix with `₿` and group with `formatWithSpaces`, never `toLocaleString`:
```tsx
setError(`Amount must be at least ₿${formatWithSpaces(minSats)}`);
```

**Key rules:**
- `formatWithSpaces` is the only separator. No commas, and no narrower space character: U+2009 is absent from JetBrains Mono, so a thin space silently draws from a fallback font
- The tightening exists because mono gives every space a full character cell, which makes an untightened separator read as a break in the number. It is calibrated for mono, so never put it on proportional text, where it would pull the groups into each other
- Apply it only to digits. `word-spacing` hits every space in the element, so a ticker (`USDC`), a chain name, or a trailing label like "change" belongs outside the amount, as a sibling
- Two displays are deliberately hand-rolled: the balance header positions ₿ absolutely and tightens via `.balance-display`, and the transaction list's token rows carry a per-asset symbol split off a pre-formatted string
- Fiat amounts use the same grouping: `formatFiat` writes `$3 000.50` in every language (`.` decimal, no locale separators). In mono, render the string through `FiatAmount`, which tightens only the digit groups so the gap before a trailing symbol stays whole
- Input field labels can use "sats" as a unit name (e.g., "Amount (sats)")
- Range displays and placeholders use "sats" text, not ₿

## Icons

All SVG icons live in `src/components/Icons.tsx` as named React components. **Never add inline `<svg>` elements** — always add a new component to `Icons.tsx` and import it.

```tsx
// Adding a new icon:
export const MyIcon: React.FC<IconProps> = ({ className = '', size = 'md' }) => (
  <svg className={`${sizeClasses[size]} ${className}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="..." />
  </svg>
);

// Using an icon:
import { MyIcon } from '../components/Icons';
<MyIcon size="sm" className="text-spark-primary" />
```

**Sizes:** `xs`=w-3, `sm`=w-4, `md`=w-5, `lg`=w-6, `xl`=w-8. For non-standard sizes, override via `className`.

**Note:** Animated SVGs internal to a single component (e.g., `LoadingSpinner`, `ProcessingStep`) can stay in that component. The rule applies to reusable icons — always define them in `Icons.tsx`.

## Bottom Sheets

`BottomSheetContainer` / `BottomSheetCard` (`src/components/ui/sheets/BottomSheet.tsx`) wrap react-modal-sheet, which **snaps by translating a full-height sheet, not resizing it**. So at a partial (compact) snap the sheet's bottom sits below the viewport: `position: sticky bottom-0` and `position: fixed` are off-screen there (a `sticky top-0` header still works, and `fixed` is trapped by the sheet's transform anyway).

**Scrollable content with a title/actions that must stay visible** (e.g. the cross-chain network picker in `CrossChainWorkflow.tsx`): don't let content overflow into a partial snap. Bound it so the sheet is content-sized and fully on screen, no sticky needed:

- Cap the scroll area (`flex-1 min-h-0 overflow-y-auto`); keep the title/actions as `shrink-0` siblings above/below it.
- Size the cap in **`dvh`, not `vh`**. `vh` is the largest (URL-bar-hidden) viewport, so a `vh` cap overflows the visible sheet on real mobile (fine on desktop + device simulator, which is the trap).
- Call **`useSheetOwnsScroll()`** in the step. The library arbitrates drag against its OWN scroller, which a capped inner list leaves unscrollable, so without this the sheet stays draggable over the list and every swipe is a race between scrolling and closing the card. The hook takes the drag off the content area (the handle, backdrop and close button still dismiss) and replaces the `pan-down` touch-action the library pairs with the drag, which otherwise intersects the list's `pan-y` down to "downward only": flaky on iOS, immovable on Android. A workflow that owns scrolling only on some steps passes a flag, `useSheetOwnsScroll(step === 'provider')`; registrations are counted, so a step component inside such a workflow can register too.
- Add **`overscroll-y-none`** and **`touch-pan-y`** to the inner scroller, or on iOS it chains its scroll into the sheet's drag (the sheet's own scroller sets these; a nested one doesn't inherit them).
- To grow the area when the sheet is dragged to full, read **`useSheetFullSnap()`** and raise the cap; a freeze guard in the container stops the growing content from flipping the snap ladder.

The funded send/cross-chain flow isn't reachable locally; debug sheet layout with a throwaway `?sheettest` harness in `main.tsx` + browser measurement.

## Strings: every one is a key

No user-facing string is written in place. The English goes in
`src/locales/en/`, and the screen reads it through `t()`. A literal in
JSX is a string no other language can reach, and
`src/services/untranslatedStrings.test.ts` fails the build on one.

**Adding copy**

1. Put the English in `src/locales/en/common.json`, or in
   `critical.json` when a mistranslation could cost someone money or
   trigger something irreversible. `critical.json` is small on purpose so
   it stays reviewable; `src/locales/README.md` has the membership test.
2. Read it in the component:

   ```tsx
   const { t } = useTranslation('common');
   ...
   t('receive.saveAddressFailed')
   ```

   Use `i18n.t(...)` outside React, and `<Trans>` for copy with inline
   markup. A component that mostly reads `critical` takes
   `useTranslation(['critical', 'common'])`: bare keys resolve there, and
   the rest carry a `common:` prefix.
3. Fill in every other language:

   ```bash
   npm run translate
   ```

   It translates only what is missing, so re-running it is cheap. It needs
   `ANTHROPIC_API_KEY`, and `i18n.test.ts` fails while a shipping language
   is missing a key, so this step is not optional. Without a key, ask
   somebody who has one to run it on the branch, or translate the strings
   directly against `scripts/translate/prompt.md` and apply them through
   the harness's exported `write()` and `problems()`.

**Rewording in place is the trap.** Edit the English under a key that
already exists and every translation of the old sentence stays behind. No
test catches it, because the keys are all present, so the stale text is
what gets served. Either rename the key, or re-translate that one:

```bash
npm run translate -- --keys receive.saveAddressFailed --all
```

**What stays English**: log messages, errors thrown for developers,
strings matched against SDK error text, and the screens behind the
five-tap developer gesture. `src/locales/README.md` gives the reasoning
for each.

Two more tests hold the rest of the line, both in `src/services`:
`i18n.test.ts` (every key a `t()` names exists, no key sits in the bundles
with nothing rendering it, and every shipping language defines every
English key) and `rtl.test.ts` (logical CSS properties only, so Arabic and
Hebrew mirror).

`src/locales/README.md` is the full reference: the namespace split, the
harness flags, plurals, the language picker, and where translation length
breaks the layout.

## Logging Practices

The app uses a structured logging service (`src/services/logger.ts`) following OWASP guidelines.

### Log Levels
- `DEBUG`: Detailed diagnostic info (dev only)
- `INFO`: Normal operations (initialization, successful payments)
- `WARN`: Recoverable issues (validation failures, retries)
- `ERROR`: Failures requiring attention (SDK errors, payment failures)

### Categories
- `auth`: Authentication events
- `payment`: Payment operations
- `sdk`: SDK lifecycle and operations
- `ui`: User interactions
- `session`: Session start/end
- `validation`: Input validation

### Usage
```typescript
import { logger, LogCategory } from '../services/logger';

// Basic logging
logger.info(LogCategory.PAYMENT, 'Payment initiated', { type: 'lightning' });
logger.error(LogCategory.SDK, 'Operation failed', { operation: 'sendPayment', error: errorMsg });

// Security event helpers
logger.authSuccess('mnemonic');
logger.authFailure('mnemonic', 'Invalid format');
logger.paymentInitiated('lightning');
logger.paymentCompleted('lightning');
logger.paymentFailed('lightning', errorMsg);
```

### Security Rules (NEVER log)
- Mnemonics, seeds, private keys
- Passwords, passphrases
- API keys, tokens
- Payment hashes, preimages
- Full bolt11 invoices

The logger automatically redacts these if accidentally passed in context.
