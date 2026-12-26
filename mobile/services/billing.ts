import { BuyResult, OFFER_PLANS, OfferPrice, PlanId, PlanSource, StorePlan, StorePlans } from "../constants/billing";
import { financeApi } from "./financeApi";
import { useFinanceStore } from "../store/useFinanceStore";
import { useAuthStore } from "../store/useAuthStore";
import i18n from "../i18n";
import { alertAsync } from "../utils/confirm";

// Web version: Premium through Paddle, which sells it (and handles VAT,
// invoices, card storage and failed-payment retries). Its signed webhooks tell
// our server; the app only opens Paddle's checkout and waits for the result.
// Off until EXPO_PUBLIC_PADDLE_* are set (see plans/billing-setup.md, outside the repo).
type PaddleConfig = {
  env: string | undefined;
  token: string | undefined;
  prices: Record<PlanId, string | undefined>;
  bookSlot: string | undefined;
  // A discount per offer and plan: the trial-end offer lowers monthly and
  // yearly by different shares, so it is two discounts in Paddle.
  discounts: Record<OfferPrice, Partial<Record<PlanId, string>>>;
};
// Expo only fills in EXPO_PUBLIC_* written out in full, so both sets are spelled out.
const MAIN: PaddleConfig = {
  env: process.env.EXPO_PUBLIC_PADDLE_ENV,
  token: process.env.EXPO_PUBLIC_PADDLE_CLIENT_TOKEN,
  prices: {
    monthly: process.env.EXPO_PUBLIC_PADDLE_PRICE_MONTHLY,
    yearly: process.env.EXPO_PUBLIC_PADDLE_PRICE_YEARLY,
  },
  bookSlot: process.env.EXPO_PUBLIC_PADDLE_PRICE_BOOK_SLOT,
  discounts: {
    trial: { yearly: process.env.EXPO_PUBLIC_PADDLE_DISCOUNT_TRIAL },
    milestone: { yearly: process.env.EXPO_PUBLIC_PADDLE_DISCOUNT_MILESTONE },
    trialEnd: {
      monthly: process.env.EXPO_PUBLIC_PADDLE_DISCOUNT_TRIAL_END,
      yearly: process.env.EXPO_PUBLIC_PADDLE_DISCOUNT_TRIAL_END_YEARLY,
    },
  },
};
// Paddle's sandbox on a live build (production), for accounts with
// sandbox_tester only: a problem there can be tested without paying.
const SANDBOX: PaddleConfig = {
  env: "sandbox",
  token: process.env.EXPO_PUBLIC_PADDLE_SANDBOX_CLIENT_TOKEN,
  prices: {
    monthly: process.env.EXPO_PUBLIC_PADDLE_SANDBOX_PRICE_MONTHLY,
    yearly: process.env.EXPO_PUBLIC_PADDLE_SANDBOX_PRICE_YEARLY,
  },
  bookSlot: process.env.EXPO_PUBLIC_PADDLE_SANDBOX_PRICE_BOOK_SLOT,
  discounts: {
    trial: { yearly: process.env.EXPO_PUBLIC_PADDLE_SANDBOX_DISCOUNT_TRIAL },
    milestone: { yearly: process.env.EXPO_PUBLIC_PADDLE_SANDBOX_DISCOUNT_MILESTONE },
    trialEnd: {
      monthly: process.env.EXPO_PUBLIC_PADDLE_SANDBOX_DISCOUNT_TRIAL_END,
      yearly: process.env.EXPO_PUBLIC_PADDLE_SANDBOX_DISCOUNT_TRIAL_END_YEARLY,
    },
  },
};
// No silent default: a missing or mistyped env (or a token for the other
// environment) keeps payments off and says why, so we never charge on the
// wrong Paddle account.
const envOk = (c: PaddleConfig) =>
  (c.env === "sandbox" && Boolean(c.token?.startsWith("test_"))) ||
  (c.env === "production" && Boolean(c.token?.startsWith("live_")));
for (const c of [MAIN, SANDBOX])
  if (c.token && !envOk(c))
    console.error(
      `Paddle is off: env must be "sandbox" (test_ token) or "production" (live_ token), got "${c.env ?? "unset"}".`,
    );

// The Paddle account this account buys in, or null: payments off. A sandbox
// purchase counts only for testers (the server ignores it for anyone else),
// so nobody else is offered one.
function config(): PaddleConfig | null {
  const tester = useFinanceStore.getState().plan.sandboxTester;
  const c = tester && SANDBOX.token ? SANDBOX : MAIN;
  return envOk(c) && (c.env === "production" || tester) ? c : null;
}

