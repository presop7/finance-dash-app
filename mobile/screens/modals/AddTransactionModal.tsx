import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ActivityIndicator,
  InputAccessoryView,
} from "react-native";
import Modal from "../../components/AppModal";
import { useCallback, useEffect, useRef, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ColorsType } from "../../constants/colors";
import { FIELD_BOX, FIELD_INPUT } from "../../constants/styles";
import { useThemeColors, getThemedStyles } from "../../hooks/useThemeColors";
import { useDeferredReady } from "../../hooks/useDeferredReady";
import { CategoryPickerSkeleton, ChipRowSkeleton } from "../../components/Skeleton";
import CategoryPicker from "../../components/CategoryPicker";
import FundCategoryPicker from "../../components/FundCategoryPicker";
import type { CategoryTabType } from "./CategoriesModal";
import DateTimeFields from "../../components/DateTimeFields";
import { useFinanceStore, Transaction } from "../../store/useFinanceStore";
import { confirmAsync, confirmAsyncWithLabel, alertAsync } from "../../utils/confirm";
import ModalCloseButton from "../../components/ModalCloseButton";
import TutorialOverlay from "../../components/TutorialOverlay";
import {
  scrollIntoView,
  tutorialEmit,
  useTutorialStore,
  useTutorialTarget,
} from "../../store/useTutorialStore";
import { CONTENT_MAX_WIDTH } from "../../constants/layout";
import { useTranslation } from "react-i18next";
import FieldIcon from "../../components/FieldIcon";
import { FONT } from "../../constants/typography";
import { isDemoId } from "../../utils/demoTransactions";
import { goalSpent } from "../../utils/goals";
import { sortItems, txProblems } from "../../utils/categorySort";
import { useUsage } from "../../hooks/useUsage";
import { FREE } from "../../constants/plan";
import { requirePremium } from "../../store/usePremiumStore";
import { bookColor, bookName } from "../../utils/books";

type TransactionType = "expense" | "income";

type AddTransactionModalProps = {
  visible: boolean;
  onClose: () => void;
  onSave: (
    type: TransactionType,
    amount: number,
    category: string,
    fundCategory: string,
    title: string,
    note: string,
    date: Date,
    goalId?: string,
  ) => Promise<void>;
  // Takes a callback: if the user picks an existing category/fund directly
  // from the manager instead of adding a new one, this modal's own
  // selection updates with it and the manager closes itself. The optional
  // initialEditId opens the manager straight into editing that item (holding
  // a chip), or "new" straight into creating one (the category "+New").
  // `type` is the tab it opens on: this form's expense/income, or "fund".
  onOpenManager: (
    type: CategoryTabType,
    onPicked: (id: string) => void,
    initialEditId?: string,
  ) => void;
  // When set, the modal edits this transaction instead of creating a new one.
  editTransaction?: Transaction | null;
  // A new transaction started from a detected card payment: these fields
  // come filled in (the fund only if it's in the open book).
  draft?: { title: string; amount: number | null; date: Date; fundCategory: string | null } | null;
};

