/** One row of the Trash and Drafts lists: picture, what it is, and its buttons. */
export function SavedPostRow({
  imageUrl,
  title,
  details,
  children,
}: {
  imageUrl: string | null;
  title: string;
  details: Array<string | null>;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <li className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        {imageUrl ? (
          // A short-lived signed link, so next/image has nothing to cache.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={imageUrl} alt="" loading="lazy" className="size-16 shrink-0 rounded-md object-cover" />
        ) : (
          <div
            className="flex size-16 shrink-0 items-center justify-center rounded-md text-center text-[11px]"
            style={{ backgroundColor: 'var(--c-paper-2)', color: 'var(--c-ink-3)' }}
          >
            No picture
          </div>
        )}
        <div className="min-w-0">
          <p className="break-words text-[14px] font-medium" style={{ color: 'var(--c-ink)' }}>
            {title}
          </p>
          {details.filter(Boolean).map((detail) => (
            <p key={detail} className="text-[13px]" style={{ color: 'var(--c-ink-3)' }}>
              {detail}
            </p>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>
    </li>
  );
}
