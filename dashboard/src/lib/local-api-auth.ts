let localApiAuthToken: string | null = null;

export function clearLocalApiAuthToken(): void {
  localApiAuthToken = null;
}

async function getLocalApiAuthToken(): Promise<string> {
  if (localApiAuthToken) return localApiAuthToken;

  const res = await fetch("/api/local-auth", {
    redirect: "error",
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Local auth request failed with HTTP ${res.status}`);
  }
  const data = (await res.json().catch(() => null)) as { token?: string } | null;
  const token = typeof data?.token === "string" ? data.token.trim() : "";
  if (!token) {
    throw new Error("Local auth token missing from response");
  }
  localApiAuthToken = token;
  return token;
}

// Only retry after the service explicitly rejects the old token. A lost
// response to a successful import or scan is never replayed.
export async function requestLocalApi(path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  if (!/^\/(?:api\/(?:local-usage|scan-roots|local-models)|functions\/tokentracker-local-sync)(?:\?|$)/.test(path)) {
    throw new Error("Unknown local API path");
  }
  const encoded = body === undefined ? undefined : JSON.stringify(body);
  const send = async () => fetch(path, {
    method: body === undefined ? "GET" : "POST",
    cache: "no-store",
    redirect: "error",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "x-tokentracker-local-auth": await getLocalApiAuthToken(),
    },
    body: encoded,
    signal,
  });
  const response = await send();
  if (response.status !== 401) return response;
  clearLocalApiAuthToken();
  return send();
}
