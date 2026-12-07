// Browser: GET one of the app's JSON routes. App Bridge adds the session token to
// fetch() calls to the app's own URL, so the server can authenticate them.

export async function fetchJson(url, { signal } = {}) {
  let response;
  try {
    response = await fetch(url, { signal, headers: { Accept: "application/json" } });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    return { error: { code: "network", message: "No connection to the app. Check the internet connection and try again." } };
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (body && typeof body === "object") return body;
  return { error: { code: "http", message: `The app answered HTTP ${response.status}. Reload the page and try again.` } };
}
