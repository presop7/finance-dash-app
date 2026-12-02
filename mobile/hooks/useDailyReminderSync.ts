import { useEffect, useRef } from "react";
import { useFinanceStore } from "../store/useFinanceStore";
import {
  scheduleDailyReminder,
  cancelDailyReminder,
  scheduleMonthlyReport,
  cancelMonthlyReport,
} from "../utils/notifications";
import i18n from "../i18n";

// Keeps the OS-scheduled daily reminder notifications in sync with the
// "dailyReminder" alert rules — re-syncs whenever alertRules changes (add,
// edit, toggle, delete), not just once on mount, so e.g. changing the time
// or turning a reminder off takes effect immediately rather than needing an
// app restart.
export function useDailyReminderSync() {
  const alertRules = useFinanceStore((s) => s.alertRules);
  // Every book's reminders count, not only the open one's (the store's bookCache).
  const bookCache = useFinanceStore((s) => s.bookCache);
  // Notifications turned off in Settings: every reminder is cancelled (on
  // the web that also tells the server to stop pushing them).
  const notificationsEnabled = useFinanceStore((s) => s.notificationsEnabled);
  // Rules that disappear entirely (deleted, or switched away from
  // "dailyReminder") wouldn't otherwise get their OS-scheduled notification
  // cancelled — they just wouldn't show up in the next pass. Tracking the
  // last-synced id set is what catches that case.
  const syncedIdsRef = useRef(new Set<string>());

  useEffect(() => {
    const everyBook = [alertRules, ...Object.values(bookCache).map((b) => b.alertRules ?? [])].flat();
    const reminders = everyBook.filter((r) => r.type === "dailyReminder");
    const currentIds = new Set(reminders.map((r) => r.id));

    for (const staleId of syncedIdsRef.current) {
      if (!currentIds.has(staleId)) cancelDailyReminder(staleId);
    }

    for (const rule of reminders) {
      if (notificationsEnabled && rule.enabled && rule.hour !== undefined && rule.minute !== undefined) {
        scheduleDailyReminder(
          rule.id,
          rule.hour,
          rule.minute,
          i18n.t("alerts.dailyTitle"),
          i18n.t("alerts.dailyBody"),
        );
      } else {
        cancelDailyReminder(rule.id);
      }
    }

    syncedIdsRef.current = currentIds;

    // The monthly report notification follows the notifications switch.
    if (notificationsEnabled) scheduleMonthlyReport(i18n.t("report.notifyTitle"), i18n.t("report.notifyBody"));
    else cancelMonthlyReport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alertRules, bookCache, notificationsEnabled]);
}
