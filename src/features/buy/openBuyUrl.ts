import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { isStandalonePwa, openExternalUrl } from '../../utils/externalLink';

/**
 * Opens a provider's buy page. Call it from the click handler: on web it
 * pre-opens a blank tab synchronously, during the user gesture, so the popup
 * blocker doesn't swallow it after `getUrl` resolves. Native hosts hand the
 * URL to @capacitor/browser (Chrome Custom Tabs, SFSafariViewController),
 * outside the app's WebView, which returns to Glow when closed.
 */
export async function openBuyUrl(getUrl: () => Promise<string>): Promise<void> {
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
