import { expect, it } from "vitest";
import { mcpAccess } from "../src/sync/mcp-access.ts";

const SERVER = "https://sync.leve.example";
const answering = (status: number, body: unknown) => async (url: string) => {
  expect(url).toBe(`${SERVER}/.well-known/oauth-protected-resource/mcp`);
  return {
    ok: status >= 200 && status < 300,
    json: async () => (typeof body === "string" ? JSON.parse(body) : body),
  };
};

it("reads the connector URL and whether writes are offered from the server's discovery", async () => {
  expect(
    await mcpAccess(
      SERVER,
      answering(200, { resource: `${SERVER}/mcp`, scopes_supported: ["leve:read"] }),
    ),
  ).toEqual({ url: `${SERVER}/mcp`, writes: false });
  expect(
    await mcpAccess(
      SERVER,
      answering(200, { resource: `${SERVER}/mcp`, scopes_supported: ["leve:read", "leve:write"] }),
    ),
  ).toEqual({ url: `${SERVER}/mcp`, writes: true });
});

it("offers nothing when the server has MCP off or names an endpoint it can't vouch for", async () => {
  // MCP off: the Worker answers 404 there.
  expect(await mcpAccess(SERVER, answering(404, { error: "not_found" }))).toBeNull();
  expect(await mcpAccess(SERVER, answering(200, "<html>"))).toBeNull();
  expect(await mcpAccess(SERVER, answering(200, { scopes_supported: ["leve:read"] }))).toBeNull();
  expect(
    await mcpAccess(SERVER, answering(200, { resource: "https://evil.example/mcp" })),
  ).toBeNull();
  expect(
    await mcpAccess(SERVER, answering(200, { resource: "http://sync.leve.example/mcp" })),
  ).toBeNull();
});

it("rejects when the server can't be reached, so the app asks again later", async () => {
  await expect(
    mcpAccess(SERVER, async () => {
      throw new TypeError("Network request failed");
    }),
  ).rejects.toThrow("Network request failed");
});
