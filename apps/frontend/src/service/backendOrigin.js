/**
 * Resolves the backend origin automatically across:
 *   1. Explicit VITE_API_BASE_URL override
 *   2. Local Vite dev server (:3000 / :5173) -> local Express (:8000)
 *   3. Single-port Express (:8000) or HTTPS tunnel (Cloudflare / Tailscale) -> window.location.origin
 */
export function resolveBackendOrigin() {
  if (import.meta.env.VITE_API_BASE_URL) {
    return import.meta.env.VITE_API_BASE_URL;
  }
  const { protocol, hostname, port, origin } = window.location;
  if (port === "3000" || port === "5173") {
    return `${protocol}//${hostname}:8000`;
  }
  return origin;
}
