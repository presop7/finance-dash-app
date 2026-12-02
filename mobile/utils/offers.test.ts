/// <reference types="jest" />
// Offer rules. Run: npm test
import { EMPTY_OFFERS, loggingStreak, mergeMemory, monthsBetween, nextOffer, OfferContext } from "./offers";

const now = new Date(2026, 9, 20, 12, 0);
const ctx = (over: Partial<OfferContext> = {}): OfferContext => ({
  now,
  paid: false,
  inTrial: false,
  trialEndsAt: null,
  transactionCount: 0,
  firstTransactionDate: null,
  streak: 0,
  lastAddedAt: null,
  adding: false,
  ...over,
});

test("never for paying users, while adding, right after adding, or twice a day", () => {
  const due = ctx({ transactionCount: 15 });
  expect(nextOffer(EMPTY_OFFERS, due)?.kind).toBe("transactions");
  expect(nextOffer(EMPTY_OFFERS, { ...due, paid: true })).toBeNull();
  expect(nextOffer(EMPTY_OFFERS, { ...due, adding: true })).toBeNull();
  expect(nextOffer(EMPTY_OFFERS, { ...due, lastAddedAt: now.getTime() - 5_000 })).toBeNull();
  expect(nextOffer(EMPTY_OFFERS, { ...due, lastAddedAt: now.getTime() - 11_000 })?.kind).toBe("transactions");
  expect(nextOffer({ ...EMPTY_OFFERS, lastOfferDay: "2026-10-20" }, due)).toBeNull();
});

test("trial: the offer screen after 10 Premium uses, again 2 days later at the next use; the day before it ends", () => {
  const trial = ctx({ inTrial: true, trialEndsAt: now.getTime() + 5 * 86400_000 });
  const t0 = now.getTime();
  expect(nextOffer({ ...EMPTY_OFFERS, premiumUses: 9 }, trial)).toBeNull();
  // Even when today's offer was already shown.
  const first = nextOffer({ ...EMPTY_OFFERS, premiumUses: 10, lastOfferDay: "2026-10-20" }, trial);
  expect(first).toMatchObject({ kind: "trialUse", patch: { premiumUsesOffered: 10, trialOfferAt: t0 } });
  const shown = { ...EMPTY_OFFERS, premiumUses: 12, premiumUsesOffered: 10, trialOfferAt: t0 - 47 * 3600_000 };
  expect(nextOffer(shown, trial)).toBeNull(); // under 2 days
  const later = { ...shown, trialOfferAt: t0 - 49 * 3600_000 };
  expect(nextOffer({ ...later, premiumUses: 10 }, trial)).toBeNull(); // 2 days, but no use since
  expect(nextOffer(later, trial)?.kind).toBe("trialUse");
  expect(nextOffer(later, { ...trial, inTrial: false })?.kind).not.toBe("trialUse");
  const ending = nextOffer(EMPTY_OFFERS, { ...trial, trialEndsAt: now.getTime() + 3600_000 });
  expect(ending?.kind).toBe("trialEnding");
  // Milestones come in the trial too, and a missed one catches up.
  expect(nextOffer(EMPTY_OFFERS, { ...trial, transactionCount: 40 })).toMatchObject({ kind: "transactions", patch: { txMilestone: 30 } });
});

test("free milestones: streak first, then transactions, days of use, months", () => {
  const all = ctx({ streak: 8, transactionCount: 45, firstTransactionDate: new Date(2026, 7, 1) });
  const state = { ...EMPTY_OFFERS, usageDays: Array.from({ length: 14 }, (_, i) => `d${i}`) };
  expect(nextOffer(state, all)).toMatchObject({ kind: "streak", patch: { streakMilestone: 7 } });
  expect(nextOffer({ ...state, streakMilestone: 7 }, all)).toMatchObject({ kind: "transactions", patch: { txMilestone: 45 } });
  expect(nextOffer({ ...state, streakMilestone: 7, txMilestone: 45 }, all)).toMatchObject({ kind: "usageDays", patch: { usageMilestone: 14 } });
  expect(nextOffer({ ...state, streakMilestone: 7, txMilestone: 45, usageMilestone: 14 }, all)).toMatchObject({ kind: "monthly", patch: { monthMilestone: 2 } });
});

test("streaks and months", () => {
  const d = (day: number) => new Date(2026, 9, day, 9);
  expect(loggingStreak([d(20), d(19), d(18), d(16)], now)).toBe(3);
  expect(loggingStreak([d(19), d(18)], now)).toBe(2); // nothing yet today
  expect(loggingStreak([d(17)], now)).toBe(0);
  expect(monthsBetween(new Date(2026, 8, 21), now)).toBe(0);
  expect(monthsBetween(new Date(2026, 8, 20), now)).toBe(1);
});

describe("mergeMemory", () => {
  it("keeps the furthest of both devices", () => {
    const here = { ...EMPTY_OFFERS, txMilestone: 30, lastOfferDay: "2026-10-01", usageDays: ["2026-10-01"], trialEndSeen: false, activeOffer: null as { kind: string; until: number } | null };
    const server = { txMilestone: 15, streakMilestone: 7, lastOfferDay: "2026-10-05", usageDays: ["2026-09-30", "2026-10-01"], trialEndSeen: true, activeOffer: { kind: "streak", until: 5 }, junk: 1 };
    const m = mergeMemory(here, server);
    expect(m.txMilestone).toBe(30);
    expect(m.streakMilestone).toBe(7);
    expect(m.lastOfferDay).toBe("2026-10-05");
    expect(m.usageDays).toEqual(["2026-09-30", "2026-10-01"]);
    expect(m.trialEndSeen).toBe(true);
    expect(m.activeOffer).toEqual({ kind: "streak", until: 5 });
    expect("junk" in m).toBe(false);
  });
});