export default function AddTransactionModal({
  visible,
  onClose,
  onSave,
  onOpenManager,
  editTransaction,
  draft,
}: AddTransactionModalProps) {
  const {
    expenseCategories,
    incomeCategories,
    fundCategories,
    updateTransaction,
    deleteTransaction,
    settings,
    goals,
    transactions,
    categoryOrder,
    fundCardOrder,
    autoOrderByLastUsed,
    markUsed,
  } = useFinanceStore();
  const u = useUsage();
  const Colors = useThemeColors();
  const { t } = useTranslation();
  const styles = getThemedStyles(createStyles, Colors);

  const isEditing = Boolean(editTransaction);
  const insets = useSafeAreaInsets();
  const openBook = useFinanceStore((s) => s.books.find((b) => b.id === s.activeBookId));

  const [type, setType] = useState<TransactionType>("expense");
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [showNumpad, setShowNumpad] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState("");
  const [selectedFundCategory, setSelectedFundCategory] = useState(fundCategories[0]?.id ?? "");
  const [note, setNote] = useState("");
  const [date, setDate] = useState(new Date());
  const [saving, setSaving] = useState(false);
  // An expense can be paid from a savings goal ("От цел"): goals still being
  // saved for, plus the one this expense already uses when editing.
  const [goalId, setGoalId] = useState<string | undefined>(undefined);
  // Required hints for title/amount show once the field was left empty (or
  // Save was tried); category/fund ones whenever nothing is selected.
  const [titleTouched, setTitleTouched] = useState(false);
  const [amountTouched, setAmountTouched] = useState(false);
  const [saveTried, setSaveTried] = useState(false);
  // A new transaction picks the first chip as soon as the lists are there —
  // until the user unselects one themselves.
  const autoPick = useRef(true);

  // Chains title -> amount -> category search on the keyboard's own
  // next/enter key, so filling out the mandatory fields for a new
  // transaction doesn't need switching to the touchscreen between each one.
  // The category/fund chip rows are by far the most expensive part of this
  // modal to mount — the light shell (header, type toggle, title, amount,
  // Save) renders immediately so the slide-in stays smooth, and the chips
  // mount once it's settled, with skeletons standing in meanwhile.
  const ready = useDeferredReady(visible);
  const titleInputRef = useRef<TextInput>(null);

  // New transaction only — editing pre-fills the form instead, where jumping
  // straight to focusing the title would just be in the way. Waits for the
  // chips to mount first so the keyboard's own animation doesn't collide
  // with that heavier work.
  // Not during the app tour: the keyboard would cover what it's explaining.
  useEffect(() => {
    if (ready && !editTransaction && !draft && !useTutorialStore.getState().active) {
      titleInputRef.current?.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
  const amountInputRef = useRef<TextInput>(null);
  const categorySearchRef = useRef<TextInput>(null);

  // App-tour spots inside this sheet.
  const scrollRef = useRef<ScrollView>(null);
  const scrollTo = useCallback((view: View) => scrollIntoView(scrollRef, view, 20), []);
  const typeTargetRef = useTutorialTarget("add:type", scrollTo);
  const fieldsTargetRef = useTutorialTarget("add:fields", scrollTo);
  const categoryTargetRef = useTutorialTarget("add:category", scrollTo);
  const fundTargetRef = useTutorialTarget("add:fund", scrollTo);
  const sheetTargetRef = useTutorialTarget("add:sheet");
  const AMOUNT_ACCESSORY_ID = "amountAccessory";

  const isExpense = type === "expense";
  const realTransactions = transactions.filter((tx) => !isDemoId(tx.id));
  const goalChoices = goals.filter((g) => g.id === goalId || !goalSpent(g, realTransactions));
  const activeColor = isExpense ? Colors.expense : Colors.income;
  const categories = isExpense ? expenseCategories : incomeCategories;

  // The first chip of each strip, in the order it shows (last used first,
  // or the user's own order — Category settings). Skips "Unassigned" unless
  // it's all there is, so a fresh form doesn't start on the save warning.
  const sortMode = autoOrderByLastUsed ? "lastUsed" : "custom";
  const pickFirst = (sorted: { id: string; locked?: boolean }[]) =>
    (sorted.find((x) => !x.locked) ?? sorted[0])?.id ?? "";
  const firstCategory = (list: typeof categories) =>
    pickFirst(sortItems(list, sortMode, categoryOrder, u, (c) => c.label));
  const firstFund = () => pickFirst(sortItems(fundCategories, sortMode, fundCardOrder, u, (f) => f.name));

  // Prefill the form when opened in edit mode; default to the first chip
  // (real backend ids, not a hardcoded slug) for a new one.
  useEffect(() => {
    if (!visible) return;
    autoPick.current = !editTransaction;
    if (editTransaction) {
      setType(editTransaction.type);
      setTitle(editTransaction.title);
      setAmount(editTransaction.amount.toString());
      setSelectedCategory(editTransaction.category);
      setSelectedFundCategory(editTransaction.fundCategory);
      setNote(editTransaction.note);
      setDate(new Date(editTransaction.date));
      setGoalId(editTransaction.goalId);
    } else {
      setSelectedCategory(firstCategory(expenseCategories));
      const draftFund = draft?.fundCategory && fundCategories.some((f) => f.id === draft.fundCategory) ? draft.fundCategory : null;
      setSelectedFundCategory(draftFund ?? firstFund());
      if (draft) {
        setTitle(draft.title);
        if (draft.amount) setAmount(draft.amount.toString());
        setDate(new Date(draft.date));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, editTransaction, draft]);

  // Never hold an id that isn't a chip on screen: one deleted meanwhile (or
  // already gone when editing) is cleared so its row asks for a new pick; an
  // empty one is filled once the lists arrive (opened before they loaded).
  useEffect(() => {
    if (!visible) return;
    if (selectedCategory && !categories.some((c) => c.id === selectedCategory)) setSelectedCategory("");
    else if (!selectedCategory && autoPick.current) setSelectedCategory(firstCategory(categories));
    if (selectedFundCategory && !fundCategories.some((f) => f.id === selectedFundCategory)) setSelectedFundCategory("");
    else if (!selectedFundCategory && autoPick.current) setSelectedFundCategory(firstFund());
    if (goalId && !goals.some((g) => g.id === goalId)) setGoalId(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, categories, fundCategories, goals, selectedCategory, selectedFundCategory, goalId]);

  // Tapping the selected chip again unselects it.
  // Straight into creating a fund — free users at the limit get the Premium
  // screen instead, the same check as the manager's own "add" button.
  const newFund = () => {
    const own = fundCategories.filter((f) => !f.locked).length;
    if (own >= FREE.funds && !requirePremium("funds")) return;
    onOpenManager("fund", setSelectedFundCategory, "new");
  };

  const toggleCategory = (id: string) => {
    autoPick.current = false;
    setSelectedCategory((cur) => (cur === id ? "" : id));
  };
  const toggleFund = (id: string) => {
    autoPick.current = false;
    setSelectedFundCategory((cur) => (cur === id ? "" : id));
  };

  // Reset form
  const handleClose = () => {
    setType("expense");
    setTitle("");
    setAmount("");
    setShowNumpad(false);
    setSelectedCategory("");
    setSelectedFundCategory("");
    setNote("");
    setDate(new Date());
    setGoalId(undefined);
    setTitleTouched(false);
    setAmountTouched(false);
    setSaveTried(false);
    onClose();
    useTutorialStore.getState().addSheetClosed();
  };

  // Switch type
  const handleTypeSwitch = (newType: TransactionType) => {
    setType(newType);
    const list = newType === "expense" ? expenseCategories : incomeCategories;
    setSelectedCategory(firstCategory(list));
  };

  const showRequired = {
    title: !title.trim() && (titleTouched || saveTried),
    amount: !(parseFloat(amount) > 0) && (amountTouched || saveTried),
    category: ready && !selectedCategory,
    fund: ready && !selectedFundCategory,
  };

  // Save: says what's missing instead of saving something the server would
  // refuse, and asks first when the category or fund is still "Unassigned".
  const handleSave = async () => {
    if (saving) return;
    const parsedAmount = parseFloat(amount);
    const problems = txProblems(
      {
        title,
        amount: parsedAmount,
        category: selectedCategory,
        fundCategory: selectedFundCategory,
        date,
        goalId: isExpense ? goalId : undefined,
      },
      { categories, funds: fundCategories, goals },
    );
    if (problems.length > 0) {
      setSaveTried(true);
      await alertAsync(
        t("addTx.missingTitle"),
        t("addTx.missingInfo", { problems: problems.map((p) => t(`txProblem.${p}`)).join(", ") }),
      );
      return;
    }
    const catUnassigned = categories.find((c) => c.id === selectedCategory)?.locked;
    const fundUnassigned = fundCategories.find((f) => f.id === selectedFundCategory)?.locked;
    if (catUnassigned || fundUnassigned) {
      const ok = await confirmAsyncWithLabel(
        t("addTx.unassignedTitle"),
        t(
          catUnassigned && fundUnassigned
            ? "addTx.unassignedBoth"
            : catUnassigned
              ? "addTx.unassignedCategory"
              : "addTx.unassignedFund",
        ),
        t("addTx.saveAnyway"),
        { destructive: false },
      );
      if (!ok) return;
    }

    setSaving(true);
    try {
      if (isEditing && editTransaction) {
        await updateTransaction(editTransaction.id, {
          type,
          amount: parsedAmount,
          category: selectedCategory,
          fundCategory: selectedFundCategory,
          title,
          note,
          date,
          goalId: isExpense ? goalId : undefined,
        });
      } else {
        await onSave(
          type,
          parsedAmount,
          selectedCategory,
          selectedFundCategory,
          title,
          note,
          date,
          isExpense ? goalId : undefined,
        );
        tutorialEmit("transactionSaved");
      }
      markUsed([selectedCategory, selectedFundCategory]);
      handleClose();
    } catch (err) {
      await alertAsync(
        t("addTx.saveFailed"),
        err instanceof Error ? err.message : t("common.somethingWrong"),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editTransaction) return;
    const ok = await confirmAsync(
      t("transaction.deleteTitle"),
      t("transaction.deleteConfirm", { title: editTransaction.title || t("transaction.thisOne") }),
    );
    if (!ok) return;
    try {
      await deleteTransaction(editTransaction.id);
      handleClose();
    } catch (err) {
      await alertAsync(
        t("transaction.deleteFailed"),
        err instanceof Error ? err.message : t("common.somethingWrong"),
      );
    }
  };

  // Numpad handler
  const handleNumpadPress = (key: string) => {
    if (key === "done") {
      setShowNumpad(false);
      return;
    }
    if (key === "delete") {
      setAmount((prev) => prev.slice(0, -1));
      return;
    }
    if (key === "." && amount.includes(".")) return;
    if (amount.split(".")[1]?.length >= 2) return;
    setAmount((prev) => prev + key);
  };

  const numpadKeys = [
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
    "9",
    ".",
    "0",
    "delete",
  ];

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent={true}
      onRequestClose={handleClose}
    >
      <View style={styles.root}>
        {/* Background overlay — closes numpad or modal */}
        <Pressable
          style={styles.overlay}
          onPress={() => {
            if (showNumpad) {
              setShowNumpad(false);
            } else {
              handleClose();
            }
          }}
        />

        {/* android.softwareKeyboardLayoutMode isn't set in app.json, so
            Android has no native window-resize to lean on here — "height"
            drives the push-up directly instead of assuming one exists. */}
        <KeyboardAvoidingView
          style={styles.keyboardAvoider}
          // On web a plain empty View still captures clicks (unlike native,
          // which lets them fall through to a sibling with no handler), so
          // this otherwise-invisible full-screen wrapper was swallowing taps
          // meant for the overlay behind it — box-none excludes itself from
          // hit testing while keeping the sheet inside it tappable.
          pointerEvents="box-none"
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
        <View
          ref={sheetTargetRef}
          collapsable={false}
          style={[
            styles.sheet,
            { paddingBottom: Math.max(insets.bottom, 16) + 16 },
          ]}
        >
          {/* Handle */}
          <View style={styles.handle} />

          {/* Header */}
          <View style={styles.header}>
            <View style={styles.titleBox}>
              <Text style={styles.title}>
                {isEditing ? t("addTx.editTitle") : t("addTx.newTitle")}
              </Text>
              {/* Not Personal: say which book, in its colour (last check before saving). */}
              {openBook && !openBook.is_personal && (
                <Text style={[styles.addingTo, { color: bookColor(openBook, Colors.primary) }]} numberOfLines={1}>
                  {t("books.addingTo", { name: bookName(openBook, t) })}
                </Text>
              )}
            </View>
            <ModalCloseButton onPress={handleClose} />
          </View>

          <ScrollView
            ref={scrollRef}
            style={styles.scrollArea}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {/* Type Toggle */}
            <View style={styles.typeToggle} ref={typeTargetRef} collapsable={false}>
              <TouchableOpacity
                style={[
                  styles.toggleOption,
                  isExpense && { backgroundColor: Colors.expense },
                ]}
                onPress={() => handleTypeSwitch("expense")}
              >
                <Ionicons
                  name="arrow-up-circle-outline"
                  size={16}
                  color={isExpense ? "#fff" : Colors.textMuted}
                />
                <Text
                  style={[
                    styles.toggleText,
                    isExpense
                      ? styles.toggleActiveText
                      : styles.toggleInactiveText,
                  ]}
                >
                  {t("common.expense")}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.toggleOption,
                  !isExpense && { backgroundColor: Colors.income },
                ]}
                onPress={() => handleTypeSwitch("income")}
              >
                <Ionicons
                  name="arrow-down-circle-outline"
                  size={16}
                  color={!isExpense ? "#fff" : Colors.textMuted}
                />
                <Text
                  style={[
                    styles.toggleText,
                    !isExpense
                      ? styles.toggleActiveText
                      : styles.toggleInactiveText,
                  ]}
                >
                  {t("common.incomeOne")}
                </Text>
              </TouchableOpacity>
            </View>

            {/* Title + amount (one spot for the app tour) */}
            <View ref={fieldsTargetRef} collapsable={false}>
            {/* Title Input */}
            <View style={styles.fieldContainer}>
              <FieldIcon name="text-outline" />
              <TextInput
                ref={titleInputRef}
                style={styles.fieldInput}
                placeholder={t("addTx.titlePlaceholder")}
                placeholderTextColor={Colors.textMuted}
                value={title}
                onChangeText={setTitle}
                onFocus={() => setShowNumpad(false)}
                onBlur={() => setTitleTouched(true)}
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => amountInputRef.current?.focus()}
              />
            </View>
            {showRequired.title && <Text style={styles.requiredText}>{t("addTx.required")}</Text>}

            {/* Amount Field — typeable directly, with an optional tap-numpad for touch */}
            <View
              style={[
                styles.fieldContainer,
                showNumpad && { borderColor: activeColor },
              ]}
            >
              <FieldIcon name="cash-outline" color={amount ? activeColor : Colors.textMuted} />
              {amount ? (
                <Text style={[styles.amountSign, { color: activeColor }]}>
                  {isExpense ? "-" : "+"}
                </Text>
              ) : null}
              <TextInput
                ref={amountInputRef}
                style={[
                  styles.amountFieldText,
                  { color: amount ? activeColor : Colors.textMuted },
                ]}
                placeholder={t("addTx.amountPlaceholder")}
                placeholderTextColor={Colors.textMuted}
                keyboardType="decimal-pad"
                value={amount}
                onChangeText={(text) => {
                  const cleaned = text.replace(/[^0-9.]/g, "");
                  if (cleaned.split(".").length > 2) return;
                  setAmount(cleaned);
                }}
                onFocus={() => setShowNumpad(false)}
                onBlur={() => setAmountTouched(true)}
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => categorySearchRef.current?.focus()}
                // decimal-pad has no return key on iOS at all, so
                // onSubmitEditing above never fires there — this attaches a
                // "Next" bar above the keyboard as the equivalent affordance.
                // Android's decimal-pad does show a usable enter/next key,
                // so onSubmitEditing alone covers it there.
                inputAccessoryViewID={Platform.OS === "ios" ? AMOUNT_ACCESSORY_ID : undefined}
              />
              {amount ? <Text style={styles.amountSuffix}>{settings.currency}</Text> : null}
              {amount ? (
                <TouchableOpacity onPress={() => setAmount("")}>
                  <Ionicons
                    name="close-circle"
                    size={18}
                    color={Colors.textMuted}
                  />
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity onPress={() => setShowNumpad((v) => !v)}>
                <Ionicons
                  name="keypad-outline"
                  size={18}
                  color={showNumpad ? activeColor : Colors.textMuted}
                />
              </TouchableOpacity>
            </View>
            {showRequired.amount && <Text style={styles.requiredText}>{t("addTx.required")}</Text>}
            </View>

            {Platform.OS === "ios" && (
              <InputAccessoryView nativeID={AMOUNT_ACCESSORY_ID}>
                <View style={styles.accessoryBar}>
                  <TouchableOpacity onPress={() => categorySearchRef.current?.focus()}>
                    <Text style={[styles.accessoryNextText, { color: activeColor }]}>{t("common.next")}</Text>
                  </TouchableOpacity>
                </View>
              </InputAccessoryView>
            )}

            {/* Numpad — only shown when amount field is tapped */}
            {showNumpad && (
              <View style={styles.numpad}>
                {numpadKeys.map((key) => (
                  <TouchableOpacity
                    key={key}
                    style={styles.numpadKey}
                    onPress={() => handleNumpadPress(key)}
                    activeOpacity={0.6}
                  >
                    {key === "delete" ? (
                      <Ionicons
                        name="backspace-outline"
                        size={20}
                        color={Colors.textSecondary}
                      />
                    ) : (
                      <Text style={styles.numpadText}>{key}</Text>
                    )}
                  </TouchableOpacity>
                ))}

                {/* Done button spans full width */}
                <TouchableOpacity
                  style={[styles.numpadDone, { backgroundColor: activeColor }]}
                  onPress={() => setShowNumpad(false)}
                >
                  <Text style={styles.numpadDoneText}>{t("common.done")}</Text>
                </TouchableOpacity>
              </View>
            )}

            {/* Category */}
            <View ref={categoryTargetRef} collapsable={false}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionLabel}>{t("addTx.category")}</Text>
              <TouchableOpacity
                style={styles.manageCatBtn}
                onPress={() => onOpenManager(type, setSelectedCategory, "new")}
              >
                <Ionicons name="add" size={14} color={Colors.primary} />
                <Text style={styles.manageCatText}>{t("addTx.newCategory")}</Text>
              </TouchableOpacity>
            </View>

            {ready ? (
              <CategoryPicker
                categories={categories}
                selected={selectedCategory}
                onSelect={toggleCategory}
                onHoldEdit={(id) => onOpenManager(type, setSelectedCategory, id)}
                searchInputRef={categorySearchRef}
              />
            ) : (
              <CategoryPickerSkeleton />
            )}
            {showRequired.category && <Text style={styles.requiredText}>{t("addTx.required")}</Text>}
            </View>

            {/* Fund Category */}
            <View ref={fundTargetRef} collapsable={false}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionLabel}>{t("addTx.fund")}</Text>
              <TouchableOpacity
                style={styles.manageCatBtn}
                onPress={newFund}
              >
                <Ionicons name="add" size={14} color={Colors.primary} />
                <Text style={styles.manageCatText}>{t("addTx.newFund")}</Text>
              </TouchableOpacity>
            </View>

            {ready ? (
              <FundCategoryPicker
                fundCategories={fundCategories}
                selected={selectedFundCategory}
                onSelect={toggleFund}
                onAdd={newFund}
                onHoldEdit={(id) => onOpenManager("fund", setSelectedFundCategory, id)}
              />
            ) : (
              <ChipRowSkeleton count={4} />
            )}
            {showRequired.fund && <Text style={styles.requiredText}>{t("addTx.required")}</Text>}
            </View>

            {/* Paid from a savings goal: marks the goal as used. */}
            {isExpense && goalChoices.length > 0 && (
              <>
                <Text style={[styles.sectionLabel, styles.goalLabel]}>{t("goals.fromGoal")}</Text>
                <View style={styles.goalChips}>
                  {goalChoices.map((g) => (
                    <TouchableOpacity
                      key={g.id}
                      style={[styles.goalChip, goalId === g.id && { backgroundColor: activeColor, borderColor: activeColor }]}
                      onPress={() => setGoalId(goalId === g.id ? undefined : g.id)}
                    >
                      <Ionicons name="flag-outline" size={14} color={goalId === g.id ? "#fff" : Colors.textMuted} />
                      <Text style={[styles.goalChipText, goalId === g.id && { color: "#fff" }]}>{g.name}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </>
            )}

            {/* Date and Time — native tap-to-open pickers on iOS/Android,
                typeable fields + custom calendar/time popovers on web
                (see components/DateTimeFields.web.tsx) */}
            <DateTimeFields
              date={date}
              onChange={setDate}
              onInteract={() => setShowNumpad(false)}
            />

            {/* Note Input — compact by default, grows with content up to a cap */}
            <View
              style={[
                styles.fieldContainer,
                styles.noteFieldContainer,
                { marginBottom: 8 },
              ]}
            >
              <FieldIcon name="create-outline" style={styles.noteIcon} />
              <TextInput
                style={[styles.fieldInput, styles.noteInput]}
                placeholder={t("addTx.notePlaceholder")}
                placeholderTextColor={Colors.textMuted}
                value={note}
                onChangeText={setNote}
                onFocus={() => setShowNumpad(false)}
                multiline
                textAlignVertical="top"
              />
            </View>
          </ScrollView>

          {/* Save (+ Delete when editing) */}
          <View style={styles.footerRow}>
            {isEditing && (
              <TouchableOpacity style={styles.deleteBtn} onPress={handleDelete}>
                <Ionicons name="trash-outline" size={18} color={Colors.expense} />
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={[
                styles.saveBtn,
                styles.saveBtnFlex,
                { backgroundColor: activeColor },
                saving && styles.saveBtnDisabled,
              ]}
              onPress={handleSave}
              disabled={saving}
            >
              {saving ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.saveBtnText}>
                  {isEditing ? t("addTx.saveChanges") : isExpense ? t("addTx.saveExpense") : t("addTx.saveIncome")}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
        </KeyboardAvoidingView>

        {/* This sheet is its own window above the app, so the app tour draws
            its steps for it here, on top. */}
        <TutorialOverlay host="addModal" />
      </View>
    </Modal>
  );
}

function createStyles(Colors: ColorsType) {
  return StyleSheet.create({
  root: {
    flex: 1,
  },
  accessoryBar: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: Colors.surfaceSecondary,
    borderTopWidth: 0.5,
    borderTopColor: Colors.border,
  },
  accessoryNextText: {
    fontSize: FONT.body,
    fontWeight: "600",
  },
  overlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0,0,0,0.4)",
  },
  keyboardAvoider: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: "flex-end",
  },
  sheet: {
    // Centered and capped on wide screens (web on a computer); phones
    // are narrower than the cap, so unchanged there.
    width: "100%",
    maxWidth: CONTENT_MAX_WIDTH,
    alignSelf: "center",
    backgroundColor: Colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingBottom: 32,
    maxHeight: "75%",
  },
  scrollArea: {
    flexShrink: 1,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: Colors.border,
    alignSelf: "center",
    marginTop: 10,
    marginBottom: 4,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  title: {
    fontSize: FONT.title,
    fontWeight: "600",
    color: Colors.textPrimary,
  },
  titleBox: { flex: 1 },
  addingTo: { fontSize: FONT.small, fontWeight: "600", marginTop: 2 },
  typeToggle: {
    flexDirection: "row",
    marginHorizontal: 16,
    borderRadius: 10,
    overflow: "hidden",
    borderWidth: 0.5,
    borderColor: Colors.border,
    marginBottom: 12,
  },
  toggleOption: {
    flex: 1,
    flexDirection: "row",
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  toggleText: {
    fontSize: FONT.body,
    fontWeight: "500",
  },
  toggleActiveText: {
    color: "#fff",
  },
  toggleInactiveText: {
    color: Colors.textMuted,
  },
  fieldContainer: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: 16,
    marginBottom: 10,
    ...FIELD_BOX,
    backgroundColor: Colors.surfaceSecondary,
    borderRadius: 10,
    borderWidth: 0.5,
    borderColor: Colors.border,
    gap: 8,
  },
  requiredText: {
    fontSize: FONT.small,
    color: Colors.expense,
    marginHorizontal: 20,
    marginTop: -4,
    marginBottom: 10,
  },
  goalLabel: { marginHorizontal: 16, marginBottom: 8 },
  goalChips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginHorizontal: 16, marginBottom: 12 },
  goalChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: Colors.surfaceSecondary,
    borderWidth: 0.5,
    borderColor: Colors.border,
  },
  goalChipText: { fontSize: FONT.body, color: Colors.textPrimary },
  noteFieldContainer: {
    alignItems: "flex-start",
  },
  noteIcon: {
    marginTop: 8, // level with the first line of text (the field's own top padding)
  },
  noteInput: {
    minHeight: 40,
    maxHeight: 120,
  },
  fieldInput: {
    ...FIELD_INPUT,
    color: Colors.textPrimary,
  },
  amountFieldText: {
    ...FIELD_INPUT, // same size and weight as the other fields
  },
  amountSign: {
    fontSize: FONT.field,
  },
  amountSuffix: {
    fontSize: FONT.body,
    color: Colors.textMuted,
  },
  numpad: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginHorizontal: 16,
    marginBottom: 12,
    gap: 1,
    backgroundColor: Colors.border,
    borderRadius: 10,
    overflow: "hidden",
  },
  numpadKey: {
    width: "33%",
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Colors.surface,
  },
  numpadText: {
    fontSize: FONT.title,
    fontWeight: "500",
    color: Colors.textPrimary,
  },
  numpadDone: {
    width: "100%",
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  numpadDoneText: {
    fontSize: FONT.body,
    fontWeight: "600",
    color: "#fff",
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    marginBottom: 8,
    marginTop: 4,
  },
  sectionLabel: {
    fontSize: FONT.label,
    fontWeight: "500",
    color: Colors.textMuted,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  manageCatBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: Colors.surfaceSecondary,
    borderWidth: 0.5,
    borderColor: Colors.border,
  },
  manageCatText: {
    fontSize: FONT.small,
    color: Colors.primary,
    fontWeight: "500",
  },
  footerRow: {
    flexDirection: "row",
    gap: 10,
    marginHorizontal: 16,
    marginTop: 4,
  },
  deleteBtn: {
    width: 48,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Colors.expense + "15",
    borderWidth: 0.5,
    borderColor: Colors.expense + "40",
  },
  saveBtn: {
    padding: 14,
    borderRadius: 12,
    alignItems: "center",
  },
  saveBtnFlex: {
    flex: 1,
  },
  saveBtnDisabled: {
    opacity: 0.5,
  },
  saveBtnText: {
    fontSize: FONT.body,
    fontWeight: "600",
    color: "#fff",
  },
  });
}
