import { describe, expect, it } from 'vitest';
import { maskEmails } from '../services/diagnostics';

describe('maskEmails', () => {
  it('masks the account email', () => {
    expect(maskEmails('Hello me@gym.com', 'me@gym.com')).toBe('Hello <email>');
  });

  it('masks any other email address', () => {
    expect(maskEmails('contact: coach.ana+box@crossfit.es', '')).toBe(
      'contact: <email>'
    );
  });

  it('leaves text without emails alone', () => {
    expect(maskEmails('Book 18:30', 'me@gym.com')).toBe('Book 18:30');
  });
});