// Production: the checkout opens on this page of the website instead
// (fi-track.online/checkout.html), because Paddle opens checkouts only on an
// approved domain and this app's isn't one. It comes back with ?checkout=...
// &result=paid|cancelled (startBilling). Unset (dev, sandbox): over this page.
const CHECKOUT_URL = process.env.EXPO_PUBLIC_PADDLE_CHECKOUT_URL;

function checkoutOnWebsite(c: PaddleConfig, priceId: string, discountId: string | null, kind: "plan" | "book"): Promise<never> {
  const back = new URL(window.location.origin + window.location.pathname);
  back.searchParams.set("checkout", kind);
  if (kind === "book") back.searchParams.set("books", String(useFinanceStore.getState().bookLimit));
  const url = new URL(CHECKOUT_URL!);
  url.searchParams.set("price", priceId);
  if (discountId) url.searchParams.set("discount", discountId);
  url.searchParams.set("uid", useFinanceStore.getState().plan.accountId ?? "");
  const email = useAuthStore.getState().session?.user.email;
  if (email) url.searchParams.set("email", email);
  url.searchParams.set("env", c.env!);
  url.searchParams.set("lang", i18n.language);
  url.searchParams.set("back", back.toString());
  window.location.assign(url.toString());
  return new Promise(() => {}); // this page is being left
}

export const canRestore = false;
export const billingStore: PlanSource = "paddle";

type PaddleEvent = { name?: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PaddleJs = any;
let paddle: Promise<PaddleJs> | null = null;
let paddleToken: string | undefined;
let onEvent: ((e: PaddleEvent) => void) | null = null;

// ponytail: Paddle.js initializes once per page, so after switching between a
// tester and another account in one tab, payments stay off until a reload.
function load(c: PaddleConfig): Promise<PaddleJs> {
  if (paddle && paddleToken !== c.token) return Promise.reject(new Error("Paddle is set up for another account"));
  paddleToken = c.token;
  return (paddle ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.paddle.com/paddle/v2/paddle.js";
    script.onload = () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const P = (window as any).Paddle;
      if (c.env === "sandbox") P.Environment.set("sandbox");
      P.Initialize({ token: c.token, eventCallback: (e: PaddleEvent) => onEvent?.(e) });
      resolve(P);
    };
    script.onerror = () => {
      paddle = null;
      reject(new Error("Paddle didn't load"));
    };
    document.head.appendChild(script);
  }));
}

// Back from the website's checkout: wait for Paddle's webhook to reach the
// server (as after an in-page checkout), then say how it went.
export function startBilling() {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  const kind = params.get("checkout");
  if (!kind) return;
  const paid = params.get("result") === "paid";
  const books = Number(params.get("books"));
  window.history.replaceState({}, "", window.location.pathname);
  if (!paid) return;
  const book = kind === "book";
  void waitFor(book ? () => useFinanceStore.getState().bookLimit > books : isPremium).then((ok) => {
    if (!ok) return alertAsync(i18n.t("premium.pendingTitle"), i18n.t("premium.pending"));
    return book
      ? alertAsync(i18n.t("books.slotBoughtTitle"), i18n.t("books.slotBoughtMessage"))
      : alertAsync(i18n.t("premium.thanksTitle"), i18n.t("premium.thanks"));
  });
}

// Prices as Paddle shows them to this visitor (their currency, tax included).
export async function loadPlans(offer: OfferPrice | null): Promise<StorePlans | null> {
  const c = config();
  if (!c?.prices.monthly || !c.prices.yearly) return null;
  try {
    const P = await load(c);
    const preview = async (priceId: string, discountId?: string) => {
      const result = await P.PricePreview({ items: [{ priceId, quantity: 1 }], ...(discountId ? { discountId } : {}) });
      const line = result.data.details.lineItems[0];
      return { price: line.formattedTotals.total as string, amount: Number(line.totals.total) / 100 };
    };
    const plans = {} as StorePlans;
    for (const plan of ["monthly", "yearly"] as PlanId[]) {
      const list = await preview(c.prices[plan]!);
      const discountId = offer && OFFER_PLANS[offer].includes(plan) ? c.discounts[offer][plan] : undefined;
      const deal = discountId ? await preview(c.prices[plan]!, discountId) : null;
      plans[plan] = deal
        ? { plan, price: deal.price, amount: deal.amount, listPrice: list.price, listAmount: list.amount, offer: discountId! }
        : { plan, price: list.price, amount: list.amount, listPrice: null, listAmount: list.amount, offer: null };
    }
    return plans;
  } catch {
    return null;
  }
}

