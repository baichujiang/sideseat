// Match reads and writes to the login that rendered this workspace. The row id
// is a precondition only. The server independently checks the HttpOnly cookie.
export function bindRenderedWebSession(headers: Headers, path: string, method: string) {
  if (typeof document === "undefined" || !path.startsWith("/api/") ||
      !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method.toUpperCase())) return;
  const workspace = document.querySelector("[data-sideseat-session]");
  if (workspace) headers.set("X-SideSeat-Page-Session", workspace.getAttribute("data-sideseat-session") ?? "");
}
