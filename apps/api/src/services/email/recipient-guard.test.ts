import { describe, expect, it } from 'vitest';
import { emailLooksValid } from './recipient-guard.js';

describe('emailLooksValid', () => {
  it('accepts a normal address', () => {
    expect(emailLooksValid('utassoc@comcast.net')).toBe(true);
  });

  it('rejects a URL-encoded space on the local part', () => {
    expect(emailLooksValid('%20utassoc@comcast.net')).toBe(false);
  });

  it('rejects a space inside the address', () => {
    expect(emailLooksValid('utassoc @comcast.net')).toBe(false);
  });
});
