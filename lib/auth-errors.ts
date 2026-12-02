// Turns Supabase's raw error strings into something a person can act on.
//
// The browser surfaces infrastructure failures as bare strings like
// "Failed to fetch (abc123.supabase.co)" or "Load failed" (iOS Safari).
// Those leak the backend host name and tell the user nothing, so we map them
// to one plain sentence and keep the real message out of the UI.

const NETWORK_HINTS = [
  "failed to fetch",
  "fetch failed",
  "networkerror",
  "network request failed",
  "load failed",
  "network connection was lost",
  "the internet connection appears to be offline",
  "err_name_not_resolved",
  "err_internet_disconnected",
  "timeout",
];

export const OFFLINE_MESSAGE =
  "We can't reach MealRoute's servers right now. Check your connection and try again in a moment.";

export function friendlyAuthError(
  err: { message?: string } | string | null | undefined,
  fallback = "Something went wrong. Please try again.",
): string {
  const raw = (typeof err === "string" ? err : err?.message ?? "").trim();
  if (!raw) return fallback;

  const lower = raw.toLowerCase();
  if (lower.includes("supabase.co") || NETWORK_HINTS.some((hint) => lower.includes(hint))) {
    return OFFLINE_MESSAGE;
  }
  return raw;
}
