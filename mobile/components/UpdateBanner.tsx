import { useEffect, useState } from "react";
import { AppState, Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import Constants from "expo-constants";
import { useTranslation } from "react-i18next";
import { FONT } from "../constants/typography";
import { api } from "../services/api";
import { useWhatsNewStore } from "../store/useWhatsNewStore";
import { WHATS_NEW_SEEN_KEY } from "../constants/whatsNew";

// "Update available" and "Fi-Track was updated".
// Web: the page names its code bundle (index-<hash>.js); a different name in
// a fresh /index.html means a new deploy is out → Reload. After reloading into
// a new bundle, a short notice says it was updated (unless What's new opens
// for a new version anyway).
// Android app: the backend says the newest version in the Play Store
// (GET /app/version, APP_LATEST_VERSION) → open the Play Store.
const CHECK_MS = 30 * 60 * 1000;
const BUNDLE = /\/_expo\/static\/js\/web\/[\w.-]+\.js/;
const SEEN_BUNDLE = "fi-track-bundle";
const PLAY_PAGE = `market://details?id=${Constants.expoConfig?.android?.package ?? "com.flowcraftstudio.fi.track"}`;

const currentBundle = () =>
  Array.from(document.scripts).map((s) => s.src.match(BUNDLE)?.[0]).find(Boolean) ?? null;

// "1.10.0" > "1.9.2"
export function newer(latest: string, current: string): boolean {
  const a = latest.split(".").map(Number);
  const b = current.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

export default function UpdateBanner() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [available, setAvailable] = useState(false);
  const [updated, setUpdated] = useState(false);
  const seenVersion = useWhatsNewStore((s) => s.seenVersion);
  const hydrated = useWhatsNewStore((s) => s.hydrated);

  useEffect(() => {
    if (Platform.OS === "web") {
      const mine = currentBundle();
      if (!mine) return; // the dev server: no bundle names
      const before = localStorage.getItem(SEEN_BUNDLE);
      localStorage.setItem(SEEN_BUNDLE, mine);
      if (before && before !== mine) setUpdated(true);
      const check = () =>
        fetch("/index.html", { cache: "no-store" })
          .then((r) => r.text())
          .then((html) => {
            const live = html.match(BUNDLE)?.[0];
            if (live && live !== mine) setAvailable(true);
          })
          .catch(() => {}); // offline: next time
      const timer = setInterval(check, CHECK_MS);
      const sub = AppState.addEventListener("change", (s) => s === "active" && check());
      return () => {
        clearInterval(timer);
        sub.remove();
      };
    }
    if (Platform.OS === "android") {
      api
        .get<{ latest: string | null }>("/app/version")
        .then(({ latest }) => latest && setAvailable(newer(latest, Constants.expoConfig?.version ?? "0")))
        .catch(() => {});
    }
  }, []);

  // The updated notice fades after a few seconds.
  useEffect(() => {
    if (!updated) return;
    const timer = setTimeout(() => setUpdated(false), 5000);
    return () => clearTimeout(timer);
  }, [updated]);

  // A new version opens What's new instead.
  const showUpdated = updated && hydrated && seenVersion === WHATS_NEW_SEEN_KEY;
  if (!available && !showUpdated) return null;

  return (
    <View style={[styles.wrap, { top: insets.top + 8 }]} pointerEvents="box-none">
      {available ? (
        <Pressable
          style={styles.pill}
          onPress={() => (Platform.OS === "web" ? window.location.reload() : void Linking.openURL(PLAY_PAGE))}
        >
          <Ionicons name="arrow-down-circle-outline" size={18} color="#fff" />
          <Text style={styles.text}>{t("update.available")}</Text>
          <Text style={styles.action}>{Platform.OS === "web" ? t("update.reload") : t("update.update")}</Text>
          <Pressable hitSlop={8} onPress={() => setAvailable(false)} accessibilityLabel={t("common.close")}>
            <Ionicons name="close" size={16} color="#fff" />
          </Pressable>
        </Pressable>
      ) : (
        <View style={styles.pill}>
          <Ionicons name="checkmark-circle-outline" size={18} color="#fff" />
          <Text style={styles.text}>{t("update.done")}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 0, right: 0, alignItems: "center", paddingHorizontal: 16 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    maxWidth: 480,
    backgroundColor: "rgba(20,20,24,0.92)",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 20,
  },
  text: { color: "#fff", fontSize: FONT.small, flexShrink: 1 },
  action: { color: "#9DB4FF", fontSize: FONT.small, fontWeight: "700" },
});
