import { describe, expect, it } from 'vitest';
import { headlineSentFailed, normalizeSentFailed } from './recipient-stats.js';

describe('normalizeSentFailed', () => {
  it('peels failures off a processed-as-sent counter', () => {
    expect(normalizeSentFailed(2399, 9, 2399)).toEqual({ sent: 2390, failed: 9 });
  });

  it('keeps honest SMTP-accepted counts', () => {
    expect(normalizeSentFailed(2390, 9, 2399)).toEqual({ sent: 2390, failed: 9 });
  });

  it('leaves a clean send alone', () => {
    expect(normalizeSentFailed(2399, 0, 2399)).toEqual({ sent: 2399, failed: 0 });
  });
});

describe('headlineSentFailed', () => {
  it('drops a leftover failedCount after those rows were retried or sent', () => {
    expect(
      headlineSentFailed({
        liveSent: 7825,
        liveFailed: 0,
        liveQueued: 0,
        liveBounced: 0,
        storedSent: 7743,
        storedFailed: 82,
        totalRecipients: 7825,
      }),
    ).toEqual({ sent: 7825, failed: 0 });
  });

  it('keeps live FAILED rows', () => {
    expect(
      headlineSentFailed({
        liveSent: 7743,
        liveFailed: 82,
        liveQueued: 0,
        liveBounced: 0,
        storedSent: 7743,
        storedFailed: 82,
        totalRecipients: 7825,
      }),
    ).toEqual({ sent: 7743, failed: 82 });
  });

  it('does not peel live sent to make room for failed', () => {
    expect(
      headlineSentFailed({
        liveSent: 7825,
        liveFailed: 82,
        liveQueued: 0,
        liveBounced: 0,
        storedSent: 7825,
        storedFailed: 82,
        totalRecipients: 7825,
      }),
    ).toEqual({ sent: 7825, failed: 82 });
  });

  it('falls back to stored counters when there are no recipient rows', () => {
    expect(
      headlineSentFailed({
        liveSent: 0,
        liveFailed: 0,
        liveQueued: 0,
        liveBounced: 0,
        storedSent: 2399,
        storedFailed: 9,
        totalRecipients: 2399,
      }),
    ).toEqual({ sent: 2390, failed: 9 });
  });
});
