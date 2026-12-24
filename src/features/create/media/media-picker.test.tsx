// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MediaPicker } from './media-picker';

vi.mock('@/features/library/media-upload-panel', () => ({ MediaUploadPanel: () => null }));

afterEach(cleanup);

const items = ['first.jpg', 'second.jpg'].map((fileName, index) => ({
  id: `m${index}`,
  fileName,
  mediaType: 'image' as const,
  tags: [],
  uploadedAt: '2027-01-05T10:00:00Z',
  previewUrl: undefined,
}));

describe('chosen pictures', () => {
  const mount = () => {
    const onMediaChange = vi.fn();
    render(<MediaPicker accountId="a1" libraryItems={items as never} selectedMediaIds={['m0', 'm1']} onMediaChange={onMediaChange} />);
    return onMediaChange;
  };

  it('can be reordered with a press, without dragging', () => {
    const onMediaChange = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Move second.jpg earlier' }));
    expect(onMediaChange).toHaveBeenCalledWith(['m1', 'm0']);
    expect(screen.getByRole('button', { name: 'Move first.jpg earlier' })).toHaveProperty('disabled', true);
  });

  it('show the remove button without hovering', () => {
    mount();
    expect(screen.getByRole('button', { name: 'Remove first.jpg' }).className).not.toContain('opacity-0');
  });
});
