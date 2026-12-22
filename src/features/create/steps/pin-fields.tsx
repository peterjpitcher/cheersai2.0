'use client';

import { Input } from '@/components/ui/input';
import type { PinterestPinDefaults } from '@/lib/connections/pinterest-pin-defaults';
import { PINTEREST_LIMITS, resolvePinLink } from '@/lib/publishing/pin';
import type { PlatformCopy } from '@/types/content';

export type PinFieldName = 'title' | 'link' | 'boardId' | 'altText';

interface PinFieldsProps {
  slotKey: string;
  copy: NonNullable<PlatformCopy['pinterest']>;
  postLink?: string;
  defaults: PinterestPinDefaults | null;
  disabled: boolean;
  onChange: (field: PinFieldName, value: string) => void;
}

/** What a pin needs besides its description: title, link, board and alt text. */
export function PinFields({ slotKey, copy, postLink, defaults, disabled, onChange }: PinFieldsProps): React.JSX.Element {
  const id = (field: PinFieldName): string => `pin-${field}-${slotKey}`;
  const boards = defaults?.boards ?? [];
  const fields: Array<{ field: PinFieldName; label: string; value: string; max: number }> = [
    { field: 'title', label: 'Pin title', value: copy.title ?? '', max: PINTEREST_LIMITS.title },
    {
      field: 'link',
      label: 'Destination link (https)',
      value: resolvePinLink(copy.link, postLink, defaults?.websiteUrl),
      max: PINTEREST_LIMITS.link,
    },
    { field: 'altText', label: 'Alt text (describes the image)', value: copy.altText ?? '', max: PINTEREST_LIMITS.altText },
  ];

  return (
    <div className="space-y-2">
      {fields.map(({ field, label, value, max }) => (
        <div key={field} className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground" htmlFor={id(field)}>
            {label}
          </label>
          <Input
            id={id(field)}
            value={value}
            maxLength={max}
            disabled={disabled}
            onChange={(event) => onChange(field, event.target.value)}
          />
        </div>
      ))}
      <div className="space-y-1">
        <label className="text-xs font-medium text-muted-foreground" htmlFor={id('boardId')}>
          Board
        </label>
        <select
          id={id('boardId')}
          className="flex h-9 w-full rounded-md border border-input bg-card px-2 text-sm disabled:opacity-60"
          value={copy.boardId || defaults?.defaultBoardId || ''}
          disabled={disabled || !boards.length}
          onChange={(event) => onChange('boardId', event.target.value)}
        >
          {boards.length ? null : <option value="">No board: connect Pinterest on the Connections page</option>}
          {boards.map((board) => (
            <option key={board.id} value={board.id}>
              {board.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
