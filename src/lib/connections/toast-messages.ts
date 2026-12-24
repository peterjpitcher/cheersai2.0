/**
 * Everything the Connections toast can say. A redirect carries one of these
 * codes, and the page shows the matching words, so the address can never choose
 * them. Constants only: safe in the browser.
 */
import { GOOGLE_CONNECT_MESSAGES, GOOGLE_SAVE_RACED_MESSAGE } from "@/lib/connections/google-messages";
import { LINKEDIN_CONNECT_MESSAGES } from "@/lib/connections/linkedin-messages";
import {
  CONNECT_FINISH_MESSAGES,
  CONNECT_MESSAGES,
  CONNECT_NOTICES,
  CONNECTION_SAVE_MESSAGES,
} from "@/lib/connections/messages";
import { PAGE_SELECTION_MESSAGES } from "@/lib/connections/page-selection";
import { PINTEREST_CONNECT_MESSAGES, PINTEREST_SAVE_RACED_MESSAGE } from "@/lib/connections/pinterest-messages";

const GROUPS: Record<string, Readonly<Record<string, string>>> = {
  connect: CONNECT_MESSAGES,
  finish: CONNECT_FINISH_MESSAGES,
  notice: CONNECT_NOTICES,
  save: CONNECTION_SAVE_MESSAGES,
  page: PAGE_SELECTION_MESSAGES,
  google: { ...GOOGLE_CONNECT_MESSAGES, saveRaced: GOOGLE_SAVE_RACED_MESSAGE },
  linkedin: LINKEDIN_CONNECT_MESSAGES,
  pinterest: { ...PINTEREST_CONNECT_MESSAGES, saveRaced: PINTEREST_SAVE_RACED_MESSAGE },
};

const MESSAGES = new Map<string, string>(
  Object.entries(GROUPS).flatMap(([group, messages]) =>
    Object.entries(messages).map(([name, text]): [string, string] => [`${group}.${name}`, text]),
  ),
);

/** The code for a message. Words that are not listed read as "could not finish". */
export function toastCodeFor(message: string): string {
  for (const [code, text] of MESSAGES) {
    if (text === message) return code;
  }
  return "connect.finishFailed";
}

export function toastMessageFor(code: string | null): string | undefined {
  return code ? MESSAGES.get(code) : undefined;
}
