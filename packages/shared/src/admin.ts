export const ADMIN_EMAIL = "chris@openagents.com"

export const isAdminEmail = (email: string | null | undefined): boolean =>
  typeof email === "string" && email.trim().toLowerCase() === ADMIN_EMAIL

export const isAdminUiPath = (pathname: string): boolean =>
  pathname === "/ui" ||
  pathname.startsWith("/ui/") ||
  pathname === "/library" ||
  pathname.startsWith("/library/")
