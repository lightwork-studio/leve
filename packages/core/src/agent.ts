import { LIMITS } from "./workout.ts";

/**
 * A readable name for the agent that wrote a note or comment, for display only. A client without
 * a configured name is attributed by its OAuth client ID, cut to `LIMITS.agentNameLength`, and a
 * client that registers through a metadata document uses that document's URL as its ID. Such a
 * name is shown as the URL's host. When the cut may have ended inside the host, the host is marked
 * as incomplete. Any other name is kept as is.
 */
export function agentLabel(name: string): string {
  const trimmed = name.trim();
  const scheme = /^https?:\/\//i.exec(trimmed);
  if (!scheme) return name;
  let host: string;
  try {
    host = new URL(trimmed).hostname;
  } catch {
    return name;
  }
  if (!host) return name;
  // A stored cut can be one character short: it never ends in half of a character pair.
  const cut =
    name.length >= LIMITS.agentNameLength - 1 && !/[/?#\\]/.test(trimmed.slice(scheme[0].length));
  return cut ? `${host}…` : host;
}
