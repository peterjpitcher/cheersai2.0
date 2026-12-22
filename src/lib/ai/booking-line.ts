/**
 * The Instagram booking line names the event (tasks/SPEC-instagram-booking-line-names-event.md).
 *
 * Instagram posts cannot carry a link, so an event post ends "... through the link in our bio",
 * and the bio page lists every upcoming event. "Book a place for each person through the link in
 * our bio" leaves the reader to guess which listing the post meant; "Book Snowball Showdown
 * through the link in our bio" does not. The prompt asks for the name, and the tidy-up makes sure.
 */

/** Words that say what kind of event it is, not which one: "Snowball Showdown Cash Bingo" is "Snowball Showdown". */
const EVENT_TYPE_WORDS = new Set([
  "a",
  "and",
  "bingo",
  "cash",
  "christmas",
  "edition",
  "evening",
  "event",
  "festive",
  "halloween",
  "live",
  "music",
  "night",
  "of",
  "party",
  "quiz",
  "special",
  "tasting",
  "the",
  "xmas",
]);

/** Generic lines with nothing worth keeping, replaced outright rather than prefixed. */
const GENERIC_LINE = /^(?:link in (?:our |the )?bio(?: to book)?|details in (?:our |the )?bio)[.!]?$/i;

/** Lower case, "&" read as "and", punctuation and apostrophes dropped: for comparing names only. */
function comparable(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['\u2018\u2019]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function hasDistinctiveWord(words: readonly string[]): boolean {
  return words.some((word) => !EVENT_TYPE_WORDS.has(word));
}

/**
 * The forms of an event's name a booking line may use: the whole name, each part either side of
 * a colon, and each of those without its trailing event-type words. A part made only of such
 * words ("Festive Music Bingo" is fine, "Quiz Night" is not) does not identify the event.
 */
function nameForms(eventName: string): string[] {
  const forms = new Set<string>();
  const whole = comparable(eventName);
  if (whole) forms.add(whole);
  for (const part of [eventName, ...eventName.split(":")]) {
    const words = comparable(part).split(" ").filter(Boolean);
    if (!hasDistinctiveWord(words)) continue;
    let end = words.length;
    while (end > 0 && EVENT_TYPE_WORDS.has(words[end - 1])) end -= 1;
    for (const kept of [words, words.slice(0, end)]) {
      forms.add(kept.join(" "));
      // "Book House of Horrors" names "The House of Horrors Halloween Party" too.
      if (kept[0] === "the" && kept.length > 1) forms.add(kept.slice(1).join(" "));
    }
  }
  return [...forms];
}

/** Whether a booking line says which event it is for. */
export function bookingLineNamesEvent(line: string, eventName: string): boolean {
  const text = ` ${comparable(line)} `;
  return nameForms(eventName).some((form) => text.includes(` ${form} `));
}

/** A part of a name that urges rather than names, as in "Enter If You Dare: The House of Horrors". */
const TAGLINE_START = /^(?:enter|join|come|step|get|grab|discover|celebrate|experience|dare)\b/i;

/**
 * The event's name as a booking line says it: the first part either side of a colon that
 * identifies the event and is not a tagline ("Sleigh My Name" for "Sleigh My Name: Festive Music
 * Bingo", "The House of Horrors Halloween Party" for "Enter If You Dare: The House of Horrors
 * Halloween Party"), otherwise the whole name.
 */
export function bookingName(eventName: string): string {
  const whole = eventName.trim();
  if (!whole.includes(":")) return whole;
  const parts = whole
    .split(":")
    .map((piece) => piece.trim())
    .filter((piece) => hasDistinctiveWord(comparable(piece).split(" ").filter(Boolean)));
  return parts.find((piece) => !TAGLINE_START.test(piece)) ?? parts[0] ?? whole;
}

/** "Book a place..." reads on after "For <name>, "; a word with more capitals keeps them. */
function lowerFirstWord(line: string): string {
  return /^[A-Z][a-z]+\b/.test(line) ? `${line[0].toLowerCase()}${line.slice(1)}` : line;
}

/** " through the link in our bio", where the line says how to get there. */
const LINK_ROUTE = /\s+(?:through|via|using|from)\s+(?:the|our)?\s*link in (?:our |the )?bio/i;
const BOOKING_LINK = /link in (?:our |the )?bio/i;

/**
 * The line with the name where a person would put it, keeping the model's wording (often how
 * booking works): "Book a place for each person at <name> through the link in our bio.", "Book
 * <name> via the link in bio.", "Use the link in bio to book a place for each person at <name>."
 * Null when the line does not say what to book.
 */
function placeName(line: string, name: string): string | null {
  const route = LINK_ROUTE.exec(line);
  if (route) {
    const before = line.slice(0, route.index);
    const after = line.slice(route.index);
    if (/^book$/i.test(before.trim())) return `${before.trim()} ${name}${after}`;
    if (!/\bbook/i.test(before)) return null;
    if (/\battending$/i.test(before)) return `${before} ${name}${after}`;
    return `${before} ${/\sat\s/i.test(before) ? "for" : "at"} ${name}${after}`;
  }
  const sentences = line.match(/[^.!?]+[.!?]*\s*/g) ?? [line];
  const index = sentences.findIndex((sentence) => BOOKING_LINK.test(sentence) && /\bbook/i.test(sentence));
  if (index < 0) return null;
  const [, words, ending] = /^(.*?)([.!?]*\s*)$/.exec(sentences[index]) ?? [];
  if (!words) return null;
  const joined = /\battending$/i.test(words) ? `${words} ${name}` : `${words} ${/\sat\s/i.test(words) ? "for" : "at"} ${name}`;
  return [...sentences.slice(0, index), `${joined}${ending}`, ...sentences.slice(index + 1)].join("");
}

/**
 * The line to publish: kept as written when it names the event; otherwise the name goes where
 * the line says what to book, or, when it does not, in front ("For <name>, ...").
 *
 * A general business (not a hospitality venue) is not assumed to take bookings: the line only
 * says "Book" when the model's own line did, which the prompt allows only if the brief does.
 */
export function nameEventInBookingLine(
  line: string | null | undefined,
  eventName: string,
  options: { generalBusiness?: boolean } = {},
): string {
  const name = bookingName(eventName);
  const trimmed = line?.trim() ?? "";
  if (!trimmed || GENERIC_LINE.test(trimmed)) {
    return options.generalBusiness && !/\bbook/i.test(trimmed)
      ? `Find out more about ${name} through the link in our bio.`
      : `Book ${name} through the link in our bio.`;
  }
  if (bookingLineNamesEvent(trimmed, eventName)) return trimmed;
  // Placing the name "at" or "for" reads a venue booking into the line, so a general business
  // takes it in front instead.
  if (options.generalBusiness) return `For ${name}, ${lowerFirstWord(trimmed)}`;
  return placeName(trimmed, name) ?? `For ${name}, ${lowerFirstWord(trimmed)}`;
}
