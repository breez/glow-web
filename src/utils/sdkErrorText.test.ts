import { describe, expect, it } from 'vitest';
import type { SdkErrorKind } from '@breeztech/breez-sdk-spark';
import { isInvoiceExpired, sdkErrorText } from './sdkErrorText';

const FALLBACK = 'It did not work. Please try again.';
const sdkError = (kind: SdkErrorKind, message = 'words for a developer') => Object.assign(new Error(message), { kind });

describe('sdkErrorText', () => {
  it.each<[SdkErrorKind, string, string]>([
    ['insufficientFunds', 'Insufficient funds for token btkn1', "Your balance doesn't cover this payment and its fees. Try a smaller amount."],
    ['networkError', 'Network error: 503', 'Could not reach the network. Please check your connection and try again.'],
    ['conversionAmountOutOfRange', 'Conversion amount is below the minimum: 12 base units', 'This amount is too small. Try a larger amount.'],
    ['conversionAmountOutOfRange', 'Conversion amount is above the maximum: 12 base units', 'This amount is too large. Try a smaller amount.'],
    ['crossChainAmountOutOfRange', "The amount doesn't cover the provider's fees", 'Amount too small for this route.'],
    ['crossChainAmountOutOfRange', 'Amount too large (published maximum: 89800.00 USD)', 'Amount too large for this route.'],
    ['crossChainRouteUnavailable', 'Cross-chain route temporarily unavailable: paused', 'This network is temporarily unavailable. Try again in a moment.'],
    ['crossChainRouteUnavailable', 'Cross-chain route not supported: closed', "This network isn't available. Try another network."],
    ['crossChainDisabled', 'Cross-chain payments are disabled: set the config', 'USD payments are disabled'],
    ['lnurlError', 'Lnurl error: 500', "The recipient's service refused this payment. Try again later or ask the recipient."],
  ])('explains %s (%s)', (kind, message, text) => {
    expect(sdkErrorText(sdkError(kind, message), FALLBACK)).toBe(text);
  });

  it('names the reasons only a message tells apart', () => {
    expect(sdkErrorText(sdkError('invalidInput', 'Invalid input: Invoice has expired'), FALLBACK)).toMatch(/invoice has expired/);
    expect(sdkErrorText(sdkError('sparkError', 'SparkSdkError: status: AlreadyExists, message: x'), FALLBACK)).toMatch(/already been paid/);
    expect(sdkErrorText(sdkError('generic', 'The conversion price moved: it needs 12'), FALLBACK)).toMatch(/Conversion fee changed/);
    expect(sdkErrorText(sdkError('sparkError', 'Failed to select leaves'), FALLBACK)).toMatch(/balance settles/);
    expect(sdkErrorText(sdkError('invalidInput', 'Invalid input: Amount too small to cover fees'), FALLBACK)).toMatch(/too small/);
    expect(sdkErrorText(
      sdkError('invalidInput', 'Invalid input: Cross-chain quote rate drift: expected destination amount 6192, got 4601'),
      FALLBACK,
    )).toBe('Amount too small for this network. Try a larger amount or another network.');
  });

  it('never quotes an error it has no text for', () => {
    for (const kind of ['sparkError', 'generic', 'storageError', 'signer', 'invalidInput'] as const) {
      expect(sdkErrorText(sdkError(kind), FALLBACK)).toBe(FALLBACK);
    }
    expect(sdkErrorText(new Error('no kind'), FALLBACK)).toBe(FALLBACK);
    expect(sdkErrorText('a string', FALLBACK)).toBe(FALLBACK);
  });
});

it('tells an expired invoice from other refusals', () => {
  expect(isInvoiceExpired(sdkError('invalidInput', 'Invalid input: Invoice has expired'))).toBe(true);
  expect(isInvoiceExpired(sdkError('invalidInput'))).toBe(false);
});
