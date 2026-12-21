import { describe, expect, it } from 'vitest';
import { ChallengeError } from '../services/cloudflare';

describe('ChallengeError', () => {
  it('keeps the Cloudflare challenge error name', () => {
    const error = new ChallengeError('blocked');
    expect(error.name).toBe('ChallengeError');
    expect(error.message).toBe('blocked');
  });
});
