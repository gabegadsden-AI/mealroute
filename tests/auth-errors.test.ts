import { describe, it, expect } from "vitest";
import { friendlyAuthError, OFFLINE_MESSAGE } from "../lib/auth-errors";

describe("friendlyAuthError", () => {
  it("hides backend host names and network failures behind one plain sentence", () => {
    expect(friendlyAuthError({ message: "Failed to fetch (hvkcyicugcawirbqmyfd.supabase.co)" })).toBe(OFFLINE_MESSAGE);
    expect(friendlyAuthError({ message: "Load failed" })).toBe(OFFLINE_MESSAGE);
    expect(friendlyAuthError({ message: "TypeError: NetworkError when attempting to fetch resource." })).toBe(OFFLINE_MESSAGE);
    expect(friendlyAuthError({ message: "fetch failed" })).toBe(OFFLINE_MESSAGE);
  });

  it("never leaks the supabase host even for an unknown error shape", () => {
    const out = friendlyAuthError({ message: "boom hvkcyicugcawirbqmyfd.supabase.co" });
    expect(out).toBe(OFFLINE_MESSAGE);
    expect(out).not.toContain("supabase");
  });

  it("passes through real account errors the user can act on", () => {
    expect(friendlyAuthError({ message: "Invalid login credentials" })).toBe("Invalid login credentials");
  });

  it("falls back when there is no message", () => {
    expect(friendlyAuthError(null, "Custom fallback")).toBe("Custom fallback");
    expect(friendlyAuthError({ message: "   " }, "Custom fallback")).toBe("Custom fallback");
    expect(friendlyAuthError(undefined)).toBe("Something went wrong. Please try again.");
  });
});
