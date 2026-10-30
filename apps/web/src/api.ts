export function getOrgId() {
  return localStorage.getItem("kataku_org") ?? "";
}
export function setOrgId(id: string) {
  localStorage.setItem("kataku_org", id);
}

export async function api<T = any>(path: string, opts: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(getOrgId() ? { "X-Organization-Id": getOrgId() } : {}),
      ...(opts.headers ?? {}),
    },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed ${res.status}`);
  return data as T;
}
