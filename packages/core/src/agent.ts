/**
 * A readable name for the agent that wrote a note or comment. A client without a configured name
 * is attributed by its OAuth client ID, and a client that registers through a metadata document
 * uses that document's URL as its ID. Such a name is shown as the URL's host, which the client's
 * owner controls, rather than as a long address. Older writes stored the URL cut to
 * `LIMITS.agentNameLength` characters, which still names its host. Any other name is kept as is.
 */
export function agentLabel(name: string): string {
  const trimmed = name.trim();
  if (!/^https?:\/\//i.test(trimmed)) return name;
  try {
    const host = new URL(trimmed).hostname;
    return host || name;
  } catch {
    return name;
  }
}
