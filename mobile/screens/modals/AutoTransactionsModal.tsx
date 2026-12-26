import { useEffect, useState } from "react";
import { ActivityIndicator, Platform, ScrollView, Share, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import Modal from "../../components/AppModal";
import ModalCloseButton from "../../components/ModalCloseButton";
import { ColorsType } from "../../constants/colors";
import { FONT } from "../../constants/typography";
import { defaultFundKey } from "../../constants/defaultNames";
import { getThemedStyles, useThemeColors } from "../../hooks/useThemeColors";
import { AutoMode, useAutoTxStore } from "../../store/useAutoTxStore";
import { useFinanceStore } from "../../store/useFinanceStore";
import { requirePremium } from "../../store/usePremiumStore";
import { financeApi } from "../../services/financeApi";
import { inBook } from "../../services/api";
import { paymentListener } from "../../modules/payment-listener";
import { bookName } from "../../utils/books";
import { alertAsync } from "../../utils/confirm";
import { ensureNotificationPermission } from "../../utils/notifications";

// Settings → Automatic transactions (Premium, opt in): the mode, connecting
// the phone (the Android app's own notification reader, or a personal address
// for an iPhone Shortcut / Android automation app), and which fund each card's
// payments go to. Backend: routes/auto.py.
type FundChoice = { id: string; name: string; book: string };

const MODES: { mode: AutoMode; icon: "close-circle-outline" | "notifications-outline" | "flash-outline" }[] = [
  { mode: null, icon: "close-circle-outline" },
  { mode: "detect", icon: "notifications-outline" },
  { mode: "auto", icon: "flash-outline" },
];
const modeKey = (m: AutoMode) => m ?? "off";
const isIphone = Platform.OS === "web" && typeof navigator !== "undefined" && /iPhone|iPad|iPod/.test(navigator.userAgent);

export default function AutoTransactionsModal() {
  const Colors = useThemeColors();
  const styles = getThemedStyles(createStyles, Colors);
  const { t } = useTranslation();
  const visible = useAutoTxStore((s) => s.settingsOpen);
  const { mode, cards, address, has_address, loaded } = useAutoTxStore();
  const books = useFinanceStore((s) => s.books);
  const [funds, setFunds] = useState<FundChoice[]>([]);
  const [picking, setPicking] = useState<string | null>(null); // card whose fund list is open
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [listenerOn, setListenerOn] = useState(paymentListener.isEnabled());
  const close = () => useAutoTxStore.setState({ settingsOpen: false });

  // Every book's funds: a card can feed a fund in any of them.
  useEffect(() => {
    if (!visible) return;
    useAutoTxStore.getState().load().catch(() => {});
    setListenerOn(paymentListener.isEnabled());
    Promise.all(
      books.map(async (b) =>
        (await inBook(b.id, () => financeApi.listFundCategories()))
          .filter((f) => f.name !== "Unassigned")
          .map((f) => {
            const key = defaultFundKey(f.name, f.icon);
            return { id: f.id, name: key ? t(`defaults.${key}`, { defaultValue: f.name }) : f.name, book: bookName(b, t) };
          }),
      ),
    )
      .then((lists) => setFunds(lists.flat()))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, books]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } catch {
      await alertAsync(t("auto.failedTitle"), t("auto.failed"));
    } finally {
      setBusy(false);
    }
  };

  const chooseMode = (next: AutoMode) => {
    if (next && !requirePremium("auto")) return;
    void run(async () => {
      await useAutoTxStore.getState().setMode(next);
      // Its notices ("Payment detected") come as notifications on the web.
      if (next && Platform.OS === "web") void ensureNotificationPermission();
    });
  };

  const turnOnReader = () =>
    run(async () => {
      await useAutoTxStore.getState().newAddress();
      if (!paymentListener.isEnabled()) paymentListener.openSettings();
    });

  const copy = async (text: string) => {
    if (Platform.OS === "web" && navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } else {
      await Share.share({ message: text });
    }
  };

  const fundName = (id: string | null) => {
    const f = funds.find((x) => x.id === id);
    return f ? (books.length > 1 ? `${f.name} · ${f.book}` : f.name) : t("auto.notConnected");
  };

  const iphoneGuide = (
    <View style={styles.guide} key="iphone">
      <Text style={styles.guideTitle}>{t("auto.iphoneTitle")}</Text>
      <Text style={styles.guideText}>{t("auto.iphoneSteps")}</Text>
    </View>
  );
  const androidGuide = (
    <View style={styles.guide} key="android">
      <Text style={styles.guideTitle}>{t("auto.androidTitle")}</Text>
      <Text style={styles.guideText}>{t("auto.androidSteps")}</Text>
    </View>
  );

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>{t("auto.title")}</Text>
            <ModalCloseButton onPress={close} />
          </View>
          <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
            <Text style={styles.intro}>{t("auto.intro")}</Text>
            {!loaded && <ActivityIndicator color={Colors.primary} />}

            {MODES.map(({ mode: m, icon }) => (
              <TouchableOpacity
                key={modeKey(m)}
                style={[styles.option, mode === m && styles.optionOn]}
                onPress={() => mode !== m && chooseMode(m)}
                disabled={busy}
                activeOpacity={0.7}
              >
                <Ionicons name={icon} size={20} color={mode === m ? Colors.primary : Colors.textMuted} />
                <View style={styles.optionInfo}>
                  <Text style={styles.optionTitle}>{t(`auto.mode.${modeKey(m)}`)}</Text>
                  <Text style={styles.optionHint}>{t(`auto.mode.${modeKey(m)}Hint`)}</Text>
                </View>
                <Ionicons name={mode === m ? "radio-button-on" : "radio-button-off"} size={20} color={mode === m ? Colors.primary : Colors.border} />
              </TouchableOpacity>
            ))}

            {mode && (
              <>
                <Text style={styles.section}>{t("auto.phoneTitle")}</Text>
                {paymentListener.available ? (
                  <View style={styles.box}>
                    <Text style={styles.boxText}>{t("auto.readerText")}</Text>
                    <Text style={[styles.status, listenerOn && address !== null ? styles.statusOn : null]}>
                      {listenerOn ? t("auto.readerOn") : t("auto.readerOff")}
                    </Text>
                    <TouchableOpacity style={styles.button} onPress={turnOnReader} disabled={busy} activeOpacity={0.8}>
                      <Text style={styles.buttonText}>{listenerOn ? t("auto.readerReconnect") : t("auto.readerTurnOn")}</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View style={styles.box}>
                    <Text style={styles.boxText}>{t("auto.addressText")}</Text>
                    {address ? (
                      <>
                        <Text style={styles.address} selectable>{address}</Text>
                        <TouchableOpacity style={styles.button} onPress={() => void copy(address)} activeOpacity={0.8}>
                          <Text style={styles.buttonText}>{copied ? t("share.copied") : t("auto.copyAddress")}</Text>
                        </TouchableOpacity>
                      </>
                    ) : (
                      <TouchableOpacity
                        style={styles.button}
                        onPress={() => void run(() => useAutoTxStore.getState().newAddress())}
                        disabled={busy}
                        activeOpacity={0.8}
                      >
                        <Text style={styles.buttonText}>{has_address ? t("auto.newAddress") : t("auto.createAddress")}</Text>
                      </TouchableOpacity>
                    )}
                    {has_address && <Text style={styles.small}>{t("auto.addressNote")}</Text>}
                    {isIphone ? [iphoneGuide, androidGuide] : [androidGuide, iphoneGuide]}
                  </View>
                )}

                <Text style={styles.section}>{t("auto.cardsTitle")}</Text>
                {cards.length === 0 ? (
                  <Text style={styles.small}>{t("auto.noCards")}</Text>
                ) : (
                  cards.map((c) => (
                    <View key={c.id} style={styles.cardBox}>
                      <TouchableOpacity style={styles.cardRow} onPress={() => setPicking(picking === c.id ? null : c.id)} activeOpacity={0.7}>
                        <Ionicons name="card-outline" size={18} color={c.fund_category_id ? Colors.primary : Colors.warningText} />
                        <View style={styles.optionInfo}>
                          <Text style={styles.optionTitle}>{c.label}</Text>
                          <Text style={[styles.optionHint, !c.fund_category_id && { color: Colors.warningText }]}>
                            {fundName(c.fund_category_id)}
                          </Text>
                        </View>
                        <Ionicons name={picking === c.id ? "chevron-up" : "chevron-down"} size={16} color={Colors.textMuted} />
                      </TouchableOpacity>
                      {picking === c.id && (
                        <View style={styles.funds}>
                          {funds.map((f) => (
                            <TouchableOpacity
                              key={f.id}
                              style={[styles.fund, c.fund_category_id === f.id && styles.fundOn]}
                              onPress={() => {
                                setPicking(null);
                                void run(() => useAutoTxStore.getState().connectCard(c.id, f.id));
                              }}
                              activeOpacity={0.7}
                            >
                              <Text style={styles.fundText}>{books.length > 1 ? `${f.name} · ${f.book}` : f.name}</Text>
                            </TouchableOpacity>
                          ))}
                          <TouchableOpacity
                            style={styles.fund}
                            onPress={() => {
                              setPicking(null);
                              void run(() => useAutoTxStore.getState().forgetCard(c.id));
                            }}
                            activeOpacity={0.7}
                          >
                            <Text style={[styles.fundText, { color: Colors.expense }]}>{t("auto.forgetCard")}</Text>
                          </TouchableOpacity>
                        </View>
                      )}
                    </View>
                  ))
                )}
                <Text style={styles.small}>{t("auto.privacy")}</Text>
              </>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function createStyles(Colors: ColorsType) {
  return StyleSheet.create({
    backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.5)" },
    sheet: {
      backgroundColor: Colors.surface,
      borderTopLeftRadius: 20,
      borderTopRightRadius: 20,
      maxHeight: "92%",
      width: "100%",
      maxWidth: 560,
      alignSelf: "center",
    },
    header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 20, paddingBottom: 8 },
    title: { fontSize: FONT.title, fontWeight: "700", color: Colors.textPrimary },
    body: { padding: 20, paddingTop: 4, gap: 10, paddingBottom: 40 },
    intro: { fontSize: FONT.small, color: Colors.textSecondary },
    option: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      padding: 12,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: Colors.border,
    },
    optionOn: { borderColor: Colors.primary, backgroundColor: Colors.surfaceSecondary },
    optionInfo: { flex: 1 },
    optionTitle: { fontSize: FONT.body, fontWeight: "600", color: Colors.textPrimary },
    optionHint: { fontSize: FONT.small, color: Colors.textMuted, marginTop: 2 },
    section: { fontSize: FONT.small, fontWeight: "700", color: Colors.textSecondary, marginTop: 10, textTransform: "uppercase" },
    box: { gap: 8, padding: 12, borderRadius: 12, backgroundColor: Colors.surfaceSecondary },
    boxText: { fontSize: FONT.small, color: Colors.textSecondary },
    status: { fontSize: FONT.small, fontWeight: "600", color: Colors.warningText },
    statusOn: { color: Colors.income },
    address: { fontSize: FONT.small, color: Colors.textPrimary, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" },
    button: { backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 12, alignItems: "center" },
    buttonText: { color: Colors.surface, fontSize: FONT.body, fontWeight: "600" },
    small: { fontSize: FONT.label, color: Colors.textMuted },
    guide: { gap: 4, marginTop: 6 },
    guideTitle: { fontSize: FONT.small, fontWeight: "700", color: Colors.textPrimary },
    guideText: { fontSize: FONT.small, color: Colors.textSecondary, lineHeight: 19 },
    cardBox: { borderRadius: 12, borderWidth: 1, borderColor: Colors.border, overflow: "hidden" },
    cardRow: { flexDirection: "row", alignItems: "center", gap: 12, padding: 12 },
    funds: { borderTopWidth: 0.5, borderTopColor: Colors.border },
    fund: { paddingVertical: 10, paddingHorizontal: 16 },
    fundOn: { backgroundColor: Colors.surfaceSecondary },
    fundText: { fontSize: FONT.body, color: Colors.textPrimary },
  });
}
