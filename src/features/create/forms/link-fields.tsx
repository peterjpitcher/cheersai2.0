'use client';

import type { UseFormReturn, FieldValues } from 'react-hook-form';

import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';

interface LinkFieldsProps {
  form: UseFormReturn<FieldValues>;
}

/**
 * The link a post carries, for every kind of post with a caption. Typing sets it
 * for Facebook and Instagram together; an imported event may arrive with one for
 * each, which stay as they are until the owner types here.
 */
export function LinkFields({ form }: LinkFieldsProps): React.JSX.Element {
  const { watch, setValue, formState: { errors } } = form;
  const links = watch('ctaLinks') as { facebook?: string; instagram?: string } | undefined;
  const link = links?.facebook ?? links?.instagram ?? '';
  const label = (watch('ctaLabel') as string | undefined) ?? '';
  const differs = Boolean(links?.facebook && links.instagram && links.facebook !== links.instagram);

  const setLink = (raw: string): void => {
    const url = raw.trim();
    // Facebook adds the address to the post; Instagram gets the "link in bio" line.
    setValue('ctaLinks', url ? { facebook: url, instagram: url } : undefined, { shouldValidate: true, shouldDirty: true });
  };

  return (
    <fieldset className="space-y-4">
      <legend className="text-sm font-medium text-foreground">Link</legend>
      <div className="space-y-1.5">
        <Label htmlFor="ctaLink">Link (optional)</Label>
        <Input
          id="ctaLink"
          type="url"
          inputMode="url"
          className="max-md:h-11 max-md:text-base"
          placeholder="https://your-booking-link.com"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          aria-invalid={!!errors.ctaLinks}
        />
        <p className="text-xs text-muted-foreground">
          {differs
            ? 'Your events system gave Facebook and Instagram their own links. Typing here replaces both.'
            : 'Added to your Facebook posts and used for your link-in-bio page.'}
        </p>
        {errors.ctaLinks && <p className="text-sm text-destructive">Enter a full web address, including https://.</p>}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="ctaLabel">Button text (optional)</Label>
        <Input
          id="ctaLabel"
          type="text"
          className="max-md:h-11 max-md:text-base"
          maxLength={40}
          value={label}
          disabled={!link}
          onChange={(e) => setValue('ctaLabel', e.target.value || undefined, { shouldValidate: true, shouldDirty: true })}
          aria-invalid={!!errors.ctaLabel}
        />
        <p className="text-xs text-muted-foreground">
          {link ? 'The words before the link, such as “Book a table”.' : 'Add a link first to choose its words.'}
        </p>
        {errors.ctaLabel && <p className="text-sm text-destructive">{String(errors.ctaLabel.message)}</p>}
      </div>
    </fieldset>
  );
}
