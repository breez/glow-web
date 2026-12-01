import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import i18n from 'i18next';

/**
 * Open a URL without stranding the user outside the app.
 *
 * - Native: Chrome Custom Tabs / SFSafariViewController (Done returns).
 * - Installed PWA + same-origin URL: in-app overlay (below). Same-origin
 *   pages are inside the PWA scope, and iOS standalone keeps in-scope
 *   navigations in the app window with no back affordance, so any real
 *   navigation would replace the app and force a cold start to return.
 * - Anything else on web: a real anchor click. Anchors honor
 *   target="_blank" where window.open() in installed PWAs does not.
 *   Must be called from a user-gesture handler or popup blockers eat it.
 */
export async function openExternalUrl(url: string): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await Browser.open({ url });
    return;
  }
  if (isStandalonePwa() && new URL(url, location.href).origin === location.origin) {
    openInAppOverlay(url);
    return;
  }
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

/**
 * Open a URL that is still being fetched, from a tap. On web a blank tab
 * opens during the gesture, so the popup blocker lets it through after the
 * await. Native hands it to @capacitor/browser (Chrome Custom Tabs,
 * SFSafariViewController): navigating the WebView to a provider page would
 * strand the user there.
 */
export async function openPendingUrl(getUrl: () => Promise<string>): Promise<void> {
  const isNative = Capacitor.isNativePlatform();
  const newTab = isNative ? null : window.open('', '_blank');
  try {
    const url = await getUrl();
    if (isNative) {
      await Browser.open({ url });
    } else if (newTab) {
      newTab.location.href = url;
    } else if (isStandalonePwa()) {
      // window.open returns null in an installed PWA, so this is the normal
      // path there, not a blocked-popup edge: navigating the standalone
      // window itself would leave no way back.
      await openExternalUrl(url);
    } else {
      window.location.href = url;
    }
  } catch (e) {
    newTab?.close();
    throw e;
  }
}

/**
 * Installed-PWA display mode. A standalone window has no address bar and no
 * back affordance, so navigating it away from the app strands the user until
 * they relaunch.
 */
export const isStandalonePwa = (): boolean =>
  window.matchMedia?.('(display-mode: standalone)').matches
  || (navigator as Navigator & { standalone?: boolean }).standalone === true;

// Full-screen same-origin iframe with a Done button. A history entry
// is pushed so the Android back gesture pops the overlay instead of
// exiting the app; Done pops that same entry. Plain DOM (no React) so
// every call site works, including pages rendered outside the app's
// provider tree.
function openInAppOverlay(url: string): void {
  const overlay = document.createElement('div');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', i18n.t('labels.guide'));
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:2147483647;background:#0a0a0f;display:flex;flex-direction:column;';

  // App bar: surface background + bottom border, matching the app's
  // slide-in page headers.
  const header = document.createElement('div');
  header.style.cssText =
    'display:flex;justify-content:flex-end;align-items:center;background:#151520;'
    + 'border-bottom:1px solid #252535;padding:calc(env(safe-area-inset-top, 0px) + 8px) 12px 8px;';

  // Boxed, neutral secondary button (no primary color).
  const done = document.createElement('button');
  done.type = 'button';
  done.textContent = i18n.t('actions.done');
  done.style.cssText =
    'background:none;border:1px solid #35354a;border-radius:10px;color:rgba(255,255,255,0.7);'
    + 'font:600 14px -apple-system,sans-serif;padding:8px 18px;cursor:pointer;';

  // Scroll wrapper guards against legacy WebKit frame flattening
  // (iframes sized to their content); harmless where unsupported.
  const scroller = document.createElement('div');
  scroller.style.cssText = 'flex:1;overflow:auto;-webkit-overflow-scrolling:touch;';

  const frame = document.createElement('iframe');
  frame.src = url;
  frame.title = i18n.t('labels.guide');
  frame.style.cssText = 'display:block;width:100%;height:100%;border:0;background:#0a0a0f;';

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener('popstate', cleanup);
    overlay.remove();
  };

  history.pushState({ glowGuideOverlay: true }, '');
  window.addEventListener('popstate', cleanup);
  done.addEventListener('click', () => {
    history.back();
    // Fallback where history.back() doesn't dispatch popstate.
    setTimeout(cleanup, 100);
  });

  header.appendChild(done);
  scroller.appendChild(frame);
  overlay.append(header, scroller);
  document.body.appendChild(overlay);
}
