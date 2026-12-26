import { isIP } from "node:net";

// Only a trusted, server-configured endpoint is used. Secrets can live in its
// path or query; the URL itself must never appear in application logs.
export function plusAlertUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash) return null;
    const host = url.hostname.replace(/\.$/, "");
    if (!host.includes(".") || host.includes(":") || isIP(host) ||
        /(?:^|\.)(?:localhost|local|internal|localdomain|test|invalid|example|example\.(?:net|com|org))$/i.test(host)) return null;
    return url.toString();
  } catch {
    return null;
  }
}
