import { Platform } from "react-native";
import type { TFunction } from "i18next";
import { WEB_APP_URL } from "../constants/appLinks";
import { ApiError } from "../services/api";
import type { ApiBook } from "../services/financeApi";

// Personal shows in the app's language unless the owner renamed it.
export function bookName(book: Pick<ApiBook, "name" | "is_personal"> | undefined, t: TFunction): string {
  if (!book) return t("books.personal");
  return book.is_personal && book.name === "Personal" ? t("books.personal") : book.name;
}

// The colour a book shows in (its own, or the app's green for Personal).
export const bookColor = (book: Pick<ApiBook, "color"> | undefined, fallback: string): string => book?.color ?? fallback;

// The link an invite is sent as. On the web it points at this very site, so
// a link made on a test server opens there too; the phone apps use the web
// app until store links can open the app itself.
export function inviteLink(token: string): string {
  const base = Platform.OS === "web" && typeof window !== "undefined" ? window.location.origin : WEB_APP_URL;
  return `${base}/?join=${encodeURIComponent(token)}`;
}

// The token in a pasted invite link (or the bare token itself).
export function inviteToken(text: string): string | null {
  const trimmed = text.trim();
  const match = trimmed.match(/[?&]join=([^&#\s]+)/);
  if (match) return decodeURIComponent(match[1]);
  return /^[A-Za-z0-9_-]{20,}$/.test(trimmed) ? trimmed : null;
}

// What the server said, in the app's language when it's a known case.
export function bookError(err: unknown, t: TFunction): string {
  const code = err instanceof ApiError ? (err.body as { detail?: { code?: string } })?.detail?.code : undefined;
  if (code && t(`books.errors.${code}`, { defaultValue: "" })) return t(`books.errors.${code}`);
  return err instanceof Error ? err.message : t("common.somethingWrong");
}
