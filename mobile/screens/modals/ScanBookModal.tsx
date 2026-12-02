import { Pressable, StyleSheet, Text } from "react-native";
import { useTranslation } from "react-i18next";
import Modal from "../../components/AppModal";
import QrScanner from "../../components/QrScanner";
import { ColorsType } from "../../constants/colors";
import { FONT } from "../../constants/typography";
import { useThemeColors, getThemedStyles } from "../../hooks/useThemeColors";
import { useFinanceStore } from "../../store/useFinanceStore";
import { alertAsync } from "../../utils/confirm";
import { bookError, bookName, inviteToken } from "../../utils/books";

// Settings → Books → Scan a book QR code (web app): the camera, then joining.
export default function ScanBookModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const Colors = useThemeColors();
  const styles = getThemedStyles(createStyles, Colors);
  const { t } = useTranslation();
  const joinBook = useFinanceStore((s) => s.joinBook);

  const joinFrom = async (text: string) => {
    onClose();
    const token = inviteToken(text);
    if (!token) return alertAsync(t("books.joinFailed"), t("books.errors.invite_not_found"));
    try {
      const book = await joinBook(token);
      await alertAsync(t("books.joinedTitle", { name: bookName(book, t) }), t("books.joinedMessage"));
    } catch (err) {
      await alertAsync(t("books.joinFailed"), bookError(err, t));
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.dialog} onPress={() => {}}>
          <Text style={styles.title}>{t("books.scanBookQr")}</Text>
          {visible && <QrScanner onResult={(text) => void joinFrom(text)} onCancel={onClose} />}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function createStyles(Colors: ColorsType) {
  return StyleSheet.create({
    backdrop: { flex: 1, justifyContent: "center", alignItems: "center", padding: 20, backgroundColor: "rgba(0,0,0,0.5)" },
    dialog: { width: "100%", maxWidth: 420, backgroundColor: Colors.surface, borderRadius: 16, padding: 20 },
    title: { fontSize: FONT.title, fontWeight: "700", color: Colors.textPrimary },
  });
}
