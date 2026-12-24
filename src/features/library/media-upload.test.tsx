// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MediaAssetGridClient } from '@/features/library/media-asset-grid-client';

const actions = vi.hoisted(() => ({
  requestMediaUpload: vi.fn(),
  finaliseMediaUpload: vi.fn(),
  discardMediaUpload: vi.fn(),
  autoNameAndTagMediaAsset: vi.fn(),
  loadMediaPage: vi.fn(),
}));
const resize = vi.hoisted(() => vi.fn());

vi.mock('@/app/(app)/library/actions', () => actions);
vi.mock('@/lib/library/client-derivatives', () => ({ generateImageDerivatives: resize }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/components/providers/auth-provider', () => ({ useAuth: () => null }));
vi.mock('@/components/providers/toast-provider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));
vi.mock('@/features/library/media-asset-editor', () => ({ MediaAssetEditor: () => null }));
vi.mock('@/features/library/media-replace-button', () => ({ MediaReplaceButton: () => null }));

/** A request the test finishes by hand, so progress can be seen part way. */
class FakeRequest {
  static sent: FakeRequest[] = [];
  static autoFinish = true;
  status = 200;
  url = '';
  body: FormData | null = null;
  upload: { onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = {
    onprogress: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  open(_method: string, url: string) {
    this.url = url;
  }
  send(body: FormData) {
    this.body = body;
    FakeRequest.sent.push(this);
    if (FakeRequest.autoFinish) queueMicrotask(() => this.onload?.());
  }
}

const variant = (name: string) => ({
  uploadUrl: `https://upload.test/${name}`,
  storagePath: `derived/new/${name}.jpg`,
  contentType: 'image/jpeg',
});
const names = ['square', 'story', 'landscape', 'thumb'];

const choose = (file: File) =>
  fireEvent.change(screen.getByLabelText('Upload images', { selector: 'input' }), { target: { files: [file] } });
const photo = () => new File(['x'], 'roast.jpg', { type: 'image/jpeg' });

beforeEach(() => {
  vi.clearAllMocks();
  FakeRequest.sent = [];
  FakeRequest.autoFinish = true;
  vi.stubGlobal('XMLHttpRequest', FakeRequest);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  resize.mockResolvedValue({ aspectClass: 'square', blobs: Object.fromEntries(names.map((n) => [n, new Blob([n])])) });
  actions.requestMediaUpload.mockResolvedValue({
    assetId: 'new',
    uploadUrl: 'https://upload.test/original',
    storagePath: 'brand/new/roast.jpg',
    derivativeUploadUrls: Object.fromEntries(names.map((n) => [n, variant(n)])),
    mediaType: 'image',
  });
  actions.finaliseMediaUpload.mockResolvedValue({
    id: 'new',
    fileName: 'roast.jpg',
    mediaType: 'image',
    tags: [],
    uploadedAt: '2026-12-01T10:00:00.000Z',
    processedStatus: 'ready',
    derivedVariants: {},
    storagePath: 'brand/new/roast.jpg',
  });
  actions.autoNameAndTagMediaAsset.mockResolvedValue(null);
  actions.discardMediaUpload.mockResolvedValue({ removed: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('uploading a picture', () => {
  it('refuses an iPhone HEIC photo before sending anything, even with no type reported', async () => {
    render(<MediaAssetGridClient assets={[]} availableTags={[]} />);

    choose(new File(['x'], 'IMG_1.HEIC', { type: '' }));

    expect(await screen.findByText(/iPhone HEIC pictures cannot be uploaded/)).toBeInTheDocument();
    expect(actions.requestMediaUpload).not.toHaveBeenCalled();
  });

  it('reports a failed resize as failed, saves nothing, and can try again', async () => {
    resize.mockRejectedValueOnce(new Error('canvas'));
    render(<MediaAssetGridClient assets={[]} availableTags={[]} />);

    choose(photo());

    expect(await screen.findByText(/could not resize this picture/)).toBeInTheDocument();
    expect(actions.finaliseMediaUpload).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(actions.finaliseMediaUpload).toHaveBeenCalled());
    const list = screen.getByRole('list', { name: 'Uploads' });
    await waitFor(() => expect(within(list).getByText('Ready')).toBeInTheDocument());
  });

  it('shows how much of the picture has been sent', async () => {
    FakeRequest.autoFinish = false;
    render(<MediaAssetGridClient assets={[]} availableTags={[]} />);

    choose(photo());
    await waitFor(() => expect(FakeRequest.sent).toHaveLength(1));
    FakeRequest.sent[0]!.upload.onprogress?.({ lengthComputable: true, loaded: 40, total: 100 });

    expect(await screen.findByText('Uploading 40%')).toBeInTheDocument();
    // Stored for a year, so the browser need not fetch it again.
    expect(FakeRequest.sent[0]!.body?.get('cacheControl')).toBe('31536000');
  });

  it('records the small picture', async () => {
    render(<MediaAssetGridClient assets={[]} availableTags={[]} />);

    choose(photo());

    await waitFor(() => expect(actions.finaliseMediaUpload).toHaveBeenCalled());
    expect(actions.finaliseMediaUpload.mock.calls[0]![0].derivedVariants).toHaveProperty('thumb');
  });

  it('removes the sent files when the picture cannot be saved', async () => {
    actions.finaliseMediaUpload.mockRejectedValue(new Error('database down'));
    render(<MediaAssetGridClient assets={[]} availableTags={[]} />);

    choose(photo());

    expect(await screen.findByText('That upload failed. Please try again.')).toBeInTheDocument();
    expect(actions.discardMediaUpload).toHaveBeenCalledWith({ assetId: 'new', storagePath: 'brand/new/roast.jpg' });
    expect(within(screen.getByRole('list', { name: 'Uploads' })).queryByText('Ready')).toBeNull();
  });

  const saved = {
    id: 'new',
    fileName: 'roast.jpg',
    mediaType: 'image',
    tags: [],
    uploadedAt: '2026-12-01T10:00:00.000Z',
    processedStatus: 'ready',
    derivedVariants: {},
    storagePath: 'brand/new/roast.jpg',
  };

  it('counts a save whose reply was lost as saved', async () => {
    actions.finaliseMediaUpload.mockRejectedValue(new Error('network'));
    actions.discardMediaUpload.mockResolvedValue({ removed: false, saved });
    render(<MediaAssetGridClient assets={[]} availableTags={[]} />);

    choose(photo());

    const list = await screen.findByRole('list', { name: 'Uploads' });
    await waitFor(() => expect(within(list).getByText('Ready')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it.each([
    ['cannot be asked', () => actions.discardMediaUpload.mockRejectedValueOnce(new Error('offline'))],
    ['cannot tell', () => actions.discardMediaUpload.mockResolvedValueOnce({ removed: false, unsure: true })],
  ])('asks about the earlier try before sending again, when the server %s', async (_name, lose) => {
    actions.finaliseMediaUpload.mockRejectedValue(new Error('network'));
    lose();
    render(<MediaAssetGridClient assets={[]} availableTags={[]} />);
    choose(photo());
    const again = await screen.findByRole('button', { name: 'Try again' });
    actions.discardMediaUpload.mockResolvedValue({ removed: false, saved });

    fireEvent.click(again);

    const list = screen.getByRole('list', { name: 'Uploads' });
    await waitFor(() => expect(within(list).getByText('Ready')).toBeInTheDocument());
    expect(actions.requestMediaUpload).toHaveBeenCalledTimes(1);
    expect(actions.discardMediaUpload).toHaveBeenLastCalledWith({ assetId: 'new', storagePath: 'brand/new/roast.jpg' });
  });

  it('sends nothing again while it still cannot find out', async () => {
    actions.finaliseMediaUpload.mockRejectedValue(new Error('network'));
    actions.discardMediaUpload.mockRejectedValue(new Error('offline'));
    render(<MediaAssetGridClient assets={[]} availableTags={[]} />);
    choose(photo());

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByText(/could not check whether this picture was saved/)).toBeInTheDocument();
    expect(actions.requestMediaUpload).toHaveBeenCalledTimes(1);
  });
});
