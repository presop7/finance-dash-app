import { Pressable, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { ColorsType } from "../constants/colors";
import { FONT } from "../constants/typography";
import { getThemedStyles, useThemeColors } from "../hooks/useThemeColors";
import { useAutoTxStore } from "../store/useAutoTxStore";
import { currentLocale } from "../i18n";

// Dashboard: card payments waiting to be added (automatic transactions,
// detect mode, or a card not connected to a fund yet). Tapping one opens Add
// transaction filled in; × dismisses it. Cards seen without a fund ask to be
// connected. Shows nothing when there's nothing waiting.
export default function DetectedPaymentsCard() {
  const Colors = useThemeColors();
  const styles = getThemedStyles(createStyles, Colors);
  const { t } = useTranslation();
  const detected = useAutoTxStore((s) => s.detected);
  const mode = useAutoTxStore((s) => s.mode);
  const cards = useAutoTxStore((s) => s.cards);
  const unconnected = mode ? cards.filter((c) => !c.fund_category_id) : [];
  if (detected.length === 0 && unconnected.length === 0) return null;

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Ionicons name="card-outline" size={16} color={Colors.primary} />
        <Text style={styles.title}>{t("auto.detectedTitle")}</Text>
      </View>
      {unconnected.map((c) => (
        <TouchableOpacity
          key={c.id}
          style={styles.connect}
          onPress={() => useAutoTxStore.setState({ settingsOpen: true })}
          activeOpacity={0.7}
        >
          <Ionicons name="link-outline" size={16} color={Colors.warningText} />
          <Text style={styles.connectText}>{t("auto.connectCard", { card: c.label })}</Text>
          <Ionicons name="chevron-forward" size={14} color={Colors.warningText} />
        </TouchableOpacity>
      ))}
      {detected.map((d) => (
        <Pressable key={d.id} style={styles.row} onPress={() => useAutoTxStore.setState({ opening: d })}>
          <View style={styles.info}>
            <Text style={styles.merchant} numberOfLines={1}>{d.merchant}</Text>
            <Text style={styles.meta} numberOfLines={1}>
              {[d.card_label, new Date(d.occurred_at).toLocaleString(currentLocale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          </View>
          <Text style={styles.amount}>
            {d.amount ? `-${Number(d.amount).toFixed(2)}` : t("auto.noAmount")}
          </Text>
          <Text style={styles.add}>{t("auto.add")}</Text>
          <Pressable
            hitSlop={8}
            onPress={() => void useAutoTxStore.getState().dismiss(d.id).catch(() => useAutoTxStore.getState().load())}
            accessibilityLabel={t("auto.dismiss")}
          >
            <Ionicons name="close" size={18} color={Colors.textMuted} />
          </Pressable>
        </Pressable>
      ))}
    </View>
  );
}

function createStyles(Colors: ColorsType) {
  return StyleSheet.create({
    card: {
      marginHorizontal: 16,
      marginTop: 12,
      borderRadius: 14,
      borderWidth: 1.5,
      borderColor: Colors.warningText,
      backgroundColor: Colors.warningBg,
      padding: 12,
      gap: 6,
    },
    header: { flexDirection: "row", alignItems: "center", gap: 6 },
    title: { fontSize: FONT.body, fontWeight: "600", color: Colors.textPrimary },
    connect: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6 },
    connectText: { flex: 1, fontSize: FONT.small, fontWeight: "600", color: Colors.warningText },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      backgroundColor: Colors.surface,
      borderRadius: 10,
      paddingVertical: 8,
      paddingHorizontal: 10,
    },
    info: { flex: 1 },
    merchant: { fontSize: FONT.body, fontWeight: "500", color: Colors.textPrimary },
    meta: { fontSize: FONT.small, color: Colors.textMuted, marginTop: 2 },
    amount: { fontSize: FONT.body, fontWeight: "500", color: Colors.expense },
    add: { fontSize: FONT.small, fontWeight: "600", color: Colors.primary },
  });
}
