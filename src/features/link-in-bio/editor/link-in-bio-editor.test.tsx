import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type SaveFn = (data: unknown) => Promise<void>;

const saveProfile = vi.fn();
let autoSave: SaveFn | undefined;

vi.mock('@/app/actions/link-in-bio', () => ({
  saveProfile: (data: unknown) => saveProfile(data),
  publishPage: vi.fn(),
  unpublishPage: vi.fn(),
  saveTile: vi.fn(),
  deleteTile: vi.fn(),
  reorderTiles: vi.fn(),
}));
vi.mock('./hooks/use-auto-save', () => ({
  useAutoSave: (_data: unknown, saveFn: SaveFn) => {
    autoSave = saveFn;
    return { saveState: 'idle', lastSavedAt: null };
  },
}));
vi.mock('./hooks/use-link-in-bio-editor', () => ({
  useLinkInBioEditor: () => ({ profile: null, tiles: [], isLoading: false, hasData: true, retry: vi.fn() }),
}));

const { LinkInBioEditor } = await import('./link-in-bio-editor');

describe('link page auto-save', () => {
  beforeEach(() => {
    saveProfile.mockReset();
    autoSave = undefined;
    renderToStaticMarkup(<LinkInBioEditor />);
  });

  it('fails when the save is refused, so the editor never says "Saved"', async () => {
    saveProfile.mockResolvedValue({ error: 'Check the menu link and try again.' });
    await expect(autoSave?.({ slug: 'my-page' })).rejects.toThrow('Check the menu link and try again.');
  });

  it('succeeds when the save goes through', async () => {
    saveProfile.mockResolvedValue({ success: true });
    await expect(autoSave?.({ slug: 'my-page' })).resolves.toBeUndefined();
    expect(saveProfile).toHaveBeenCalledWith({ slug: 'my-page' });
  });
});
