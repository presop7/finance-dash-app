import { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import Modal from "../../components/AppModal";
import { ColorsType } from "../../constants/colors";
import { FONT } from "../../constants/typography";
import { useThemeColors, getThemedStyles } from "../../hooks/useThemeColors";
import { useFinanceStore } from "../../store/useFinanceStore";
import { requirePremium, usePlan } from "../../store/usePremiumStore";
import type { ApiBook } from "../../services/financeApi";
import { alertAsync, confirmAsyncWithLabel, showDialog } from "../../utils/confirm";
import * as billing from "../../services/billing";
import { BOOK_SLOT_PRICE } from "../../constants/billing";
import { bookColor, bookError, bookName, inviteToken } from "../../utils/books";
import QrScanner, { canScanQr } from "../../components/QrScanner";
import ShareBookModal from "./ShareBookModal";
import { AVAILABLE_COLORS } from "./CategoryEditModal";

type Form = { id: string | null; name: string; color: string }; // id null: a new book

// Settings → Books → Manage books: every book of the account (own and
// joined), switching, creating, renaming, deleting or leaving, and joining
// one from an invite link.
export default function BooksModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const Colors = useThemeColors();
  const styles = getThemedStyles(createStyles, Colors);
  const { t } = useTranslation();
  const plan = usePlan();
  const { books, bookLimit, activeBookId, switchBook, createBook, updateBook, removeBook, joinBook } =
    useFinanceStore();
  const currency = useFinanceStore((s) => s.settings.currency);
  const [form, setForm] = useState<Form | null>(null);
  const [joinText, setJoinText] = useState("");
  const [scanning, setScanning] = useState(false);
  const [membersOf, setMembersOf] = useState<string | null>(null); // held book: its people
  const [busy, setBusy] = useState(false);

  // A backend from before books has no list: Personal is all there is.
  const list: Pick<ApiBook, "id" | "name" | "is_personal" | "color">[] = books.length
    ? books
    : [{ id: "", name: "Personal", is_personal: true, color: null }];
  const isOpen = (b: { id: string; is_personal: boolean }) => (b.is_personal ? activeBookId === null : b.id === activeBookId);

  const run = async (action: () => Promise<unknown>, errorTitle: string) => {
    setBusy(true);
    try {
      await action();
      return true;
    } catch (err) {
      await alertAsync(errorTitle, bookError(err, t));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const open = (book: ApiBook | (typeof list)[number]) => {
    switchBook(book.is_personal ? null : book.id);
    close();
  };

  const newForm = () => setForm({ id: null, name: "", color: AVAILABLE_COLORS[0] });

  // At the limit: free users can go Premium (one more book) or buy one;
  // Premium users buy one (€4.99, once per book).
  const startNew = () => {
    if (books.length < bookLimit) return newForm();
    const buyButton = { text: t("books.buySlot", { price: BOOK_SLOT_PRICE }), onPress: () => void buySlot() };
    showDialog(
      t("books.limitTitle"),
      t(plan.premium ? "books.limitPaid" : "books.limitFree", { limit: bookLimit }),
      plan.premium
        ? [{ text: t("common.cancel"), style: "cancel" }, buyButton]
        : [
            { text: t("common.cancel"), style: "cancel" },
            { text: t("premium.title"), onPress: () => (close(), requirePremium("books")) },
            buyButton,
          ],
    );
  };

  const buySlot = async () => {
    setBusy(true);
    try {
      const result = await billing.buyBookSlot();
      if (result === "unavailable") await alertAsync(t("premium.comingTitle"), t("books.slotComing"));
      else if (result === "pending") await alertAsync(t("premium.pendingTitle"), t("premium.pending"));
      else if (result === "premium") {
        await alertAsync(t("books.slotBoughtTitle"), t("books.slotBoughtMessage"));
        newForm();
      }
    } catch {
      await alertAsync(t("premium.buyFailedTitle"), t("premium.buyFailed"));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!form || !form.name.trim()) return;
    const name = form.name.trim();
    const ok = await run(
      () => (form.id ? updateBook(form.id, { name, color: form.color }) : createBook({ name, color: form.color, currency })),
      t("common.somethingWrong"),
    );
    if (!ok) return;
    setForm(null);
    if (!form.id) close(); // the new book is open now
  };

  const remove = async (book: ApiBook) => {
    const owner = book.role === "owner";
    const confirmed = await confirmAsyncWithLabel(
      t(owner ? "books.deleteTitle" : "books.leaveTitle", { name: bookName(book, t) }),
      t(owner ? "books.deleteMessage" : "books.leaveMessage"),
      t(owner ? "books.delete" : "books.leave"),
    );
    if (confirmed) await run(() => removeBook(book.id), t("common.somethingWrong"));
  };

  const join = async (text = joinText) => {
    setScanning(false);
    const token = inviteToken(text);
    if (!token) {
      await alertAsync(t("books.joinFailed"), t("books.errors.invite_not_found"));
      return;
    }
    let joined: ApiBook | null = null;
    const ok = await run(async () => {
      joined = await joinBook(token);
    }, t("books.joinFailed"));
    if (!ok || !joined) return;
    setJoinText("");
    close();
    await alertAsync(t("books.joinedTitle", { name: bookName(joined, t) }), t("books.joinedMessage"));
  };

  const close = () => {
    setForm(null);
    setScanning(false);
    onClose();
  };

  const subtitle = (book: ApiBook) => {
    if (book.read_only) return t("books.readOnly");
    if (book.is_personal) return t("books.onlyYou");
    const people = t("books.peopleCount", { count: book.member_count, max: book.max_members });
    return book.role === "owner" ? people : `${t("books.ownedBy", { name: book.owner_name })} · ${people}`;
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <Pressable style={styles.backdrop} onPress={close}>
        <Pressable style={styles.dialog} onPress={() => {}}>
          <View style={styles.header}>
            <Text style={styles.title}>{t("books.title")}</Text>
            {busy && <ActivityIndicator color={Colors.primary} />}
          </View>
          <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
            {list.map((book) => {
              const full = books.find((b) => b.id === book.id);
              const editing = form?.id === book.id && !!book.id;
              return (
                <View key={book.id || "personal"}>
                  <TouchableOpacity
                    style={styles.row}
                    onPress={() => open(book)}
                    onLongPress={() => full && !full.is_personal && setMembersOf(full.id)}
                    delayLongPress={400}
                    activeOpacity={0.7}
                    disabled={busy}
                  >
                    <View style={[styles.dot, { backgroundColor: bookColor(book, Colors.primary) }]} />
                    <View style={styles.rowInfo}>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {bookName(book, t)}
                      </Text>
                      {full && <Text style={styles.rowSubtitle}>{subtitle(full)}</Text>}
                    </View>
                    {isOpen(book) && <Ionicons name="checkmark" size={20} color={Colors.primary} />}
                    {full && !full.is_personal && full.role === "owner" && (
                      <TouchableOpacity
                        hitSlop={8}
                        onPress={() => setForm({ id: full.id, name: full.name, color: full.color ?? AVAILABLE_COLORS[0] })}
                        accessibilityLabel={t("books.save")}
                      >
                        <Ionicons name="pencil-outline" size={18} color={Colors.textSecondary} />
                      </TouchableOpacity>
                    )}
                    {full && !full.is_personal && (
                      <TouchableOpacity
                        hitSlop={8}
                        onPress={() => remove(full)}
                        accessibilityLabel={t(full.role === "owner" ? "books.delete" : "books.leave")}
                      >
                        <Ionicons
                          name={full.role === "owner" ? "trash-outline" : "exit-outline"}
                          size={18}
                          color={Colors.expense}
                        />
                      </TouchableOpacity>
                    )}
                  </TouchableOpacity>
                  {editing && renderForm()}
                </View>
              );
            })}

            {books.some((b) => !b.is_personal) && <Text style={styles.rowSubtitle}>{t("books.holdHint")}</Text>}
            {form && form.id === null ? (
              renderForm()
            ) : (
              <TouchableOpacity style={styles.newButton} onPress={startNew} activeOpacity={0.7} disabled={busy}>
                <Ionicons name="add" size={18} color={Colors.primary} />
                <Text style={styles.newText}>{t("books.newBook")}</Text>
              </TouchableOpacity>
            )}

            <Text style={styles.sectionLabel}>{t("books.joinTitle")}</Text>
            <View style={styles.joinRow}>
              <TextInput
                style={[styles.input, styles.joinInput]}
                value={joinText}
                onChangeText={setJoinText}
                placeholder={t("books.joinPlaceholder")}
                placeholderTextColor={Colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <TouchableOpacity style={styles.smallButton} onPress={() => join()} disabled={busy || !joinText.trim()}>
                <Text style={styles.smallButtonText}>{t("books.join")}</Text>
              </TouchableOpacity>
            </View>
            {canScanQr &&
              (scanning ? (
                <QrScanner onResult={(text) => void join(text)} onCancel={() => setScanning(false)} />
              ) : (
                <TouchableOpacity style={styles.newButton} onPress={() => setScanning(true)} disabled={busy}>
                  <Ionicons name="qr-code-outline" size={18} color={Colors.primary} />
                  <Text style={styles.newText}>{t("books.scanQr")}</Text>
                </TouchableOpacity>
              ))}
          </ScrollView>
          <TouchableOpacity style={styles.closeButton} onPress={close} activeOpacity={0.7}>
            <Text style={styles.closeText}>{t("common.close")}</Text>
          </TouchableOpacity>
        </Pressable>
      </Pressable>
      <ShareBookModal visible={membersOf !== null} bookId={membersOf} mode="members" onClose={() => setMembersOf(null)} />
    </Modal>
  );

  function renderForm() {
    if (!form) return null;
    return (
      <View style={styles.form}>
        <TextInput
          style={styles.input}
          value={form.name}
          onChangeText={(name) => setForm({ ...form, name })}
          placeholder={t("books.namePlaceholder")}
          placeholderTextColor={Colors.textMuted}
          maxLength={40}
          autoFocus
        />
        <View style={styles.swatches}>
          {AVAILABLE_COLORS.map((color) => (
            <TouchableOpacity
              key={color}
              onPress={() => setForm({ ...form, color })}
              style={[styles.swatch, { backgroundColor: color }, form.color === color && styles.swatchOn]}
            />
          ))}
        </View>
        <View style={styles.formButtons}>
          <TouchableOpacity onPress={() => setForm(null)} style={styles.formCancel}>
            <Text style={styles.closeText}>{t("common.cancel")}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.smallButton} onPress={save} disabled={busy || !form.name.trim()}>
            <Text style={styles.smallButtonText}>{form.id ? t("books.save") : t("books.create")}</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }
}

function createStyles(Colors: ColorsType) {
  return StyleSheet.create({
    backdrop: { flex: 1, justifyContent: "center", alignItems: "center", padding: 20, backgroundColor: "rgba(0,0,0,0.5)" },
    dialog: { width: "100%", maxWidth: 420, maxHeight: "90%", backgroundColor: Colors.surface, borderRadius: 16, padding: 20 },
    header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
    title: { fontSize: FONT.title, fontWeight: "700", color: Colors.textPrimary },
    scroll: { flexGrow: 0 },
    row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 },
    dot: { width: 14, height: 14, borderRadius: 7 },
    rowInfo: { flex: 1 },
    rowTitle: { fontSize: FONT.body, fontWeight: "600", color: Colors.textPrimary },
    rowSubtitle: { fontSize: FONT.small, color: Colors.textSecondary, marginTop: 2 },
    newButton: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 12 },
    newText: { fontSize: FONT.body, fontWeight: "600", color: Colors.primary },
    sectionLabel: {
      fontSize: FONT.label,
      fontWeight: "700",
      color: Colors.textMuted,
      textTransform: "uppercase",
      letterSpacing: 0.6,
      marginTop: 16,
      marginBottom: 8,
    },
    joinRow: { flexDirection: "row", gap: 8, alignItems: "center" },
    joinInput: { flex: 1 },
    input: {
      borderWidth: 1,
      borderColor: Colors.border,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: FONT.field,
      color: Colors.textPrimary,
      backgroundColor: Colors.surfaceSecondary,
    },
    form: { paddingVertical: 8, gap: 12 },
    swatches: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
    swatch: { width: 28, height: 28, borderRadius: 14 },
    swatchOn: { borderWidth: 3, borderColor: Colors.textPrimary },
    formButtons: { flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 8 },
    formCancel: { paddingHorizontal: 12, paddingVertical: 10 },
    smallButton: { backgroundColor: Colors.primary, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 11 },
    smallButtonText: { color: Colors.surface, fontSize: FONT.body, fontWeight: "600" },
    closeButton: { paddingVertical: 12, alignItems: "center", marginTop: 8 },
    closeText: { fontSize: FONT.body, color: Colors.textSecondary },
  });
}
