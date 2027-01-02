// Install only in the standalone simulator or its dedicated worker.
// The main process may opt in to the already validated loopback OTLP endpoint.
export function restrictFetch(endpoint?: string) {
  const allowed = endpoint ? new URL(endpoint) : undefined;
  if (allowed?.pathname === "/") allowed.pathname = "/v1/traces";
  const send = globalThis.fetch;
  globalThis.fetch = new Proxy(send, {
    apply(target, receiver, args: Parameters<typeof fetch>) {
      const [request, options] = args;
      if (
        !allowed ||
        String(request) !== allowed.href ||
        options?.method !== "POST" ||
        options.redirect !== "error"
      )
        return Promise.reject(new Error("Simulator network disabled"));
      return Reflect.apply(target, receiver, args);
    },
  });
}
