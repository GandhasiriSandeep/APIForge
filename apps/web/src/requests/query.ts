export type Param = { key: string; value: string; enabled: boolean };

// Text is never encoded or decoded here: what you type in the URL is what the
// table shows, and {{variables}} stay readable.

function split(url: string) {
  const [, base = "", , query = "", hash = ""] = url.match(/^([^?#]*)(\?([^#]*))?(#.*)?$/s) ?? [];
  return { base, query, hash };
}

/** Rows for the URL's query string. Switched-off rows in `current` keep their place. */
export function readParams(url: string, current: Param[]): Param[] {
  const { query } = split(url);
  const params = query
    ? query.split("&").map((pair) => {
        const eq = pair.indexOf("=");
        return eq < 0
          ? { key: pair, value: "", enabled: true }
          : { key: pair.slice(0, eq), value: pair.slice(eq + 1), enabled: true };
      })
    : [];
  current.forEach((param, index) => {
    if (!param.enabled) params.splice(Math.min(index, params.length), 0, param);
  });
  return params;
}

/** The URL with its query string replaced by the enabled rows. */
export function applyParams(url: string, params: Param[]): string {
  const { base, hash } = split(url);
  const query = params
    .filter((p) => p.enabled && (p.key || p.value))
    .map((p) => (p.value ? `${p.key}=${p.value}` : p.key))
    .join("&");
  return base + (query && `?${query}`) + hash;
}
