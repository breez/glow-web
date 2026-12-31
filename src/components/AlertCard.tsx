import React, { ReactNode } from 'react';

/**
 * AlertCard - Reusable alert/notification card with a title and content.
 * Use for displaying errors, warnings, success messages, or informational content.
 *
 * @example
 * <AlertCard variant="warning" title="Claim failed">
 *   <p>The claim could not be processed.</p>
 *   <p className="mt-2">You can reject to process a refund instead.</p>
 * </AlertCard>
 */

export type AlertVariant = 'info' | 'warning' | 'success' | 'error';

const variantStyles: Record<AlertVariant, {
  container: string;
  title: string;
  body: string;
}> = {
  info: {
    container: 'bg-spark-electric/10 border-spark-electric/30',
    title: 'text-spark-electric',
    body: '',
  },
  warning: {
    container: 'bg-spark-warn-surface border-spark-warn-border',
    title: 'text-spark-warn-title',
    body: 'text-spark-warn-text',
  },
  success: {
    container: 'bg-spark-success/10 border-spark-success/30',
    title: 'text-spark-success',
    body: '',
  },
  error: {
    container: 'bg-spark-warn-surface border-spark-warn-border',
    title: 'text-spark-warn-title',
    body: 'text-spark-warn-text',
  },
};

export interface AlertCardProps {
  /** Visual style variant */
  variant: AlertVariant;
  /** Names the condition, so the card carries no glyph beside it. */
  title: string;
  /** Content displayed below the title */
  children: ReactNode;
  /** Additional CSS classes */
  className?: string;
}

export const AlertCard: React.FC<AlertCardProps> = ({
  variant,
  title,
  children,
  className = '',
}) => {
  const styles = variantStyles[variant];

  return (
    <div className={`border rounded-2xl p-4 ${styles.container} ${className}`}>
      <h3 className={`mb-2 font-display font-bold ${styles.title}`}>{title}</h3>
      <div className={styles.body}>{children}</div>
    </div>
  );
};

/**
 * SimpleAlert - Inline alert for simpler use cases without title.
 */
export interface SimpleAlertProps {
  variant: AlertVariant;
  children: ReactNode;
  className?: string;
  dataTestId?: string;
}

export const SimpleAlert: React.FC<SimpleAlertProps> = ({
  variant,
  children,
  className = '',
  dataTestId,
}) => {
  const bgStyles: Record<AlertVariant, string> = {
    info: 'bg-spark-electric/10 border-spark-electric/30 text-spark-electric-light',
    warning: 'bg-spark-warn-surface border-spark-warn-border text-spark-warn-text',
    success: 'bg-spark-success/10 border-spark-success/30 text-spark-success',
    error: 'bg-spark-warn-surface border-spark-warn-border text-spark-warn-text',
  };

  return (
    <div
      className={`p-4 rounded-xl border text-sm ${bgStyles[variant]} ${className}`}
      data-testid={dataTestId}
    >
      {children}
    </div>
  );
};

export default AlertCard;
