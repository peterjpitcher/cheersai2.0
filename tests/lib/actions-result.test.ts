import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { actionFailure, runAction } from '@/lib/actions/result';
import { OwnerError } from '@/lib/errors/owner-message';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('an action that throws', () => {
  it('answers plain words, never the technical text', () => {
    expect(actionFailure(new Error('relation "x" does not exist'), 'save', 'Could not save.')).toEqual({ success: false, error: 'Could not save.' });
  });

  it('keeps a message written for owners, and says which input was refused', () => {
    expect(actionFailure(new OwnerError('Choose another picture.'), 'save', 'Could not save.').error).toBe('Choose another picture.');
    const refused = z.object({ name: z.string().min(1, 'Name is required') }).safeParse({ name: '' });
    expect(actionFailure(refused.error, 'save', 'Could not save.').error).toBe('Name is required');
  });

  it('does not report a refusal as a fault', () => {
    const errors = vi.spyOn(console, 'error');
    errors.mockClear();
    actionFailure(new OwnerError('Choose another picture.'), 'save', 'Could not save.');
    expect(errors).not.toHaveBeenCalled();
  });

  it('lets a sign-in redirect through', async () => {
    await expect(runAction('save', 'Could not save.', async () => redirect('/auth/login'))).rejects.toThrow('NEXT_REDIRECT');
  });
});
