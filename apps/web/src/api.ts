export function getOrgId() {
  return localStorage.getItem("kataku_org") ?? "";
}
export function setOrgId(id: string) {
  localStorage.setItem("kataku_org", id);
}

export async function api<T = any>(path: string, opts: RequestInit = {}): Promise<T> {
  const headers = new Headers(opts.headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (!headers.has("X-Organization-Id") && getOrgId()) headers.set("X-Organization-Id", getOrgId());
  const res = await fetch(path, {
    credentials: "include",
    ...opts,
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed ${res.status}`);
  return data as T;
}
