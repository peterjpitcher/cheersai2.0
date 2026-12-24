import { redirect } from 'next/navigation';

/** The link in bio page is edited in Settings. Old bookmarks land on that section. */
export default function LinkInBioPage(): never {
  redirect('/settings#link-in-bio');
}
