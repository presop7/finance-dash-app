import type { ComponentProps } from "react";
import type { Ionicons } from "@expo/vector-icons";

// The "What's new" sheet: shown once per device after an update (and from
// Settings → About), with the newest release on top and earlier ones to
// unfold below. For the next update: add a release at the top (version as in
// app.config.js) and its texts under whatsNew.items in every language.
type Item = { key: string; icon: ComponentProps<typeof Ionicons>["name"] };
export type Release = { version: string; date: string; new: Item[]; fixes: Item[] };

export const RELEASES: Release[] = [
  {
    version: "1.1.4",
    date: "2026-12-27",
    new: [
      { key: "autoTransactions", icon: "card-outline" },
      { key: "updateNotices", icon: "arrow-down-circle-outline" },
    ],
    fixes: [
      { key: "syncRetry", icon: "sync-outline" },
      { key: "signupLink", icon: "mail-outline" },
    ],
  },
  {
    version: "1.1.3",
    date: "2026-12-17",
    new: [
      { key: "books", icon: "albums-outline" },
      { key: "createWhileAdding", icon: "add-circle-outline" },
    ],
    fixes: [{ key: "loadingScreen", icon: "hourglass-outline" }],
  },
  {
    version: "1.1.2",
    date: "2026-11-08",
    new: [],
    fixes: [
      { key: "required", icon: "alert-circle-outline" },
      { key: "lastUsed", icon: "time-outline" },
      { key: "stuckSync", icon: "cloud-upload-outline" },
    ],
  },
  {
    version: "1.1.1",
    date: "2026-10-18",
    new: [
      { key: "freeToSpend", icon: "wallet-outline" },
      { key: "search", icon: "search-outline" },
      { key: "report", icon: "document-text-outline" },
      { key: "reorder", icon: "swap-vertical-outline" },
      { key: "progress", icon: "stats-chart-outline" },
      { key: "newFirst", icon: "sparkles-outline" },
    ],
    fixes: [
      { key: "instant", icon: "flash-outline" },
      { key: "sync", icon: "sync-outline" },
      { key: "online", icon: "wifi-outline" },
      { key: "reminders", icon: "notifications-outline" },
    ],
  },
];

export const WHATS_NEW_VERSION = RELEASES[0].version;
// What "seen" is recorded as. Bump the suffix (e.g. "-2") to show the sheet
// again to devices that already saw it, when items are added without a new
// version; on a new version make it just the version.
export const WHATS_NEW_SEEN_KEY = WHATS_NEW_VERSION;
