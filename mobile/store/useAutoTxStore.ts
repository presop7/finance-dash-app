import { create } from "zustand";
import { api, API_URL } from "../services/api";
import { paymentListener } from "../modules/payment-listener";

// Automatic transactions (Premium, opt in; backend routes/auto.py): the mode,
// the cards seen in payments and their funds, and the payments waiting to be
// added. Loaded at start and whenever the app comes back to the front.
export type AutoMode = "detect" | "auto" | null;
export type PaymentCard = { id: string; label: string; fund_category_id: string | null; book_id: string | null };
export type DetectedPayment = {
  id: string;
  merchant: string;
  amount: string | null;
  currency: string | null;
  occurred_at: string;
  card_id: string | null;
  card_label: string | null;
  fund_category_id: string | null;
  book_id: string | null;
};
type AutoState = { mode: AutoMode; has_address: boolean; cards: PaymentCard[]; detected: DetectedPayment[] };

type AutoTxStore = AutoState & {
  loaded: boolean;
  // The address made this session (the server keeps only its hash).
  address: string | null;
  // The detected payment being added (Add transaction open, filled in).
  opening: DetectedPayment | null;
  // Settings → Automatic transactions open (also from the Dashboard card).
  settingsOpen: boolean;
  load: () => Promise<void>;
  setMode: (mode: AutoMode) => Promise<void>;
  newAddress: () => Promise<string>;
  connectCard: (cardId: string, fundId: string | null) => Promise<void>;
  forgetCard: (cardId: string) => Promise<void>;
  dismiss: (detectedId: string) => Promise<void>;
  reset: () => void;
};

const EMPTY: AutoState = { mode: null, has_address: false, cards: [], detected: [] };

export const useAutoTxStore = create<AutoTxStore>()((set, get) => ({
  ...EMPTY,
  loaded: false,
  address: null,
  opening: null,
  settingsOpen: false,
  load: async () => {
    set({ ...(await api.get<AutoState>("/auto")), loaded: true });
  },
  setMode: async (mode) => {
    set(await api.put<AutoState>("/auto/mode", { mode }));
    // Off: the phone's own reader stops sending.
    if (!mode) paymentListener.setAddress(null);
  },
  newAddress: async () => {
    const { token } = await api.post<{ token: string }>("/auto/address", {});
    const address = `${API_URL}/auto/payments/${token}`;
    set({ address, has_address: true });
    paymentListener.setAddress(address);
    return address;
  },
  connectCard: async (cardId, fundId) => {
    set(await api.put<AutoState>(`/auto/cards/${cardId}`, { fund_category_id: fundId }));
  },
  forgetCard: async (cardId) => {
    set(await api.delete<AutoState>(`/auto/cards/${cardId}`));
  },
  dismiss: async (detectedId) => {
    set({ detected: get().detected.filter((d) => d.id !== detectedId) });
    await api.delete(`/auto/detected/${detectedId}`);
  },
  reset: () => set({ ...EMPTY, loaded: false, address: null, opening: null, settingsOpen: false }),
}));
