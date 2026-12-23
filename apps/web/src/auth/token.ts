const KEY = "apiforge.token";

/**
 * Returns the saved token. If SSO has just sent us back with `#token=...`, that
 * one is saved first and removed from the address bar and the browser history.
 */
export function loadToken(): string | null {
  const returned = new URLSearchParams(window.location.hash.slice(1)).get("token");
  if (returned) {
    saveToken(returned);
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
  return sessionStorage.getItem(KEY);
}

export function saveToken(token: string | null) {
  if (token) sessionStorage.setItem(KEY, token);
  else sessionStorage.removeItem(KEY);
}

export function ssoLoginHref(loginUrl: string): string {
  const url = new URL(loginUrl);
  url.searchParams.set("redirect_uri", window.location.origin + window.location.pathname);
  return url.toString();
}
