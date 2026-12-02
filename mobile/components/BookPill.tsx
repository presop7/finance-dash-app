import { useState } from "react";
import { StyleSheet, Text, TouchableOpacity } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { FONT } from "../constants/typography";
import { useThemeColors } from "../hooks/useThemeColors";
import { useFinanceStore } from "../store/useFinanceStore";
import BooksModal from "../screens/modals/BooksModal";
import { bookColor, bookName } from "../utils/books";

// The open book, at the top of the Dashboard, filled with the book's own
// colour so it's the first thing seen (no adding to the wrong book). Tap:
// every book, to switch, plus managing them.
export default function BookPill() {
  const Colors = useThemeColors();
  const { t } = useTranslation();
  const book = useFinanceStore((s) => s.books.find((b) => (s.activeBookId ? b.id === s.activeBookId : b.is_personal)));
  const [open, setOpen] = useState(false);
  const name = bookName(book, t);
  // No book list: the server doesn't have books (yet), so there's nothing to switch.
  if (!book) return null;

  return (
    <>
      <TouchableOpacity
        style={[styles.pill, { backgroundColor: bookColor(book, Colors.primary) }]}
        onPress={() => setOpen(true)}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityLabel={`${t("books.switchHint")}: ${name}`}
      >
        <Ionicons name="book" size={15} color="#FFFFFF" />
        <Text style={styles.name} numberOfLines={1}>
          {name}
        </Text>
        {book.member_count > 1 && (
          <>
            <Ionicons name="people" size={14} color="#FFFFFF" />
            <Text style={styles.count}>{book.member_count}</Text>
          </>
        )}
        <Ionicons name="chevron-down" size={14} color="#FFFFFF" />
      </TouchableOpacity>
      <BooksModal visible={open} onClose={() => setOpen(false)} />
    </>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    maxWidth: "45%",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
  },
  // flexShrink: a long name is cut with "…" instead of pushing the icons out.
  name: { flexShrink: 1, color: "#FFFFFF", fontSize: FONT.body, fontWeight: "700" },
  count: { color: "#FFFFFF", fontSize: FONT.small, fontWeight: "700", marginLeft: -3 },
});