// Paddle's checkout over the page; after payment, waits (up to ~20 s) for
// the webhook to make the account Premium.
export async function buy(plan: StorePlan): Promise<BuyResult> {
  const c = config();
  if (!c) throw new Error("Paddle is off");
  if (CHECKOUT_URL) return checkoutOnWebsite(c, c.prices[plan.plan]!, plan.offer, "plan");
  const P = await load(c);
  const email = useAuthStore.getState().session?.user.email;
  const accountId = useFinanceStore.getState().plan.accountId;
  return new Promise((resolve) => {
    let paid = false;
    onEvent = (e) => {
      if (e.name === "checkout.completed") {
        paid = true;
        P.Checkout.close();
      } else if (e.name === "checkout.closed") {
        onEvent = null;
        if (!paid) resolve("cancelled");
        else void waitFor(isPremium).then((ok) => resolve(ok ? "premium" : "pending"));
      }
    };
    P.Checkout.open({
      items: [{ priceId: c.prices[plan.plan], quantity: 1 }],
      ...(plan.offer ? { discountId: plan.offer } : {}),
      ...(email ? { customer: { email } } : {}),
      customData: { user_id: accountId },
      settings: { displayMode: "overlay", variant: "one-page" },
    });
  });
}

const isPremium = () => {
  const until = useFinanceStore.getState().plan.premiumUntil;
  return until !== null && until > Date.now();
};

// Waits (up to ~20 s) for Paddle's webhook to have reached the server.
async function waitFor(done: () => boolean): Promise<boolean> {
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    await useFinanceStore.getState().hydrate();
    if (done()) return true;
  }
  return false;
}

// One more book, bought once through Paddle's checkout.
export async function buyBookSlot(): Promise<BuyResult | "unavailable"> {
  const c = config();
  if (!c?.bookSlot) return "unavailable";
  if (CHECKOUT_URL) return checkoutOnWebsite(c, c.bookSlot, null, "book");
  const P = await load(c);
  const email = useAuthStore.getState().session?.user.email;
  const accountId = useFinanceStore.getState().plan.accountId;
  const before = useFinanceStore.getState().bookLimit;
  return new Promise((resolve) => {
    let paid = false;
    onEvent = (e) => {
      if (e.name === "checkout.completed") {
        paid = true;
        P.Checkout.close();
      } else if (e.name === "checkout.closed") {
        onEvent = null;
        if (!paid) resolve("cancelled");
        else void waitFor(() => useFinanceStore.getState().bookLimit > before).then((ok) => resolve(ok ? "premium" : "pending"));
      }
    };
    P.Checkout.open({
      items: [{ priceId: c.bookSlot, quantity: 1 }],
      ...(email ? { customer: { email } } : {}),
      customData: { user_id: accountId },
      settings: { displayMode: "overlay", variant: "one-page" },
    });
  });
}

export async function restore(): Promise<number> {
  return 0;
}

// Monthly -> yearly: what Paddle charges now (the unused month credited)
// and when the year ends. null = nothing to switch (already yearly, no
// Paddle subscription, or the server can't do it).
export type SwitchQuote = { price: string; until: number };
export async function switchQuote(): Promise<SwitchQuote | null> {
  try {
    const q = await financeApi.paddleSwitchQuote();
    if (!q.amount || !q.currency || !q.ends_at) return null;
    const fmt = new Intl.NumberFormat(i18n.language, { style: "currency", currency: q.currency });
    // Paddle sends the lowest unit (cents; none for JPY and the like).
    const price = fmt.format(Number(q.amount) / 10 ** (fmt.resolvedOptions().maximumFractionDigits ?? 2));
    return { price, until: Date.parse(q.ends_at) };
  } catch {
    return null;
  }
}

export async function switchToYearly(): Promise<void> {
  await financeApi.paddleSwitch();
  await useFinanceStore.getState().hydrate();
}

// Paddle's page for this subscription (card, invoices, cancel).
export async function manage(): Promise<void> {
  const { url } = await financeApi.paddlePortal();
  window.location.href = url;
}
