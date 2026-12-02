import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import Modal from "../../components/AppModal";
import QrCode from "../../components/QrCode";
import { ColorsType } from "../../constants/colors";
import { FONT } from "../../constants/typography";
import { useThemeColors, getThemedStyles } from "../../hooks/useThemeColors";
import { financeApi, type ApiBookMember, type ApiInvite } from "../../services/financeApi";
import { useFinanceStore } from "../../store/useFinanceStore";
import { useAuthStore } from "../../store/useAuthStore";
import { alertAsync, confirmAsyncWithLabel } from "../../utils/confirm";
import { bookError, bookName, inviteLink } from "../../utils/books";

// A book's people (never Personal). mode "share": an invite link (QR + share
// sheet, optionally locked to an email) for the owner and members the owner
// allowed, then the people. mode "members": the people with "how many / how
// many fit"; the owner lets members invite or removes them; others can leave.
// bookId: the open book unless given (holding a book in the book list).
export default function ShareBookModal({
  visible,
  onClose,
  bookId,
  mode = "share",
}: {
  visible: boolean;
  onClose: () => void;
  bookId?: string | null;
  mode?: "share" | "members";
}) {
  const Colors = useThemeColors();
  const styles = getThemedStyles(createStyles, Colors);
  const { t } = useTranslation();
  const book = useFinanceStore((s) => s.books.find((b) => b.id === (bookId ?? s.activeBookId)));
  const removeBook = useFinanceStore((s) => s.removeBook);
  const [members, setMembers] = useState<ApiBookMember[]>([]);
  const [invites, setInvites] = useState<ApiInvite[]>([]);
  const [email, setEmail] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const [linkId, setLinkId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const owner = book?.role === "owner";
  const canInvite = Boolean(book?.can_invite);
  // Main has no plan.accountId: "(you)" goes by the signed-in email.
  const myEmail = useAuthStore((s) => s.session?.user.email?.toLowerCase());

  const load = useCallback(async () => {
    if (!book) return;
    try {
      setMembers(await financeApi.listBookMembers(book.id));
      if (book.can_invite) setInvites(await financeApi.listInvites(book.id));
    } catch {
      // Offline: the lists just stay as they were.
    }
  }, [book]);

  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  // While the QR is up: once it's used (or cancelled, or expired) it can't
  // work again, so the screen goes back to the start and shows who joined.
  useEffect(() => {
    if (!link || !linkId || !book) return;
    const id = setInterval(async () => {
      try {
        const pending = await financeApi.listInvites(book.id);
        setInvites(pending);
        if (pending.some((i) => i.id === linkId)) return;
        setLink(null);
        setLinkId(null);
        setCopied(false);
        setMembers(await financeApi.listBookMembers(book.id));
      } catch {
        // Offline: try again on the next tick.
      }
    }, 4000);
    return () => clearInterval(id);
  }, [link, linkId, book]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      return true;
    } catch (err) {
      await alertAsync(t("common.somethingWrong"), bookError(err, t));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const invite = async () => {
    if (!book) return;
    await run(async () => {
      const created = await financeApi.createInvite(book.id, email.trim() || null);
      setLink(inviteLink(created.token));
      setLinkId(created.id);
      setEmail("");
      await load();
    });
  };

  const share = async () => {
    if (!link || !book) return;
    const message = `${t("books.inviteTitle", { name: bookName(book, t) })}:`;
    try {
      if (Platform.OS !== "web") await Share.share({ message: `${message} ${link}` });
      else if (typeof navigator.share === "function") await navigator.share({ title: "Fi-Track", text: message, url: link });
      else {
        await navigator.clipboard.writeText(link);
        setCopied(true);
      }
    } catch {
      // Share menu closed without picking anything.
    }
  };

  const removeMember = async (member: ApiBookMember) => {
    if (!book) return;
    const ok = await confirmAsyncWithLabel(
      t("books.removeTitle", { name: member.display_name }),
      t("books.removeMessage"),
      t("books.remove"),
    );
    if (ok) await run(async () => {
      await financeApi.removeBookMember(book.id, member.user_id);
      await load();
    });
  };

  const setCanInvite = (member: ApiBookMember, value: boolean) =>
    book &&
    run(async () => {
      await financeApi.updateBookMember(book.id, member.user_id, { can_invite: value });
      await load();
    });

  const leave = async () => {
    if (!book) return;
    const ok = await confirmAsyncWithLabel(
      t("books.leaveTitle", { name: bookName(book, t) }),
      t("books.leaveMessage"),
      t("books.leave"),
    );
    if (ok && (await run(() => removeBook(book.id)))) close();
  };

  const close = () => {
    setLink(null);
    setLinkId(null);
    setCopied(false);
    setEmail("");
    onClose();
  };

  const canWebShare = Platform.OS !== "web" || typeof navigator.share === "function";
  // Empty = a link for anyone; typed = must look like an email.
  const emailBad = email.trim() !== "" && !/^[^@\s]+@[^@\s]+$/.test(email.trim());

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <Pressable style={styles.backdrop} onPress={close}>
        <Pressable style={styles.dialog} onPress={() => {}}>
          <View style={styles.header}>
            <Text style={styles.title} numberOfLines={1}>
              {t(mode === "members" ? "books.membersTitle" : "books.inviteTitle", { name: bookName(book, t) })}
            </Text>
            {busy && <ActivityIndicator color={Colors.primary} />}
          </View>
          <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
            {!book ? (
              <Text style={styles.hint}>{t("books.personalPrivate")}</Text>
            ) : (
              <>
                {mode === "share" && canInvite && (
                  <>
                    <TextInput
                      style={styles.input}
                      value={email}
                      onChangeText={setEmail}
                      placeholder={t("books.inviteEmail")}
                      placeholderTextColor={Colors.textMuted}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                    <TouchableOpacity
                      style={[styles.button, (emailBad || busy) && styles.buttonOff]}
                      onPress={invite}
                      disabled={emailBad || busy}
                    >
                      <Text style={styles.buttonText}>{t("books.createInvite")}</Text>
                    </TouchableOpacity>
                    <Text style={styles.hint}>{t("books.inviteHint")}</Text>
                    {link && (
                      <View style={styles.linkBox}>
                        <View style={styles.qr}>
                          <QrCode value={link} size={180} />
                        </View>
                        <Text style={styles.link} selectable numberOfLines={2}>
                          {link}
                        </Text>
                        <TouchableOpacity style={[styles.button, styles.wide]} onPress={share}>
                          <Text style={styles.buttonText}>
                            {copied ? t("share.copied") : canWebShare ? t("share.shareLink") : t("share.copyLink")}
                          </Text>
                        </TouchableOpacity>
                      </View>
                    )}
                  </>
                )}

                <Text style={styles.sectionLabel}>
                  {t("books.people")} · {t("books.peopleCount", { count: members.length || book.member_count, max: book.max_members })}
                  {canInvite && invites.length > 0 ? ` · ${t("books.invitedCount", { count: invites.length })}` : ""}
                </Text>
                {members.map((m) => (
                  <View key={m.user_id} style={styles.row}>
                    <View style={styles.rowInfo}>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {m.display_name}
                        {m.email.toLowerCase() === myEmail ? ` (${t("books.you")})` : ""}
                      </Text>
                      <Text style={styles.rowSubtitle} numberOfLines={1}>
                        {m.role === "owner" ? `${t("books.owner")} · ${m.email}` : m.email}
                        {!owner && m.role !== "owner" && m.can_invite ? ` · ${t("books.canInvite")}` : ""}
                      </Text>
                      {owner && m.role !== "owner" && (
                        <View style={styles.permRow}>
                          <Switch value={m.can_invite} onValueChange={(v) => void setCanInvite(m, v)} disabled={busy} />
                          <Text style={styles.rowSubtitle}>{t("books.canInvite")}</Text>
                        </View>
                      )}
                    </View>
                    {owner && m.role !== "owner" && (
                      <TouchableOpacity hitSlop={8} onPress={() => removeMember(m)} accessibilityLabel={t("books.remove")}>
                        <Ionicons name="person-remove-outline" size={18} color={Colors.expense} />
                      </TouchableOpacity>
                    )}
                  </View>
                ))}

                {canInvite && invites.length > 0 && (
                  <>
                    <Text style={styles.sectionLabel}>{t("books.waiting")}</Text>
                    {invites.map((i) => (
                      <View key={i.id} style={styles.row}>
                        <Text style={[styles.rowSubtitle, styles.rowInfo]} numberOfLines={1}>
                          {i.email ?? t("books.anyoneLink")}
                        </Text>
                        <TouchableOpacity
                          hitSlop={8}
                          onPress={() =>
                            run(async () => {
                              await financeApi.cancelInvite(book.id, i.id);
                              await load();
                            })
                          }
                          accessibilityLabel={t("books.cancelInvite")}
                        >
                          <Ionicons name="close-circle-outline" size={18} color={Colors.textSecondary} />
                        </TouchableOpacity>
                      </View>
                    ))}
                  </>
                )}

                {!owner && (
                  <TouchableOpacity style={styles.leave} onPress={leave} disabled={busy}>
                    <Ionicons name="exit-outline" size={18} color={Colors.expense} />
                    <Text style={styles.leaveText}>{t("books.leave")}</Text>
                  </TouchableOpacity>
                )}
              </>
            )}
          </ScrollView>
          <TouchableOpacity style={styles.closeButton} onPress={close} activeOpacity={0.7}>
            <Text style={styles.closeText}>{t("common.close")}</Text>
          </TouchableOpacity>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function createStyles(Colors: ColorsType) {
  return StyleSheet.create({
    backdrop: { flex: 1, justifyContent: "center", alignItems: "center", padding: 20, backgroundColor: "rgba(0,0,0,0.5)" },
    dialog: { width: "100%", maxWidth: 420, maxHeight: "90%", backgroundColor: Colors.surface, borderRadius: 16, padding: 20 },
    header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 12 },
    title: { flex: 1, fontSize: FONT.title, fontWeight: "700", color: Colors.textPrimary },
    scroll: { flexGrow: 0 },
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
    button: { backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 12, alignItems: "center", marginTop: 10 },
    buttonOff: { opacity: 0.5 },
    buttonText: { color: Colors.surface, fontSize: FONT.body, fontWeight: "600" },
    hint: { fontSize: FONT.small, color: Colors.textSecondary, marginTop: 8 },
    linkBox: { alignItems: "center", marginTop: 14 },
    wide: { alignSelf: "stretch" },
    qr: { padding: 8, backgroundColor: "#FFFFFF", borderRadius: 12 },
    link: { fontSize: FONT.small, color: Colors.textSecondary, marginTop: 8, textAlign: "center" },
    sectionLabel: {
      fontSize: FONT.label,
      fontWeight: "700",
      color: Colors.textMuted,
      textTransform: "uppercase",
      letterSpacing: 0.6,
      marginTop: 18,
      marginBottom: 4,
    },
    row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 },
    rowInfo: { flex: 1 },
    rowTitle: { fontSize: FONT.body, fontWeight: "600", color: Colors.textPrimary },
    rowSubtitle: { fontSize: FONT.small, color: Colors.textSecondary, marginTop: 2 },
    permRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 6 },
    leave: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 14, marginTop: 8 },
    leaveText: { fontSize: FONT.body, fontWeight: "600", color: Colors.expense },
    closeButton: { paddingVertical: 12, alignItems: "center", marginTop: 8 },
    closeText: { fontSize: FONT.body, color: Colors.textSecondary },
  });
}
