// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const getProfileWithTiles = vi.fn();
const saveProfile = vi.fn();
const useAutoSave = vi.fn(() => ({ saveState: 'idle', lastSavedAt: null }));

vi.mock('@/app/actions/link-in-bio', () => ({
  getProfileWithTiles: () => getProfileWithTiles(),
  saveProfile: (data: unknown) => saveProfile(data),
  checkSlugAvailability: vi.fn(async () => ({ available: true })),
  publishPage: vi.fn(),
  unpublishPage: vi.fn(),
  saveTile: vi.fn(),
  deleteTile: vi.fn(),
  reorderTiles: vi.fn(),
}));
vi.mock('./hooks/use-auto-save', () => ({ useAutoSave: () => useAutoSave() }));
vi.mock('./phone-preview', () => ({ PhonePreview: () => null }));
vi.mock('./profile-form', () => ({ ProfileForm: () => <p>profile form</p> }));

const { LinkInBioEditor } = await import('./link-in-bio-editor');

afterEach(() => cleanup());

describe('link page editor when the page cannot be read', () => {
  it('says so, shows no form and saves nothing, then opens once a retry reads it', async () => {
    getProfileWithTiles.mockResolvedValueOnce({ error: 'Your page could not be loaded.' });
    getProfileWithTiles.mockResolvedValue({ data: { profile: null, tiles: [] } });

    render(
      <QueryClientProvider client={new QueryClient()}>
        <LinkInBioEditor />
      </QueryClientProvider>,
    );

    await screen.findByRole('alert');
    expect(screen.queryByText('profile form')).toBeNull();
    expect(useAutoSave).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByText('profile form')).toBeTruthy());
    expect(saveProfile).not.toHaveBeenCalled();
  });
});
