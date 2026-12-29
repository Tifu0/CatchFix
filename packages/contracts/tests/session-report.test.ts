import { describe, expect, it } from 'vitest';
import {
  MAX_REPORT_TEXT,
  parseRepairResult,
  parseSignal,
  parseVerificationResult,
} from '../src/index.ts';

describe('signal', () => {
  it('reads how the session ended', () => {
    const signal = { event: 'StopFailure', error: 'rate_limit', message: 'limit' };
    expect(parseSignal(JSON.stringify(signal))).toEqual(signal);
    expect(parseSignal('{"event":"Stop","error":null,"message":null}')).not.toBeNull();
  });

  it.each([null, '', '{', '[]', '{"event":"Other","error":null,"message":null}'])(
    'gives nothing for %s',
    (text) => {
      expect(parseSignal(text)).toBeNull();
    },
  );
});

describe('result of a repair', () => {
  it('reads the outcome and the diagnosis', () => {
    const result = { outcome: 'fixed', diagnosis: 'A date was out of range.' };
    expect(parseRepairResult(JSON.stringify(result))).toEqual(result);
  });

  it('cuts a long diagnosis instead of losing the patch', () => {
    const text = JSON.stringify({ outcome: 'fixed', diagnosis: 'x'.repeat(MAX_REPORT_TEXT + 1) });
    expect(parseRepairResult(text)?.diagnosis).toHaveLength(MAX_REPORT_TEXT);
  });

  it.each([null, 'fixed', '{"outcome":"merged","diagnosis":""}', '{"outcome":"fixed"}'])(
    'gives nothing for %s',
    (text) => {
      expect(parseRepairResult(text)).toBeNull();
    },
  );
});

describe('result of a verification', () => {
  const result = {
    withoutFix: { passed: false, errorType: 'OverflowError' },
    withFix: { passed: true },
    suite: { failed: ['tests/test_ci.py'], failedWithoutPatch: ['tests/test_ci.py'] },
  };

  it('reads the three runs', () => {
    expect(parseVerificationResult(JSON.stringify(result))).toEqual(result);
  });

  it.each([
    { withFix: { passed: 'true' } },
    { suite: { passed: true } },
    { suite: { failed: Array(501).fill('a'), failedWithoutPatch: [] } },
    { suite: { failed: ['a'.repeat(501)], failedWithoutPatch: [] } },
  ])('gives nothing when a part is not as expected', (change) => {
    expect(parseVerificationResult(JSON.stringify({ ...result, ...change }))).toBeNull();
  });
});
