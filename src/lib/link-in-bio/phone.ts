/**
 * Phone numbers as the dialler and WhatsApp need them (+44...). Venues are in
 * the UK, so a number starting 0 is read as a UK number. Anything that is not a
 * whole UK or +international number gives null: guessing makes a wrong link.
 */

export const PHONE_HELP = 'Start a UK number with 0, or use + and the country code.';

export function toInternationalPhone(raw: string | null | undefined): string | null {
  const cleaned = (raw ?? '').replace(/\(0\)/g, '').replace(/[^0-9+]/g, '');
  const digits = cleaned.replace(/\+/g, '');

  let full: string;
  if (cleaned.startsWith('+')) full = digits;
  else if (digits.startsWith('00')) full = digits.slice(2);
  else if (digits.startsWith('0')) full = `44${digits.slice(1)}`;
  else if (digits.startsWith('44') && digits.length >= 11) full = digits;
  else return null;

  // A UK number has 9 or 10 digits after 44; others follow the E.164 lengths.
  const valid = full.startsWith('44') ? /^44[1-9]\d{8,9}$/ : /^[1-9]\d{7,14}$/;
  return valid.test(full) ? `+${full}` : null;
}
