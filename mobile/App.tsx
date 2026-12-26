// Translations — initialised before anything renders.
import "./i18n";
import { Easing, View, Text, StyleSheet, TouchableOpacity, ActivityIndicator, Platform, StyleProp, TextStyle, useWindowDimensions } from "react-native";
import { ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { StatusBar } from "expo-status-bar";
import { Ionicons } from "@expo/vector-icons";
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { enableScreens } from "react-native-screens";
import { NavigationContainer, createNavigationContainerRef } from "@react-navigation/native";
import {
  createBottomTabNavigator,
  SceneStyleInterpolators,
  type BottomTabBarProps,
} from "@react-navigation/bottom-tabs";

// Import zustand store
import { useFinanceStore, DEV_GATE, Transaction } from "./store/useFinanceStore";
import { useAuthStore } from "./store/useAuthStore";

// Screens
import DashboardScreen from "./screens/DashboardScreen";
import AnalyticsScreen, { AnalyticsInitialFilter } from "./screens/AnalyticsScreen";
import AlertsScreen from "./screens/AlertsScreen";
import SettingsScreen from "./screens/SettingsScreen";
import AuthScreen from "./screens/AuthScreen";

// Transaction Modal
import AddTransactionModal from "./screens/modals/AddTransactionModal";
import DevAccessScreen from "./screens/DevAccessScreen";
import PremiumModal from "./screens/modals/PremiumModal";
import MonthlyReportModal from "./screens/modals/MonthlyReportModal";
import WhatsNewModal from "./screens/modals/WhatsNewModal";
import AutoTransactionsModal from "./screens/modals/AutoTransactionsModal";
import { useAutoTxStore } from "./store/useAutoTxStore";
import { useAutoTx } from "./hooks/useAutoTx";
import { syncPush } from "./utils/notifications";
import KeepWithinLimitsModal from "./screens/modals/KeepWithinLimitsModal";
import { useOffersEngine } from "./hooks/useOffersEngine";
import { usePremiumStore } from "./store/usePremiumStore";

// Components
import FABButton from "./components/FABButton";

// Constants
import { ColorsType } from "./constants/colors";
import { useThemeColors, useResolvedScheme, ThemeProvider, getThemedStyles } from "./hooks/useThemeColors";

// Category Management Modal
import CategoriesModal, { CategoryTabType } from "./screens/modals/CategoriesModal";
import TransactionDetailModal from "./screens/modals/TransactionDetailModal";
import ImportCsvModal from "./screens/modals/ImportCsvModal";
import NamePromptModal from "./screens/modals/NamePromptModal";
import TutorialOverlay from "./components/TutorialOverlay";
import { startBilling } from "./services/billing";
import {
  setTutorialNavigator,
  tutorialEmit,
  tutorialTarget,
  useTutorialStore,
} from "./store/useTutorialStore";
import type { TutorialEvent } from "./constants/tutorialSteps";
import { accountName } from "./utils/greeting";
import { DEV_TOOLS } from "./constants/devTools";
import { useTranslation } from "react-i18next";
import i18n, { applyLanguage, languageReady } from "./i18n";
import { wakeBackend } from "./services/api";
import { CONTENT_MAX_WIDTH } from "./constants/layout";
import { isDesktopWeb } from "./utils/webPlatform";
import FloatingTips, { setTipAddOpener } from "./components/FloatingTips";
import LoadingScreen, { useLoadingCover } from "./components/LoadingScreen";
import CurrencyPromptModal from "./screens/modals/CurrencyPromptModal";
import { detectCurrency } from "./utils/detectCurrency";

// Alerts monitoring
import { useAlertsMonitor } from "./hooks/useAlertsMonitor";
import { useDailyReminderSync } from "./hooks/useDailyReminderSync";

// Explanation dialog for the offline / failed-sync status bar
import { alertAsync, confirmAsyncWithLabel } from "./utils/confirm";
import { bookError, bookName } from "./utils/books";
import { txProblems } from "./utils/categorySort";
import WebDialogHost from "./components/WebDialogHost";
import BackExitHint from "./components/BackExitHint";
import UpdateBanner from "./components/UpdateBanner";
import { installWebBack, syncWebTab, useAndroidDoubleBackExit } from "./hooks/useBackNavigation";

// TEMPORARY diagnostic (see utils/perfWatchdog.ts) — started once at module
// load, before anything else mounts, so the earliest app-startup work is
// covered too. Not __DEV__-gated (see that file for why) — flip its own
// ENABLED flag to false, or delete this import, once this pass is done.
import { startPerfWatchdog } from "./utils/perfWatchdog";
import PerfOverlay from "./components/PerfOverlay";
import { FONT } from "./constants/typography";
startPerfWatchdog();

// react-native-screens' native screen containers, used under the hood by the
// tab navigator below — this is what makes tab switches use real native
// transitions instead of hand-rolled JS animation over mounted React trees
// (which is what produced the flicker: two heavy, stateful screens stacked
// and cross-faded in JS).
enableScreens();

export type TabParamList = {
  Dashboard: undefined;
  Analytics: { filter?: AnalyticsInitialFilter } | undefined;
  Alerts: undefined;
  Settings: undefined;
};

const Tab = createBottomTabNavigator<TabParamList>();

// Lets the Dashboard jump to Analytics through a module-level function
// (stable forever) instead of a closure over the render-prop's `navigation`,
// which would be a fresh function every render and force the memo'd
// DashboardScreen to re-render each time.
// The dev link (Play test version) is named "Fi-Track Dev" — browser tab,
// installed-app name and iPhone home-screen title — so it can't be mixed up
// with the live app. index.html and manifest.json are shared, so it's set here.
if (Platform.OS === "web" && DEV_GATE) {
  document.title = "Fi-Track Dev";
  document.querySelector('link[rel="manifest"]')?.setAttribute("href", "/manifest-dev.json");
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute("content", "Fi-Track Dev");
}

const navigationRef = createNavigationContainerRef<TabParamList>();
function navigateToAnalytics(filter: AnalyticsInitialFilter) {
  if (navigationRef.isReady()) navigationRef.navigate("Analytics", { filter });
}

// Back (browser button, Android gesture or system button): closes the newest
// sheet, then returns to the Dashboard, then needs a second press to exit —
// see hooks/useBackNavigation.
installWebBack({
  onDashboard: () => (navigationRef.getCurrentRoute()?.name ?? "Dashboard") === "Dashboard",
  toDashboard: () => {
    if (navigationRef.isReady()) navigationRef.navigate("Dashboard");
  },
});

const SLOW_LOAD_MS = 4000;

// 250ms crossfade, as opposed to the library's 150ms default.
const FADE_TRANSITION_SPEC = {
  animation: "timing" as const,
  config: { duration: 250, easing: Easing.inOut(Easing.ease) },
};

const NAV_ITEMS: {
  name: keyof TabParamList;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  activeIcon: keyof typeof Ionicons.glyphMap;
}[] = [
  {
    name: "Dashboard",
    label: "nav.dashboard",
    icon: "home-outline",
    activeIcon: "home",
  },
  {
    name: "Analytics",
    label: "nav.analytics",
    icon: "bar-chart-outline",
    activeIcon: "bar-chart",
  },
  {
    name: "Alerts",
    label: "nav.reminders",
    icon: "notifications-outline",
    activeIcon: "notifications",
  },
  {
    name: "Settings",
    label: "nav.settings",
    icon: "settings-outline",
    activeIcon: "settings",
  },
];

// A child of ThemeProvider (App itself can't read the context it provides).
// "light"/"dark" here names the icon color, not the app theme — light icons
// read against our dark theme's surfaces, dark icons against light's.
function ThemedStatusBar() {
  const resolvedScheme = useResolvedScheme();
  return <StatusBar style={resolvedScheme === "dark" ? "light" : "dark"} />;
}

export default function App() {
  // Wait for the phone's language (a split-second import) so the first
  // screen isn't English for a moment.
  const [languageLoaded, setLanguageLoaded] = useState(false);
  useEffect(() => {
    languageReady.then(() => setLanguageLoaded(true));
  }, []);
  if (!languageLoaded) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider>
        <ThemedStatusBar />
        <SafeAreaProvider>
          <DesktopFrame>
            <NavigationContainer
              ref={navigationRef}
              onStateChange={syncWebTab}
              // Keep the page title "Fi-Track" (from index.html). React
              // Navigation otherwise retitles the browser page after each
              // screen — "undefined" on the sign-in screen, which is what a
              // home-screen shortcut made from the browser was named.
              documentTitle={{ enabled: false }}
            >
              <RootNavigator />
            </NavigationContainer>
          </DesktopFrame>
          <FloatingTips
            onShowNotifications={() => {
              if (navigationRef.isReady()) navigationRef.navigate("Settings");
            }}
          />
          {Platform.OS === "web" && <WebDialogHost />}
          {Platform.OS === "web" && <BackExitHint />}
          <UpdateBanner />
        </SafeAreaProvider>
        {/* TEMPORARY diagnostic — see components/PerfOverlay.tsx. Dev
            builds only, so beta testers never see it. */}
        {DEV_TOOLS && <PerfOverlay />}
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

// The web version on a computer: the app as a centered column instead of
// stretched across the whole window. Phones and phone browsers get the app
// edge to edge as before.
function DesktopFrame({ children }: { children: ReactNode }) {
  const Colors = useThemeColors();
  if (!isDesktopWeb) return <>{children}</>;
  return (
    <View style={{ flex: 1, alignItems: "center", backgroundColor: Colors.surfaceSecondary }}>
      <View
        style={{
          flex: 1,
          width: "100%",
          maxWidth: CONTENT_MAX_WIDTH,
          overflow: "hidden",
          borderLeftWidth: StyleSheet.hairlineWidth,
          borderRightWidth: StyleSheet.hairlineWidth,
          borderColor: Colors.border,
        }}
      >
        {children}
      </View>
    </View>
  );
}

function RootNavigator() {
  const { session, initializing } = useAuthStore();
  const { status, syncError, persistHydrated, hydrate, reset, plan } = useFinanceStore();
  const Colors = useThemeColors();
  const styles = getThemedStyles(createStyles, Colors);

  // Keyed on the user id rather than the session object: Supabase hands back a
  // new session object on every token refresh, and re-running hydrate() then
  // would race with (and could clobber) whatever the user is doing at that
  // moment — e.g. a settings toggle landing locally just before a stale
  // in-flight hydrate() overwrites it back.
  const userId = session?.user.id ?? null;
  const { t } = useTranslation();

  // The saved language (or the phone's, when none is chosen).
  const language = useFinanceStore((s) => s.language);
  useEffect(() => {
    applyLanguage(language).then(() => useFinanceStore.getState().relabelDefaults());
  }, [language]);

  useEffect(wakeBackend, []);
  useAndroidDoubleBackExit();

  // A cold backend makes the first load slow; after a few seconds, say why.
  const [slowLoad, setSlowLoad] = useState(false);
  const waiting = !persistHydrated || status === "loading" || status === "idle";
  useEffect(() => {
    setSlowLoad(false);
    if (!waiting) return;
    const timer = setTimeout(() => setSlowLoad(true), SLOW_LOAD_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  // Up while loading, and until its finish has played (see LoadingScreen).
  const [loaderVisible, setLoaderVisible] = useState(waiting);
  useEffect(() => {
    if (waiting) setLoaderVisible(true);
  }, [waiting]);
  useEffect(() => {
    useLoadingCover.setState({ covered: Boolean(session) && loaderVisible });
  }, [session, loaderVisible]);

  useEffect(() => {
    if (userId) {
      // Re-read the cache first so it resolves against *this* user's slot
      // (rehydration otherwise only happens once at launch, which would skip
      // the cache when switching accounts mid-session), then refresh.
      (async () => {
        await useFinanceStore.persist.rehydrate();
        // hydrate() flushes any queue left over from a previous session before
        // fetching, so a launch that's already online still drains it — the
        // connectivity listener alone wouldn't, since no transition occurs.
        await hydrate();
        // Store purchases: listen, and confirm any left unconfirmed.
        startBilling();
      })();
    } else {
      reset();
      useAutoTxStore.getState().reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  if (initializing) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator color={Colors.primary} />
      </View>
    );
  }

  if (!session) {
    return <AuthScreen />;
  }

  // Dev link (the Play test version): accounts without access get the
  // request screen instead of the app.
  if (DEV_GATE && status === "loaded" && !plan.devAccess) {
    return <DevAccessScreen />;
  }

  // A failed load: no finish to play, the loader just goes.
  if (status === "error") {
    return (
      <View style={styles.loadingContainer}>
        <Ionicons name="cloud-offline-outline" size={40} color={Colors.textMuted} />
        {/* || not ??: a failed request can come back with an empty message. */}
        <Text style={styles.errorText}>{syncError || t("app.loadFailed")}</Text>
        <TouchableOpacity style={styles.retryBtn} onPress={() => hydrate()}>
          <Text style={styles.retryBtnText}>{t("common.retry")}</Text>
        </TouchableOpacity>
        {/* Never a dead end: whatever failed, you can still sign out. */}
        <TouchableOpacity onPress={() => useAuthStore.getState().signOut()} hitSlop={8}>
          <Text style={styles.errorText}>{t("settings.signOut")}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  // The loading screen lies over the app and plays its finish there, so the
  // app draws underneath at once instead of waiting for it.
  return (
    <View style={{ flex: 1 }}>
      {!waiting && <AppContent covered={loaderVisible} />}
      {loaderVisible && (
        // Above everything the app draws: the tour and the + button are
        // raised (Android elevation, web zIndex) and would show through.
        <View style={[StyleSheet.absoluteFill, styles.loaderLayer]}>
          <LoadingScreen
            note={slowLoad ? t("app.startingUp") : undefined}
            done={!waiting}
            welcome={!session.user.user_metadata?.tutorial_done}
            onFinished={() => setLoaderVisible(false)}
          />
        </View>
      )}
    </View>
  );
}

// Opens a transaction in the edit form from outside AppContent (the sync
// bar lives in the tab bar); AppContent sets it.
let openTransactionEditor: (transaction: Transaction) => void = () => {};

// Tapping the "couldn't sync" bar: names the first stuck transaction and why
// — missing/deleted data first (the user can fix that), else the server's
// own reason — and offers to open it for fixing; saving it re-sends it.
// Nothing transaction-specific to say: the general explanation.
async function explainFailedSync(failedCount: number) {
  const t = i18n.t.bind(i18n);
  const s = useFinanceStore.getState();
  const stuck = s.pendingOps.flatMap((op) => {
    if (op.status !== "failed" || op.kind === "delete") return [];
    const id = op.kind === "create" ? op.clientGeneratedId : op.transactionId;
    const tx = s.transactions.find((x) => x.id === id);
    if (!tx) return [];
    const categories = op.payload.type === "income" ? s.incomeCategories : s.expenseCategories;
    const problems = txProblems(op.payload, { categories, funds: s.fundCategories, goals: s.goals });
    return [{ tx, problems, error: op.error }];
  });
  const item = stuck.find((x) => x.problems.length > 0) ?? stuck.find((x) => x.error);
  if (!item) {
    await alertAsync(t("app.failedTitle"), t("app.failedInfo", { count: failedCount }));
    return;
  }
  const title = item.tx.title.trim() || t("transaction.thisOne");
  const message = item.problems.length
    ? t("app.cantSyncInfo", { title, problems: item.problems.map((p) => t(`txProblem.${p}`)).join(", ") })
    : t("app.cantSyncServer", { title, error: item.error });
  const fix = await confirmAsyncWithLabel(t("app.cantSyncTitle"), message, t("app.fix"), { destructive: false });
  if (fix) openTransactionEditor(item.tx);
}

// Status line above the tab bar. Offline and failed states get a colour so they
// actually get noticed, and are tappable for an explanation of what's at risk;
// routine background syncing stays quiet since it needs no action.
function SyncIndicator() {
  const status = useFinanceStore((s) => s.status);
  const syncError = useFinanceStore((s) => s.syncError);
  const isConnected = useFinanceStore((s) => s.isConnected);
  // Transactions plus category/fund/goal changes still to send.
  const pendingCount = useFinanceStore((s) => s.pendingOps.length + s.entityOps.length);
  const failedCount = useFinanceStore(
    (s) =>
      s.pendingOps.filter((o) => o.status === "failed").length + s.entityOps.filter((o) => o.status === "failed").length,
  );
  const Colors = useThemeColors();
  const styles = getThemedStyles(createStyles, Colors);
  const { t } = useTranslation();

  if (!isConnected) {
    return (
      <TouchableOpacity
        style={[styles.syncBar, styles.syncBarWarning]}
        activeOpacity={0.7}
        onPress={() =>
          alertAsync(
            t("common.offlineTitle"),
            pendingCount > 0
              ? t("app.unsyncedInfo", { count: pendingCount })
              : t("app.offlineInfo"),
          )
        }
      >
        <Ionicons name="cloud-offline-outline" size={13} color={Colors.warningText} />
        <Text style={[styles.syncText, styles.syncTextWarning]}>
          {pendingCount > 0
            ? t("app.offlineBar", { count: pendingCount })
            : t("app.offlineBarEmpty")}
        </Text>
        <Ionicons name="information-circle-outline" size={13} color={Colors.warningText} />
      </TouchableOpacity>
    );
  }

  if (failedCount > 0) {
    return (
      <TouchableOpacity
        style={[styles.syncBar, styles.syncBarError]}
        activeOpacity={0.7}
        onPress={() => explainFailedSync(failedCount)}
      >
        <Ionicons name="alert-circle-outline" size={13} color={Colors.errorText} />
        <Text style={[styles.syncText, styles.syncTextError]}>
          {t("app.failedBar", { count: failedCount })}
        </Text>
      </TouchableOpacity>
    );
  }

  if (pendingCount > 0) {
    return (
      <View style={styles.syncBar}>
        <Text style={styles.syncText}>
          {t("app.syncingCount", { count: pendingCount })}
        </Text>
      </View>
    );
  }

  if (status === "refreshing") {
    return (
      <View style={styles.syncBar}>
        <Text style={styles.syncText}>{t("app.syncing")}</Text>
      </View>
    );
  }

  if (syncError && status === "loaded") {
    return (
      <View style={styles.syncBar}>
        <Text style={styles.syncText}>{t("app.showingSaved")}</Text>
      </View>
    );
  }

  return null;
}

// Reproduces the app's original bottom nav UI (icons/labels on either side of
// a floating add button) on top of react-navigation's tab bar, so the visual
// design is unchanged even though the navigator now owns tab switching.
function CustomTabBar({
  state,
  navigation,
  onAddPress,
}: BottomTabBarProps & { onAddPress: () => void }) {
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  const Colors = useThemeColors();
  const styles = getThemedStyles(createStyles, Colors);

  // Labels stay on one line: a long one (Bulgarian "Напомняния", German
  // "Einstellungen") gets a smaller font sized to its share of the bar —
  // 4 equal shares beside the 80 px + button, 2 px padding each side.
  // Width estimate per character, in font sizes: generous on purpose (phone
  // browsers may enlarge text); Chinese/Japanese/Korean ones are full width.
  const { width } = useWindowDimensions();
  const itemWidth = (Math.min(width, CONTENT_MAX_WIDTH) - 80) / 4 - 4;
  const labelSize = (label: string) => {
    const ems = [...label].reduce((sum, ch) => sum + (/[⺀-鿿가-힯＀-￯]/.test(ch) ? 1.05 : 0.7), 0);
    return Math.max(8, Math.min(FONT.label, Math.floor((itemWidth / ems) * 2) / 2));
  };

  const renderItem = (index: number) => {
    const route = state.routes[index];
    const item = NAV_ITEMS.find((i) => i.name === route.name);
    if (!item) return null;
    const isFocused = state.index === index;

    const onPress = () => {
      tutorialEmit(`tab:${route.name}` as TutorialEvent);
      const event = navigation.emit({
        type: "tabPress",
        target: route.key,
        canPreventDefault: true,
      });
      if (!isFocused && !event.defaultPrevented) {
        navigation.navigate(route.name);
      }
    };

    return (
      <TouchableOpacity
        key={route.key}
        ref={tutorialTarget(`tab:${route.name}`) as any}
        style={styles.navItem}
        onPress={onPress}
        activeOpacity={0.7}
      >
        <Ionicons
          name={isFocused ? item.activeIcon : item.icon}
          size={22}
          color={isFocused ? Colors.primary : Colors.textMuted}
        />
        <NavLabel
          text={t(item.label)}
          size={labelSize(t(item.label))}
          style={[styles.navLabel, isFocused && styles.navLabelActive]}
        />
      </TouchableOpacity>
    );
  };

  return (
    <View>
      <SyncIndicator />
      <View style={[styles.bottomNav, { paddingBottom: Math.max(insets.bottom, 8) }]}>
        {/* Left side — Dashboard and Analytics */}
        <View style={styles.navSide}>{[0, 1].map(renderItem)}</View>

        {/* Center — FAB Button */}
        <View style={styles.navCenter} ref={tutorialTarget("fab")} collapsable={false}>
          <FABButton onPress={onAddPress} />
        </View>

        {/* Right side — Alerts and Settings */}
        <View style={styles.navSide}>{[2, 3].map(renderItem)}</View>
      </View>
    </View>
  );
}

// A tab's label on one line. Starts at the estimated size; on the web, if the
// browser still draws it wider than its share (e.g. phone text-size settings),
// it steps down half a pixel at a time until it fits. Phone apps shrink it
// themselves (adjustsFontSizeToFit).
function NavLabel({ text, size, style }: { text: string; size: number; style: StyleProp<TextStyle> }) {
  const ref = useRef<Text>(null);
  const [fit, setFit] = useState(size);
  useEffect(() => setFit(size), [size, text]);
  useLayoutEffect(() => {
    if (Platform.OS !== "web") return;
    const el = ref.current as unknown as HTMLElement | null;
    if (el && el.scrollWidth > el.clientWidth + 0.5 && fit > 7) setFit((f) => f - 0.5);
  }, [fit]);
  return (
    <Text ref={ref} style={[style, { fontSize: fit }]} numberOfLines={1} adjustsFontSizeToFit>
      {text}
    </Text>
  );
}

// covered: the loading screen still lies on top (see RootNavigator).
function AppContent({ covered }: { covered: boolean }) {
  const [showTransaction, setShowTransaction] = useState(false);
  const [categoriesModal, setCategoriesModal] = useState<CategoryTabType | null>(null);
  // Set only when categoriesModal was opened as a picker (from the
  // transaction form's "+New" button, via onOpenManager) rather than from Settings — stored as a
  // functional update since the value itself is a function.
  const [categoryPickHandler, setCategoryPickHandler] = useState<((id: string) => void) | null>(
    null,
  );
  // Set when the manager should open straight into editing this category,
  // instead of the list — holding a chip in the transaction form does this.
  const [categoryInitialEditId, setCategoryInitialEditId] = useState<string | undefined>(
    undefined,
  );
  const [showImportCsv, setShowImportCsv] = useState(false);
  const [selectedTransaction, setSelectedTransaction] =
    useState<Transaction | null>(null);
  const [editTransaction, setEditTransaction] = useState<Transaction | null>(
    null,
  );
  const { addTransaction } = useFinanceStore();
  const Colors = useThemeColors();
  const styles = getThemedStyles(createStyles, Colors);

  // Stable reference (empty deps, setters are stable) for the same reason
  // setSelectedTransaction is passed directly below — a fresh arrow function
  // here on every AppContent render would defeat SwipeableTransactionRow's
  // row-level React.memo everywhere it's used (Dashboard's recent list, Top
  // Expenses, and Analytics), same class of bug fixed for onPress earlier.
  const handleEditTransaction = useCallback((transaction: Transaction) => {
    setEditTransaction(transaction);
    setShowTransaction(true);
  }, []);
  openTransactionEditor = handleEditTransaction;

  // Same reasoning as handleEditTransaction, for the rest of the props the
  // tab screens take: opening any modal from a tab changes AppContent's own
  // state, which re-runs this render — a fresh inline closure per render
  // made every screen's props "change" each time, so all three tab screens
  // (Analytics with its hundreds of rows included) re-rendered just to
  // open a modal that has nothing to do with them. The screens are React.memo'd,
  // and these stable references are what let that actually skip.
  const handleHoldEditCategory = useCallback((type: CategoryTabType, id: string) => {
    setCategoryInitialEditId(id);
    setCategoriesModal(type);
  }, []);
  const handleOpenCategoryPicker = useCallback(
    (type: CategoryTabType, onPicked: (id: string) => void) => {
      setCategoryPickHandler(() => onPicked);
      setCategoriesModal(type);
    },
    [],
  );
  const handleOpenCategories = useCallback((type: CategoryTabType) => setCategoriesModal(type), []);
  const handleOpenImport = useCallback(() => setShowImportCsv(true), []);
  // Straight into the "new fund" form (the Dashboard's add card).
  const handleAddFund = useCallback(() => handleHoldEditCategory("fund", "new"), [handleHoldEditCategory]);

  useAlertsMonitor();
  useDailyReminderSync();
  useAutoTx();
  // The web push subscription carries the notices' texts in the app's language.
  const { i18n: i18nInstance } = useTranslation();
  const notificationsEnabled = useFinanceStore((s) => s.notificationsEnabled);
  useEffect(() => syncPush(notificationsEnabled), [i18nInstance.language, notificationsEnabled]);
  // A detected card payment being added: Add transaction opens filled in.
  const opening = useAutoTxStore((s) => s.opening);
  useEffect(() => {
    if (!opening) return;
    setEditTransaction(null);
    setShowTransaction(true);
  }, [opening]);
  const draft = useMemo(
    () =>
      opening && {
        title: opening.merchant,
        amount: opening.amount ? Number(opening.amount) : null,
        date: new Date(opening.occurred_at),
        fundCategory: opening.fund_category_id,
      },
    [opening],
  );
  useTutorialAutoStart();
  useJoinFromLink();
  // Offers and the trial-end screen; never while the new-transaction form is open.
  useOffersEngine(showTransaction);
  const premiumOpenings = usePremiumStore((s) => s.openings);
  // What's new waits while the Premium screen (e.g. the trial notice) is up.
  const premiumOpen = usePremiumStore((s) => s.modal !== null);

  // The "nothing added in a while" tip's button opens the new-transaction form.
  useEffect(() => {
    setTipAddOpener(() => {
      setEditTransaction(null);
      setShowTransaction(true);
    });
    return () => setTipAddOpener(null);
  }, []);

  return (
    <View style={styles.container}>
      <Tab.Navigator
        tabBar={(props) => (
          <CustomTabBar
            {...props}
            onAddPress={() => {
              setEditTransaction(null);
              setShowTransaction(true);
              tutorialEmit("addOpened");
            }}
          />
        )}
        screenOptions={{
          headerShown: false,
          transitionSpec: FADE_TRANSITION_SPEC,
          sceneStyleInterpolator: SceneStyleInterpolators.forFade,
        }}
      >
        <Tab.Screen name="Dashboard">
          {() => (
            <DashboardScreen
              // setSelectedTransaction directly, not a wrapping arrow — a
              // fresh closure here on every AppContent render (e.g. from
              // any modal's own state changing) would propagate down and
              // defeat TransactionList's row-level React.memo every time,
              // since useState's setter is otherwise referentially stable.
              onTransactionPress={setSelectedTransaction}
              onEditTransaction={handleEditTransaction}
              onNavigateToAnalytics={navigateToAnalytics}
              onAddFund={handleAddFund}
            />
          )}
        </Tab.Screen>
        {/* lazy: false — mounts this at app startup instead of on first tap.
            Rendering ~280 unvirtualized transaction rows is a genuine
            one-time cost; this just moves it to happen quietly in the
            background while Dashboard is already on screen, rather than
            right when the user switches to this tab. */}
        <Tab.Screen name="Analytics" options={{ lazy: false }}>
          {({ route }) => (
            <AnalyticsScreen
              initialFilter={route.params?.filter ?? null}
              onTransactionPress={setSelectedTransaction}
              onHoldEditCategory={handleHoldEditCategory}
              onEditTransaction={handleEditTransaction}
              onOpenCategoryPicker={handleOpenCategoryPicker}
            />
          )}
        </Tab.Screen>
        <Tab.Screen name="Alerts" component={AlertsScreen} />
        <Tab.Screen name="Settings">
          {() => (
            <SettingsScreen
              onOpenCategories={handleOpenCategories}
              onOpenImport={handleOpenImport}
            />
          )}
        </Tab.Screen>
      </Tab.Navigator>

      <AddTransactionModal
        visible={showTransaction}
        editTransaction={editTransaction}
        draft={draft}
        onClose={() => {
          setShowTransaction(false);
          setEditTransaction(null);
          useAutoTxStore.setState({ opening: null });
        }}
        onOpenManager={(type, onPicked, initialEditId) => {
          setCategoryPickHandler(() => onPicked);
          setCategoryInitialEditId(initialEditId);
          setCategoriesModal(type);
        }}
        onSave={async (type, amount, category, fundCategory, title, note, date, goalId) => {
          // Errors propagate to AddTransactionModal's handleSave, which keeps
          // the modal open (with the entered data intact) so the user can retry.
          await addTransaction({
            title,
            type,
            amount,
            category,
            fundCategory,
            note,
            date,
            goalId,
          });
          setShowTransaction(false);
          // Added from a detected payment: it's done waiting.
          const added = useAutoTxStore.getState().opening;
          if (added) {
            useAutoTxStore.setState({ opening: null });
            void useAutoTxStore.getState().dismiss(added.id).catch(() => {});
          }
        }}
      />
      <CategoriesModal
        visible={categoriesModal !== null}
        initialType={categoriesModal ?? "expense"}
        initialEditId={categoryInitialEditId}
        onClose={() => {
          setCategoriesModal(null);
          setCategoryPickHandler(null);
          setCategoryInitialEditId(undefined);
        }}
        onPick={
          categoryPickHandler
            ? (id) => {
                categoryPickHandler(id);
                setCategoriesModal(null);
                setCategoryPickHandler(null);
                setCategoryInitialEditId(undefined);
              }
            : undefined
        }
      />
      <ImportCsvModal visible={showImportCsv} onClose={() => setShowImportCsv(false)} />
      {/* Re-created on every opening, so it lands above whatever sheet or
          dialog is already open (a web modal stacks by when it was created). */}
      <PremiumModal key={premiumOpenings} />
      <MonthlyReportModal />
      <WhatsNewModal blocked={premiumOpen} />
      <AutoTransactionsModal />
      <KeepWithinLimitsModal />
      <NamePromptModal hidden={covered} />
      <CurrencyPromptModal />

      <TransactionDetailModal
        transaction={selectedTransaction}
        onClose={() => setSelectedTransaction(null)}
        onEdit={(transaction) => {
          setSelectedTransaction(null);
          setEditTransaction(transaction);
          setShowTransaction(true);
        }}
      />

      {/* Last, so the tour's dimming sits above the screens and tab bar. */}
      <TutorialOverlay host="app" />
    </View>
  );
}

// An invite link opened on the web (…/?join=TOKEN): the token is kept
// through signing in (also a Google sign-in, which leaves the page), then
// used once the account's data has loaded. On the phone apps invites are
// pasted in Settings → Books until store links can open the app.
const JOIN_KEY = "fitrack.pendingJoin";
if (Platform.OS === "web" && typeof window !== "undefined") {
  const token = new URLSearchParams(window.location.search).get("join");
  if (token) {
    try {
      localStorage.setItem(JOIN_KEY, token);
    } catch {
      // Storage blocked: the link just doesn't join.
    }
    const url = new URL(window.location.href);
    url.searchParams.delete("join");
    window.history.replaceState({}, "", url.pathname + url.search + url.hash);
  }
}

function useJoinFromLink() {
  const userId = useAuthStore((s) => s.session?.user.id);
  const status = useFinanceStore((s) => s.status);
  const { t } = useTranslation();
  useEffect(() => {
    if (Platform.OS !== "web" || !userId || status !== "loaded") return;
    let token: string | null = null;
    try {
      token = localStorage.getItem(JOIN_KEY);
      localStorage.removeItem(JOIN_KEY);
    } catch {
      return;
    }
    if (!token) return;
    useFinanceStore
      .getState()
      .joinBook(token)
      .then((book) => alertAsync(t("books.joinedTitle", { name: bookName(book, t) }), t("books.joinedMessage")))
      .catch((err) => alertAsync(t("books.joinFailed"), bookError(err, t)));
  }, [userId, status, t]);
}

// Starts the app tour once for a brand-new account: signed in, named (the
// name prompt comes first), data loaded, no transactions yet, and not
// already toured (remembered on the account). Anyone can replay it from
// Settings.
function useTutorialAutoStart() {
  const user = useAuthStore((s) => s.session?.user);
  const status = useFinanceStore((s) => s.status);
  const startTutorial = useTutorialStore((s) => s.start);
  const checkedFor = useRef<string | null>(null);

  useEffect(() => {
    setTutorialNavigator(() => {
      if (navigationRef.isReady()) navigationRef.navigate("Dashboard");
    });
  }, []);

  useEffect(() => {
    if (!user || status !== "loaded" || !accountName(user)) return;
    if (checkedFor.current === user.id) return;
    checkedFor.current = user.id;
    const isNew =
      !user.user_metadata?.tutorial_done && useFinanceStore.getState().transactions.length === 0;
    if (!isNew) {
      useTutorialStore.getState().setChecked();
      return;
    }
    // Their currency: from where the phone is, if we can tell; otherwise
    // they're asked right after the tour.
    const currency = detectCurrency();
    const finance = useFinanceStore.getState();
    if (!currency) useTutorialStore.getState().setAskCurrency(true);
    else if (currency !== finance.settings.currency) {
      finance.updateSettings({ currency }).catch(() => {});
    }
    startTutorial();
    useTutorialStore.getState().setChecked();
  }, [user, status]);
}

function createStyles(Colors: ColorsType) {
  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: Colors.surface,
    },
    loaderLayer: {
      zIndex: 10000,
      elevation: 100,
    },
    loadingContainer: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      gap: 12,
      backgroundColor: Colors.surface,
      paddingHorizontal: 32,
    },
    errorText: {
      fontSize: FONT.small,
      color: Colors.textSecondary,
      textAlign: "center",
    },
    retryBtn: {
      paddingHorizontal: 20,
      paddingVertical: 10,
      borderRadius: 10,
      backgroundColor: Colors.primary,
    },
    retryBtnText: {
      fontSize: FONT.body,
      fontWeight: "600",
      color: "#fff",
    },
    syncBar: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingVertical: 4,
      paddingHorizontal: 16,
      backgroundColor: Colors.surfaceSecondary,
      borderTopWidth: 0.5,
      borderTopColor: Colors.border,
    },
    syncBarWarning: {
      backgroundColor: Colors.warningBg,
      borderTopColor: Colors.warningText + "40",
      paddingVertical: 7,
    },
    syncBarError: {
      backgroundColor: Colors.errorBg,
      borderTopColor: Colors.errorText + "40",
      paddingVertical: 7,
    },
    syncText: {
      fontSize: FONT.label,
      color: Colors.textMuted,
      textAlign: "center",
    },
    syncTextWarning: {
      fontSize: FONT.small,
      fontWeight: "600",
      color: Colors.warningText,
    },
    syncTextError: {
      fontSize: FONT.small,
      fontWeight: "600",
      color: Colors.errorText,
    },
    bottomNav: {
      flexDirection: "row",
      // Top-aligned: a label wrapping to two lines makes its side taller,
      // and centering would then lift that side's icons above the others'.
      alignItems: "flex-start",
      backgroundColor: Colors.surface,
      borderTopWidth: 0.5,
      borderTopColor: Colors.border,
      paddingBottom: 8,
      paddingTop: 6,
      paddingHorizontal: 8,
    },
    navSide: {
      flex: 1,
      flexDirection: "row",
      justifyContent: "space-around",
    },
    navCenter: {
      width: 80,
      alignSelf: "center",
      alignItems: "center",
      justifyContent: "center",
    },
    // Equal shares of each side, so a long label (Bulgarian "Напомняния",
    // German "Einstellungen") can't squeeze its neighbour or run off screen
    // — its font shrinks to fit its own share instead (see labelSize).
    navItem: {
      flex: 1,
      alignItems: "center",
      gap: 2,
      paddingHorizontal: 2,
    },
    navLabel: {
      fontSize: FONT.label,
      textAlign: "center",
      maxWidth: "100%", // its tab's share: measured against it (NavLabel)
      color: Colors.textMuted,
    },
    navLabelActive: {
      color: Colors.primary,
      fontWeight: "500",
    },
  });
}
