import { describe, expect, it } from "vitest";
import { agentLabel } from "./agent.ts";

describe("agentLabel", () => {
  it("names a client whose ID is its metadata URL by that URL's host", () => {
    expect(
      agentLabel("https://nousresearch.github.io/hermes-agent/docs/oauth/client-metadata.json"),
    ).toBe("nousresearch.github.io");
  });

  it("reads the host from a URL that was cut short when it was stored", () => {
    // What a write stored before: the client ID cut to 60 characters.
    expect(agentLabel("https://nousresearch.github.io/hermes-agent/docs/oauth/clien")).toBe(
      "nousresearch.github.io",
    );
    expect(agentLabel("HTTPS://Coach.Example:8443")).toBe("coach.example");
  });

  it("keeps configured names, opaque client IDs and text that only looks like a URL", () => {
    expect(agentLabel("Coach")).toBe("Coach");
    expect(agentLabel("oauth-coach")).toBe("oauth-coach");
    expect(agentLabel("https://")).toBe("https://");
    expect(agentLabel("ftp://files.example/x")).toBe("ftp://files.example/x");
    expect(agentLabel("Coach https://example.com")).toBe("Coach https://example.com");
  });
});
