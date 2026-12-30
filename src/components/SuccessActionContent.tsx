import React from 'react';
import type { SuccessAction, SuccessActionProcessed } from '@breeztech/breez-sdk-spark';
import { CodeValue } from './ui';
import { useTranslation } from 'react-i18next';

/**
 * What an LNURL service sent the payer along with the invoice (LUD-09, LUD-10):
 * a message, or a title above a link or a decrypted text. An encrypted text is
 * absent until `processed` has it, since the payment's preimage is its key.
 */
export const SuccessActionContent: React.FC<{
  action: SuccessAction;
  processed?: SuccessActionProcessed;
}> = ({ action, processed }) => {
  const { t } = useTranslation('common');
  const decryption = processed?.type === 'aes' ? processed.result : undefined;

  return (
    <div className="divide-y divide-spark-border">
      <p className="selectable py-3 first:pt-0 last:pb-0 text-sm text-spark-text-secondary break-words">
        {action.type === 'message' ? action.data?.message : action.data?.description}
      </p>
      {action.type === 'url' && action.data?.url && (
        <div className="py-3 first:pt-0 last:pb-0">
          <CodeValue
            label={t('paymentDetails.url')}
            value={action.data.url}
            // The service picks the scheme, and only a web page is safe to open.
            href={/^https?:\/\//i.test(action.data.url) ? action.data.url : undefined}
          />
        </div>
      )}
      {decryption && (
        <div className="py-3 first:pt-0 last:pb-0">
          {decryption.type === 'decrypted' ? (
            <CodeValue label={t('paymentDetails.message')} value={decryption.data.plaintext} copyable />
          ) : (
            <p className="text-xs text-spark-text-muted">{t('paymentDetails.messageUnreadable')}</p>
          )}
        </div>
      )}
    </div>
  );
};
