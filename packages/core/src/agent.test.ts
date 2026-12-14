import { describe, expect, it } from "vitest";
import { agentLabel } from "./agent.ts";

describe("agentLabel", () => {
  it("names a client whose ID is its metadata URL by that URL's host", () => {
    expect(
      agentLabel("https://nousresearch.github.io/hermes-agent/docs/oauth/client-metadata.json"),
    ).toBe("nousresearch.github.io");
    expect(agentLabel("HTTPS://Coach.Example:8443")).toBe("coach.example");
  });

  it("reads the host from a client ID that was cut to the name limit when it was stored", () => {
    expect(agentLabel("https://nousresearch.github.io/hermes-agent/docs/oauth/clien")).toBe(
      "nousresearch.github.io",
    );
  });

  it("marks a host that the cut may have ended in", () => {
    // The real host was app.anthropic.com.attacker.example; only its first 52 characters remain.
    const host = `${"x".repeat(34)}.app.anthropic.com`;
    expect(host).toHaveLength(52);
    expect(agentLabel(`https://${host}`)).toBe(`${host}…`);
    // A cut client ID with credentials before its host.
    const credentialed = `https://x:y@${"x".repeat(31)}.app.anthropic.co`;
    expect(credentialed).toHaveLength(60);
    expect(agentLabel(credentialed)).toBe(`${"x".repeat(31)}.app.anthropic.co…`);
    // A cut that dropped half of a character pair at its end is a character short.
    const short = `${"x".repeat(33)}.app.anthropic.com`;
    expect(agentLabel(`https://${short}`)).toBe(`${short}…`);
    expect(agentLabel("https://short.example")).toBe("short.example");
  });

  it("keeps configured names, opaque client IDs and text that only looks like a URL", () => {
    expect(agentLabel("Coach")).toBe("Coach");
    expect(agentLabel("oauth-coach")).toBe("oauth-coach");
    expect(agentLabel("https://")).toBe("https://");
    expect(agentLabel("ftp://files.example/x")).toBe("ftp://files.example/x");
    expect(agentLabel("Coach https://example.com")).toBe("Coach https://example.com");
  });
});
