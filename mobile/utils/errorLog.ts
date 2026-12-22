// The app's error log. Errors that stop normal work (a change that couldn't
// sync for good, data that couldn't load) are saved on the device first — the
// failure is often the network itself — and sent to the backend with the next
// successful sync (POST /client-errors), where we read them in Supabase.
// Identical errors are merged into one entry with a count, so an error
// repeating in a loop stays one entry, while different errors each get theirs.
// Only the error text and what the app was doing are sent: never amounts,
// titles or notes.
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import { Platform } from "react-native";
import { api } from "../services/api";

type ErrorReport = { context: string; message: string; platform: string; app_version: string; count: number };

const KEY = "fi-track:error-reports";
// ponytail: oldest distinct errors are dropped past this; identical ones never add entries.
const MAX_ENTRIES = 50;

// One read-modify-write at a time, so a report can't overwrite another.
let chain: Promise<unknown> = Promise.resolve();
const serial = <T>(work: () => Promise<T>): Promise<T> => {
  const next = chain.then(work, work);
  chain = next.catch(() => {});
  return next;
};

const load = async (): Promise<ErrorReport[]> => JSON.parse((await AsyncStorage.getItem(KEY)) ?? "[]");

export function reportError(context: string, err: unknown): Promise<void> {
  const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
  const report = {
    context,
    message,
    platform: Platform.OS,
    app_version: Constants.expoConfig?.version ?? "unknown",
  };
  return serial(async () => {
    const reports = await load();
    const same = reports.find(
      (r) => r.context === report.context && r.message === report.message &&
        r.platform === report.platform && r.app_version === report.app_version,
    );
    if (same) same.count += 1;
    else reports.push({ ...report, count: 1 });
    await AsyncStorage.setItem(KEY, JSON.stringify(reports.slice(-MAX_ENTRIES)));
  }).catch(() => {});
}

// Sends what's saved; kept for the next try if it doesn't get through.
export function sendErrorReports(): Promise<void> {
  return serial(async () => {
    const reports = await load();
    if (!reports.length) return;
    await api.post("/client-errors", { errors: reports });
    await AsyncStorage.removeItem(KEY);
  }).catch(() => {});
}
