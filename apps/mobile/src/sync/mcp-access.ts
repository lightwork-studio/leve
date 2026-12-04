/** What the sync server says about its MCP endpoint, for people connecting an assistant. */
export interface McpAccess {
  /** The URL to add in an MCP client: the resource its access tokens are issued for. */
  url: string;
  /** Whether the server lets approved clients change data as well as read it. */
  writes: boolean;
}

type Fetch = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * Reads the server's OAuth protected-resource metadata for `/mcp`, which it publishes only while
 * MCP is on. Resolves to null when the server answers without offering MCP, or names an endpoint
 * on another origin or without HTTPS (the app would then show a URL it can't vouch for). Throws
 * when there was no answer, so the caller can ask again later.
 */
export async function mcpAccess(
  server: string,
  fetchFn: Fetch = (url) => fetch(url, { headers: { accept: "application/json" } }),
): Promise<McpAccess | null> {
  const response = await fetchFn(`${server}/.well-known/oauth-protected-resource/mcp`);
  if (!response.ok) return null;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  const { resource, scopes_supported: scopes } = (body ?? {}) as {
    resource?: unknown;
    scopes_supported?: unknown;
  };
  if (typeof resource !== "string") return null;
  let url: URL;
  let base: URL;
  try {
    url = new URL(resource);
    base = new URL(server);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.origin !== base.origin) return null;
  return { url: resource, writes: Array.isArray(scopes) && scopes.includes("leve:write") };
}
