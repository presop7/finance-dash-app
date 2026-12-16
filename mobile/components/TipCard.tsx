import { ComponentProps, ReactNode, useEffect, useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { ColorsType, lightColors } from "../constants/colors";
import { useThemeColors, getThemedStyles } from "../hooks/useThemeColors";
import { useTranslation } from "react-i18next";
import { FONT } from "../constants/typography";

// One floating tip (see FloatingTips): icon, bold title + text, an optional
// action button, and ✕ to close it until the app is next opened.
// With a detail (why it matters) it's the big card instead.
type Props = {
  icon: ComponentProps<typeof Ionicons>["name"];
  title: string;
  text: ReactNode;
  detail?: string;
  action?: string;
  onAction?: () => void;
  onClose: () => void;
};

export default function TipCard(props: Props) {
  return props.detail ? <BigTipCard {...props} /> : <SmallTipCard {...props} />;
}

function SmallTipCard({ icon, title, text, action, onAction, onClose }: Props) {
  const Colors = useThemeColors();
  const { t } = useTranslation();
  const styles = getThemedStyles(createStyles, Colors);
  return (
    <View style={styles.tip}>
      <View style={styles.row}>
        <Ionicons name={icon} size={20} color={Colors.primary} />
        <Text style={styles.text}>
          <Text style={styles.bold}>{title} </Text>
          {text}
        </Text>
        <TouchableOpacity onPress={onClose} hitSlop={10} accessibilityLabel={t("common.close")}>
          <Ionicons name="close" size={18} color={Colors.textMuted} />
        </TouchableOpacity>
      </View>
      {/* Under the text, not beside it: beside it squeezed the text into a
          thin column on a phone. */}
      {action && onAction && (
        <TouchableOpacity style={styles.button} onPress={onAction} activeOpacity={0.8}>
          <Text style={styles.buttonText}>{action}</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

// Seconds before the big card's ✕ appears: long enough to read why, so it
// isn't closed by reflex.
const CLOSE_AFTER_MS = 2000;
// The brand's own colors in either theme (dark mode's hero gradient is
// see-through and muted): it's meant to stand out.
const NAVY = lightColors.heroGradientFrom;
const MINT = lightColors.heroIncome;

// The important one: brand gradient, mint accents, the reason spelled out,
// a full-width button, and the ✕ only after a moment.
function BigTipCard({ icon, title, text, detail, action, onAction, onClose }: Props) {
  const { t } = useTranslation();
  const [closable, setClosable] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setClosable(true), CLOSE_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <LinearGradient
      colors={[NAVY, lightColors.heroGradientTo]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={big.card}
    >
      <View style={big.header}>
        <View style={big.badge}>
          <Ionicons name={icon} size={22} color={NAVY} />
        </View>
        <Text style={big.text}>
          <Text style={big.title}>{title} </Text>
          {text}
        </Text>
        {/* Space kept while hidden, so nothing jumps when it appears. */}
        <TouchableOpacity
          onPress={onClose}
          disabled={!closable}
          hitSlop={10}
          accessibilityLabel={t("common.close")}
          style={{ opacity: closable ? 1 : 0 }}
        >
          <Ionicons name="close" size={20} color="#FFFFFF" />
        </TouchableOpacity>
      </View>
      <Text style={big.detail}>{detail}</Text>
      {action && onAction && (
        <TouchableOpacity style={big.button} onPress={onAction} activeOpacity={0.8}>
          <Text style={big.buttonText}>{action}</Text>
        </TouchableOpacity>
      )}
    </LinearGradient>
  );
}

const big = StyleSheet.create({
  card: {
    gap: 12,
    padding: 16,
    borderRadius: 18,
    borderWidth: 2,
    borderColor: MINT,
    shadowColor: "#000",
    shadowOpacity: 0.35,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 12,
  },
  header: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  badge: { width: 40, height: 40, borderRadius: 20, backgroundColor: MINT, alignItems: "center", justifyContent: "center" },
  text: { flex: 1, fontSize: FONT.body, lineHeight: 21, color: "#FFFFFF" },
  title: { fontSize: FONT.field, fontWeight: "800", color: MINT },
  detail: { fontSize: FONT.small, lineHeight: 19, color: "rgba(255,255,255,0.88)" },
  button: { backgroundColor: MINT, borderRadius: 10, paddingVertical: 12, alignItems: "center" },
  buttonText: { color: NAVY, fontSize: FONT.field, fontWeight: "700" },
});

function createStyles(Colors: ColorsType) {
  return StyleSheet.create({
    tip: {
      gap: 10,
      padding: 12,
      borderRadius: 14,
      backgroundColor: Colors.surface,
      borderWidth: 1,
      borderColor: Colors.primary,
      shadowColor: "#000",
      shadowOpacity: 0.25,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 4 },
      elevation: 8,
    },
    row: { flexDirection: "row", alignItems: "center", gap: 10 },
    text: { flex: 1, fontSize: FONT.small, lineHeight: 18, color: Colors.textSecondary },
    bold: { fontWeight: "700", color: Colors.textPrimary },
    button: {
      alignSelf: "flex-end",
      backgroundColor: Colors.primary,
      borderRadius: 8,
      paddingHorizontal: 14,
      paddingVertical: 8,
    },
    buttonText: { color: Colors.surface, fontSize: FONT.body, fontWeight: "600" },
  });
}
