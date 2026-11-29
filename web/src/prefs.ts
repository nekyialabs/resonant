// Small choices this browser remembers (which machine is shown, the side panel's tab), in localStorage.
// A private window can refuse storage: then a choice lasts for this visit only.

export function readPref(key: string, fallback: string) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // private window: keep it for this visit only
  }
}
