import type { TFunction } from 'i18next';

const EMAIL = 'contact@breez.technology';

// Built into one support.<lang>.html per language by vite.config.ts. The UI
// labels it points at are the app's own keys, so they read as on screen.
export function renderSupportPage(template: string, t: TFunction, lang: string, rtl: boolean): string {
  const labels = {
    settings: t('menu.settings'),
    diagnostics: t('settings.diagnostics'),
    downloadLogs: t('settings.downloadLogs'),
  };
  const slots: Record<string, string> = {
    lang,
    dir: rtl ? 'rtl' : 'ltr',
    title: t('supportPage.title'),
    description: t('supportPage.description').replace(/"/g, '&quot;'),
    back: `${rtl ? '&rarr;' : '&larr;'} ${t('supportPage.back')}`,
    intro: t('supportPage.intro'),
    contactHeading: t('supportPage.contactHeading'),
    emailUs: t('supportPage.emailUs', { email: `<a href="mailto:${EMAIL}">${EMAIL}</a>` }),
    describe: t('supportPage.describe'),
    version: t('supportPage.version', labels),
    logs: t('supportPage.logs', labels),
    recoveryWarning: t('critical:supportPage.recoveryWarning'),
  };
  return template.replace(/\{\{(\w+)\}\}/g, (_, slot: string) => slots[slot] ?? '');
}
