import type { SdkError, SdkErrorKind } from '@breeztech/breez-sdk-spark';

/** Which SDK error this is, or undefined for an error the SDK didn't throw. */
export const sdkErrorKind = (e: unknown): SdkErrorKind | undefined =>
  e instanceof Error ? (e as Partial<SdkError>).kind : undefined;
