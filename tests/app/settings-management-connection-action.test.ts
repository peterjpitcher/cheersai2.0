import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.fn();
const save = vi.fn();
const getConfig = vi.fn();
const recordTest = vi.fn();

vi.mock('@/lib/auth/server', () => ({ requireAuthContext: () => auth() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/management-app/data', () => ({
  getManagementConnectionConfig: () => getConfig(),
  saveManagementConnection: (input: unknown) => save(input),
  updateManagementConnectionTestResult: (input: unknown) => recordTest(input),
  MANAGEMENT_CONNECTION_SCHEMA_MISSING_MESSAGE: 'missing',
  ManagementConnectionInputError: class extends Error {},
}));

import { testManagementConnectionSettings, updateManagementConnectionSettings } from '@/app/(app)/settings/actions';
import { MANAGEMENT_KEY_DECRYPT_MESSAGE, ManagementKeyDecryptError } from '@/lib/management-app/stored-key';

describe('management connection actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.mockResolvedValue({ role: 'member', accountId: 'a1' });
  });

  it('tells the owner when the stored key cannot be decrypted', async () => {
    auth.mockResolvedValue({ role: 'owner', accountId: 'a1' });
    getConfig.mockRejectedValue(new ManagementKeyDecryptError());

    expect(await testManagementConnectionSettings()).toEqual({ ok: false, message: MANAGEMENT_KEY_DECRYPT_MESSAGE });
  });

  it('refuses a member who saves or tests, doing nothing', async () => {
    const saved = await updateManagementConnectionSettings({
      baseUrl: 'https://management.orangejelly.co.uk',
      apiKey: '',
      enabled: true,
    });
    const tested = await testManagementConnectionSettings();

    expect(saved).toMatchObject({ ok: false, message: expect.stringContaining('owner') });
    expect(tested).toMatchObject({ ok: false, message: expect.stringContaining('owner') });
    expect(save).not.toHaveBeenCalled();
    expect(getConfig).not.toHaveBeenCalled();
    expect(recordTest).not.toHaveBeenCalled();
  });
});
