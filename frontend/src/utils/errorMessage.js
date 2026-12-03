// errorMessage.js: turns a failed request into one plain sentence a person can act on.
// Pure (no React, no axios import), so the rules can be tested; `t` translates a catalog key.
//
//   server's own message (a 4xx like "Project name is required")     -> shown as is
//   server's generic "something went wrong" text, or a 5xx with none -> errors.server_generic
//   no response: the request timed out                                -> errors.timeout
//   no response: the server could not be reached                      -> errors.net_action
//   anything else                                                     -> the page's own fallback
//
// Never "Network Error" or "Request failed with status code 500".

// Wording older servers (and a few routes) still send for an unexpected failure.
const TECHNICAL = new Set([
  "internal server error",
  "something went wrong. please try again.",
  "something went wrong on our side. please try again. if it keeps happening, tell your system administrator.",
]);

export function describeApiError(error, fallback, t) {
  const response = error?.response;
  if (!response) {
    const code = String(error?.code || "");
    const message = String(error?.message || "");
    if (code === "ECONNABORTED" || code === "ETIMEDOUT" || /timeout|timed out/i.test(message)) return t("errors.timeout");
    if (error?.request || code === "ERR_NETWORK" || /network error/i.test(message)) return t("errors.net_action");
    return fallback;
  }

  const serverMessage = typeof response.data?.error === "string" ? response.data.error.trim() : "";
  const generic = !serverMessage || TECHNICAL.has(serverMessage.toLowerCase());
  if (response.status >= 500 && generic) return t("errors.server_generic");
  return serverMessage || fallback;
}
