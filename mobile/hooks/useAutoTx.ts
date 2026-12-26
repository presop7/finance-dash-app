import { useEffect } from "react";
import { AppState } from "react-native";
import { useAutoTxStore } from "../store/useAutoTxStore";
import { usePlan } from "../store/usePremiumStore";

// Keeps automatic transactions (detected payments, cards) fresh: loaded at
// start, when Premium starts, and whenever the app comes back to the front.
export function useAutoTx() {
  const { premium } = usePlan();
  useEffect(() => {
    const load = () => void useAutoTxStore.getState().load().catch(() => {});
    load();
    const sub = AppState.addEventListener("change", (state) => state === "active" && load());
    return () => sub.remove();
  }, [premium]);
}
