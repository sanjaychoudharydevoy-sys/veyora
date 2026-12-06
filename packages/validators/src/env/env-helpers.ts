const PLACEHOLDER_PATTERNS = [
  "replace_with_",
  "changeme",
  "your_",
  "<your",
  "placeholder",
  "example_secret",
  "dummy_",
  "fake_",
];

/**
 * Returns true if an environment variable value looks like an unreplaced template placeholder.
 */
export function isPlaceholderSecret(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return PLACEHOLDER_PATTERNS.some((pattern) => normalized.includes(pattern));
}

/**
 * Returns true if a URL points to a loopback address (localhost / 127.0.0.1).
 */
export function isLocalhostUrl(urlValue: string | undefined): boolean {
  if (!urlValue) return false;
  try {
    const parsed = new URL(urlValue);
    return parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}
