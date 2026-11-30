import "server-only";
import { timingSafeEqual } from "node:crypto";
import { TOKEN_FORMAT, newRiderToken } from "@/lib/rider-link";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase/admin";
import { generateSchedule, isPastDue, planSweep } from "@/lib/payments";
import { toISODate } from "@/lib/format";
import type { Bike, BikeWithPayments, NewBikeInput, OwnerProfile, Payment, RiderActivity } from "@/lib/types";

// Demo data lives in its own top-level collection, so it can never appear in (or be
// reached from) the real fleet regardless of which code path is running.
const bikesCol = (demo: boolean) => adminDb.collection(demo ? "demoBikes" : "bikes");
const paymentsCol = (bikeId: string, demo: boolean) => bikesCol(demo).doc(bikeId).collection("payments");

function paymentFromDoc(data: FirebaseFirestore.DocumentData): Payment {
  return {
    weekNumber: data.weekNumber,
    dueDate: data.dueDate,
    amountDue: data.amountDue,
    status: data.status,
    paidDate: data.paidDate ?? null,
    madeUpDate: data.madeUpDate ?? null,
    reason: data.reason ?? null,
    missedDate: data.missedDate ?? null,
    reportedPaidDate: data.reportedPaidDate ?? null,
  };
}

function bikeFromDoc(id: string, data: FirebaseFirestore.DocumentData): Bike {
  return {
    id,
    bikeModel: data.bikeModel,
    plateNumber: data.plateNumber ?? null,
    riderName: data.riderName,
    riderPhone: data.riderPhone,
    riderPhotoUrl: data.riderPhotoUrl ?? null,
    idDocUrl: data.idDocUrl ?? null,
    contractDocUrl: data.contractDocUrl ?? null,
    capitalInvested: data.capitalInvested ?? null,
    startDate: data.startDate,
    weeklyAmount: data.weeklyAmount,
    numPayments: data.numPayments,
    totalValue: data.totalValue,
    graceAllowance: data.graceAllowance,
    missedCount: data.missedCount,
    status: data.status,
    createdAt: data.createdAt,
  };
}

export async function listBikesWithPayments(demo: boolean): Promise<BikeWithPayments[]> {
  const snapshot = await bikesCol(demo).get();
  const bikes = await Promise.all(
    snapshot.docs.map(async (doc) => {
      const bike = bikeFromDoc(doc.id, doc.data());
      const paymentsSnap = await paymentsCol(doc.id, demo).orderBy("weekNumber").get();
      const payments = paymentsSnap.docs.map((p) => paymentFromDoc(p.data()));
      return { ...bike, payments };
    })
  );
  return bikes;
}

export async function getBikeWithPayments(bikeId: string, demo: boolean): Promise<BikeWithPayments | null> {
  const doc = await bikesCol(demo).doc(bikeId).get();
  if (!doc.exists) return null;
  const bike = bikeFromDoc(doc.id, doc.data()!);
  const paymentsSnap = await paymentsCol(bikeId, demo).orderBy("weekNumber").get();
  const payments = paymentsSnap.docs.map((p) => paymentFromDoc(p.data()));
  return { ...bike, payments };
}

export interface BikeDocUrls {
  riderPhotoUrl: string | null;
  idDocUrl: string | null;
  contractDocUrl: string | null;
}

/** Lighter than getBikeWithPayments -- skips the payments subcollection fetch for routes that only need to know where a document lives. */
export async function getBikeDocUrls(bikeId: string, demo: boolean): Promise<BikeDocUrls | null> {
  const doc = await bikesCol(demo).doc(bikeId).get();
  if (!doc.exists) return null;
  const data = doc.data()!;
  return {
    riderPhotoUrl: data.riderPhotoUrl ?? null,
    idDocUrl: data.idDocUrl ?? null,
    contractDocUrl: data.contractDocUrl ?? null,
  };
}

export const DEFAULT_GRACE_ALLOWANCE = 3;

export async function createBike(input: NewBikeInput, demo: boolean): Promise<string> {
  const totalValue = input.weeklyAmount * input.numPayments;
  const schedule = generateSchedule(input.startDate, input.weeklyAmount, input.numPayments);

  const bikeRef = bikesCol(demo).doc();
  const batch = adminDb.batch();

  batch.set(bikeRef, {
    bikeModel: input.bikeModel,
    plateNumber: input.plateNumber || null,
    riderName: input.riderName,
    riderPhone: input.riderPhone,
    riderPhotoUrl: input.riderPhotoUrl,
    idDocUrl: input.idDocUrl,
    contractDocUrl: input.contractDocUrl,
    capitalInvested: input.capitalInvested,
    startDate: input.startDate,
    weeklyAmount: input.weeklyAmount,
    numPayments: input.numPayments,
    totalValue,
    graceAllowance: DEFAULT_GRACE_ALLOWANCE,
    missedCount: 0,
    status: "active",
    createdAt: toISODate(new Date()),
  });

  for (const payment of schedule) {
    const paymentRef = paymentsCol(bikeRef.id, demo).doc(String(payment.weekNumber));
    batch.set(paymentRef, payment);
  }

  await batch.commit();
  return bikeRef.id;
}

export interface EditableBikeTerms {
  bikeModel: string;
  plateNumber: string;
  riderName: string;
  riderPhone: string;
  status: Bike["status"];
  weeklyAmount: number;
  totalValue: number;
  riderPhotoUrl?: string | null;
  idDocUrl?: string | null;
  contractDocUrl?: string | null;
  capitalInvested?: number | null;
}

export async function updateBikeTerms(bikeId: string, terms: EditableBikeTerms, demo: boolean): Promise<void> {
  const bikeRef = bikesCol(demo).doc(bikeId);
  const bikeDoc = await bikeRef.get();
  if (!bikeDoc.exists) throw new Error("Bike not found");
  const existing = bikeFromDoc(bikeId, bikeDoc.data()!);

  const patch: Record<string, unknown> = {
    bikeModel: terms.bikeModel,
    plateNumber: terms.plateNumber || null,
    riderName: terms.riderName,
    riderPhone: terms.riderPhone,
    status: terms.status,
    weeklyAmount: terms.weeklyAmount,
    totalValue: terms.totalValue,
  };
  if (terms.riderPhotoUrl !== undefined) patch.riderPhotoUrl = terms.riderPhotoUrl;
  if (terms.idDocUrl !== undefined) patch.idDocUrl = terms.idDocUrl;
  if (terms.contractDocUrl !== undefined) patch.contractDocUrl = terms.contractDocUrl;
  if (terms.capitalInvested !== undefined) patch.capitalInvested = terms.capitalInvested;

  const batch = adminDb.batch();
  batch.update(bikeRef, patch);

  // A weekly-payment change only applies going forward: paid weeks keep the
  // amount that was actually collected, historically.
  if (terms.weeklyAmount !== existing.weeklyAmount) {
    const paymentsSnap = await paymentsCol(bikeId, demo).where("status", "!=", "paid").get();
    for (const doc of paymentsSnap.docs) {
      batch.update(doc.ref, { amountDue: terms.weeklyAmount });
    }
  }

  await batch.commit();
}

async function assertBikeInScope(bikeId: string, demo: boolean): Promise<void> {
  const doc = await bikesCol(demo).doc(bikeId).get();
  if (!doc.exists) throw new Error("Bike not found");
}

export async function markPaymentPaid(
  bikeId: string,
  weekNumber: number,
  reason: string | null,
  demo: boolean
): Promise<void> {
  await assertBikeInScope(bikeId, demo);
  const paymentRef = paymentsCol(bikeId, demo).doc(String(weekNumber));
  const paymentDoc = await paymentRef.get();
  if (!paymentDoc.exists) throw new Error("Payment not found");

  const payment = paymentFromDoc(paymentDoc.data()!);
  const todayISO = toISODate(new Date());
  const wasMissed = payment.status === "missed" || isPastDue(payment.dueDate, new Date());

  await paymentRef.update({
    status: "paid",
    paidDate: todayISO,
    reportedPaidDate: null,
    ...(wasMissed
      ? {
          madeUpDate: todayISO,
          reason: reason ?? payment.reason,
          missedDate: payment.missedDate ?? todayISO,
        }
      : {}),
  });

  // Recompute this bike's live missed count / status after the change.
  const bikeDoc = await bikesCol(demo).doc(bikeId).get();
  if (!bikeDoc.exists) return;
  const bike = bikeFromDoc(bikeId, bikeDoc.data()!);
  const paymentsSnap = await paymentsCol(bikeId, demo).orderBy("weekNumber").get();
  const payments = paymentsSnap.docs.map((p) => paymentFromDoc(p.data()));
  const plan = planSweep(bike, payments, new Date());

  await bikesCol(demo).doc(bikeId).update({
    missedCount: plan.newMissedCount,
    status: plan.newStatus,
  });
}

// ---------------------------------------------------------------------------
// Rider self-service page: secret link + phone-digit PIN, no account needed.
// ---------------------------------------------------------------------------

const MAX_PIN_TRIES = 5;
const PIN_LOCK_MS = 15 * 60 * 1000;

export function pinFromPhone(phone: string): string | null {
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

async function bikeDocByToken(token: string) {
  if (!TOKEN_FORMAT.test(token)) return null;
  for (const demo of [false, true]) {
    const snap = await bikesCol(demo).where("riderToken", "==", token).limit(1).get();
    if (!snap.empty) return { doc: snap.docs[0], demo };
  }
  return null;
}

export async function findBikeByRiderToken(token: string): Promise<BikeWithPayments | null> {
  const found = await bikeDocByToken(token);
  if (!found) return null;
  return getBikeWithPayments(found.doc.id, found.demo);
}

/** Returns the rider's link token, creating it on first use. `regenerate` retires the old link. */
export async function ensureRiderToken(
  bikeId: string,
  demo: boolean,
  regenerate: boolean
): Promise<{ token: string; pin: string | null; activity: RiderActivity }> {
  const ref = bikesCol(demo).doc(bikeId);
  const doc = await ref.get();
  if (!doc.exists) throw new Error("Bike not found");
  const data = doc.data()!;

  let token = data.riderToken as string | undefined;
  const fresh = !token || regenerate;
  if (fresh) {
    token = newRiderToken(String(data.riderName ?? ""));
    // A new link starts with a clean activity record: the old link's history doesn't apply to it.
    await ref.update({
      riderToken: token,
      riderPinFailures: 0,
      riderPinLockedUntil: 0,
      riderLastUnlockAt: null,
      riderLastReport: null,
    });
  }
  const activity: RiderActivity = fresh
    ? { lastUnlockAt: null, lastReport: null, lockedUntil: null }
    : {
        lastUnlockAt: data.riderLastUnlockAt ?? null,
        lastReport: data.riderLastReport ?? null,
        lockedUntil: Number(data.riderPinLockedUntil ?? 0) > Date.now() ? new Date(Number(data.riderPinLockedUntil)).toISOString() : null,
      };
  return { token: token!, pin: pinFromPhone(String(data.riderPhone ?? "")), activity };
}

export type PinResult =
  | { ok: true }
  | { ok: false; reason: "not-found" | "no-phone" }
  | { ok: false; reason: "locked"; minutesLeft: number }
  | { ok: false; reason: "wrong"; triesLeft: number };

/** Checks the last 4 phone digits. Five wrong tries lock the link for 15 minutes. */
export async function checkRiderPin(token: string, pin: string): Promise<PinResult> {
  const found = await bikeDocByToken(token);
  if (!found) return { ok: false, reason: "not-found" };

  const data = found.doc.data();
  const expected = pinFromPhone(String(data.riderPhone ?? ""));
  if (!expected) return { ok: false, reason: "no-phone" };

  const now = Date.now();
  const lockedUntil = Number(data.riderPinLockedUntil ?? 0);
  if (lockedUntil > now) {
    return { ok: false, reason: "locked", minutesLeft: Math.ceil((lockedUntil - now) / 60000) };
  }

  const given = pin.replace(/\D/g, "");
  const correct = given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  const failures = Number(data.riderPinFailures ?? 0);

  if (correct) {
    if (failures > 0) await found.doc.ref.update({ riderPinFailures: 0 });
    return { ok: true };
  }

  const next = failures + 1;
  if (next >= MAX_PIN_TRIES) {
    await found.doc.ref.update({ riderPinFailures: 0, riderPinLockedUntil: now + PIN_LOCK_MS });
    return { ok: false, reason: "locked", minutesLeft: Math.ceil(PIN_LOCK_MS / 60000) };
  }
  await found.doc.ref.update({ riderPinFailures: next });
  return { ok: false, reason: "wrong", triesLeft: MAX_PIN_TRIES - next };
}

/** Notes what a rider did with their link, so the owner can tell "never opened" from "tried and failed". Never throws. */
export async function recordRiderActivity(token: string, patch: Record<string, unknown>): Promise<void> {
  try {
    const found = await bikeDocByToken(token);
    if (found) await found.doc.ref.update(patch);
  } catch (err) {
    console.error("Couldn't record rider activity:", err);
  }
}

/**
 * Cheap check behind the dashboard's live refresh: which payments have a rider report waiting.
 * Reads only the matching payment docs, so polling it is far lighter than reloading the dashboard.
 */
export async function listPendingReportKeys(demo: boolean): Promise<string[]> {
  const bikes = await bikesCol(demo).get();
  const keys: string[] = [];
  await Promise.all(
    bikes.docs
      .filter((b) => b.data().status !== "repossessed")
      .map(async (b) => {
        const snap = await paymentsCol(b.id, demo).where("reportedPaidDate", "!=", null).get();
        for (const p of snap.docs) {
          if (p.data().status !== "paid") keys.push(`${b.id}:${p.data().weekNumber}`);
        }
      })
  );
  return keys.sort();
}

/**
 * A rider reporting (or withdrawing) a payment. This never marks anything paid --
 * it only flags the week for the owner to approve. Lateness is still decided by
 * the date the owner approves, exactly as with Mark paid.
 */
export async function reportPaymentByRider(
  token: string,
  weekNumber: number,
  action: "report" | "cancel"
): Promise<void> {
  const found = await bikeDocByToken(token);
  if (!found) throw new Error("This link is not valid");
  const bike = await getBikeWithPayments(found.doc.id, found.demo);
  if (!bike) throw new Error("This link is not valid");

  const payment = bike.payments.find((p) => p.weekNumber === weekNumber);
  if (!payment) throw new Error("Payment not found");
  if (payment.status === "paid") throw new Error("This payment is already confirmed");
  if (bike.status === "repossessed" && action === "report") throw new Error("This account is closed. Please contact the owner.");

  const ref = paymentsCol(found.doc.id, found.demo).doc(String(weekNumber));

  if (action === "cancel") {
    if (payment.reportedPaidDate === null) throw new Error("Nothing to withdraw");
    await ref.update({ reportedPaidDate: null });
    return;
  }

  if (payment.reportedPaidDate !== null) throw new Error("Already sent to the owner");

  const currentWeek = bike.payments.find((p) => p.status !== "paid")?.weekNumber;
  const reportable = payment.weekNumber === currentWeek || payment.status === "missed" || isPastDue(payment.dueDate, new Date());
  if (!reportable) throw new Error("This payment isn't due yet");

  await ref.update({ reportedPaidDate: toISODate(new Date()) });
}

/** Owner rejects a rider's "I've paid" report (money not received). */
export async function rejectPaymentReport(bikeId: string, weekNumber: number, demo: boolean): Promise<void> {
  await assertBikeInScope(bikeId, demo);
  const ref = paymentsCol(bikeId, demo).doc(String(weekNumber));
  const doc = await ref.get();
  if (!doc.exists) throw new Error("Payment not found");
  if (doc.data()!.status === "paid") throw new Error("This payment is already paid");
  await ref.update({ reportedPaidDate: null });
}

/** Permanently removes a rider's profile and its whole payment schedule. */
export async function deleteBike(bikeId: string, demo: boolean): Promise<void> {
  await assertBikeInScope(bikeId, demo);
  const payments = await paymentsCol(bikeId, demo).get();
  const batch = adminDb.batch();
  payments.docs.forEach((p) => batch.delete(p.ref));
  batch.delete(bikesCol(demo).doc(bikeId));
  await batch.commit();
}

/**
 * Clears a wrongly-recorded strike -- e.g. the admin marked a week missed (or
 * was late to mark it paid) by their own mistake, not the rider's. Removes
 * missedDate/madeUpDate/reason so the week no longer counts toward grace.
 * If the week hasn't actually been paid yet, it reverts to pending rather
 * than staying flagged missed.
 */
export async function undoMissedPayment(bikeId: string, weekNumber: number, demo: boolean): Promise<void> {
  await assertBikeInScope(bikeId, demo);
  const paymentRef = paymentsCol(bikeId, demo).doc(String(weekNumber));
  const paymentDoc = await paymentRef.get();
  if (!paymentDoc.exists) throw new Error("Payment not found");

  const payment = paymentFromDoc(paymentDoc.data()!);
  if (payment.missedDate === null && payment.status !== "missed") {
    throw new Error("This week was never marked missed");
  }

  await paymentRef.update({
    missedDate: null,
    madeUpDate: null,
    reason: null,
    ...(payment.status === "missed" ? { status: "pending" } : {}),
  });

  const bikeDoc = await bikesCol(demo).doc(bikeId).get();
  if (!bikeDoc.exists) return;
  const bike = bikeFromDoc(bikeId, bikeDoc.data()!);
  const paymentsSnap = await paymentsCol(bikeId, demo).orderBy("weekNumber").get();
  const payments = paymentsSnap.docs.map((p) => paymentFromDoc(p.data()));
  const plan = planSweep(bike, payments, new Date());

  await bikesCol(demo).doc(bikeId).update({
    missedCount: plan.newMissedCount,
    status: plan.newStatus,
  });
}

export interface SweepResult {
  bikesScanned: number;
  paymentsMarkedMissed: number;
  bikesFlagged: string[];
}

/**
 * The daily sweep: for every active bike, finds pending payments now past
 * due, marks them missed, and updates the bike's missedCount/status.
 */
export async function runMissedPaymentSweep(): Promise<SweepResult> {
  const demo = false;
  const asOf = new Date();
  const snapshot = await bikesCol(demo).where("status", "==", "active").get();

  let paymentsMarkedMissed = 0;
  const bikesFlagged: string[] = [];

  for (const bikeDoc of snapshot.docs) {
    const bike = bikeFromDoc(bikeDoc.id, bikeDoc.data());
    const paymentsSnap = await paymentsCol(bikeDoc.id, demo)
      .where("status", "==", "pending")
      .get();
    const pendingPayments = paymentsSnap.docs.map((p) => paymentFromDoc(p.data()));
    if (pendingPayments.length === 0) continue;

    // planSweep needs the full picture to compute an accurate missedCount,
    // but only pending payments can change state here, so fetch all payments.
    const allPaymentsSnap = await paymentsCol(bikeDoc.id, demo).orderBy("weekNumber").get();
    const allPayments = allPaymentsSnap.docs.map((p) => paymentFromDoc(p.data()));

    const plan = planSweep(bike, allPayments, asOf);
    if (plan.paymentUpdates.length === 0 && !plan.statusChanged) continue;

    const batch = adminDb.batch();
    for (const update of plan.paymentUpdates) {
      batch.update(paymentsCol(bikeDoc.id, demo).doc(String(update.weekNumber)), update.patch);
      paymentsMarkedMissed++;
    }
    batch.update(bikeDoc.ref, {
      missedCount: plan.newMissedCount,
      status: plan.newStatus,
    });
    await batch.commit();

    if (plan.newStatus === "repossession_flagged") bikesFlagged.push(bikeDoc.id);
  }

  return {
    bikesScanned: snapshot.size,
    paymentsMarkedMissed,
    bikesFlagged,
  };
}

export { FieldValue };

const ownersCol = () => adminDb.collection("owners");

export async function getOwnerProfile(uid: string): Promise<OwnerProfile> {
  const doc = await ownersCol().doc(uid).get();
  const data = doc.data();
  return {
    firstName: data?.firstName ?? "",
    lastName: data?.lastName ?? "",
    phone: data?.phone ?? "",
  };
}

export async function saveOwnerProfile(uid: string, profile: OwnerProfile): Promise<void> {
  await ownersCol().doc(uid).set(profile, { merge: true });
}

const DEMO_OWNER_UID = "demo-user";

export const DEMO_OWNER = { uid: DEMO_OWNER_UID, email: "demo@rideiq.demo" };

function daysAgoISO(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return toISODate(d);
}

/** Wipes and recreates the sample fleet so every demo visit starts from the same clean state. */
export async function resetDemoData(): Promise<void> {
  const demo = true;
  const existing = await bikesCol(demo).get();
  await Promise.all([
    ...existing.docs.map(async (bikeDoc) => {
      const payments = await paymentsCol(bikeDoc.id, demo).get();
      const batch = adminDb.batch();
      payments.docs.forEach((p) => batch.delete(p.ref));
      batch.delete(bikeDoc.ref);
      await batch.commit();
    }),
    ownersCol().doc(DEMO_OWNER_UID).set({ firstName: "Demo", lastName: "Owner", phone: "024 000 0000" }),
  ]);

  const riders = [
    {
      bikeModel: "Royal 125 Eagle",
      riderName: "Kofi Mensah",
      riderPhone: "024 000 0001",
      riderPhotoUrl: "/demo/rider-kofi.jpg",
      capitalInvested: 11400,
      numPayments: 50,
      startDaysAgo: 56,
      paidWeeks: [1, 2, 3, 4, 5, 6, 7, 8],
      missedWeeks: [] as number[],
      reportedWeeks: [9],
    },
    {
      bikeModel: "Royal 125",
      riderName: "Yaw Boateng",
      riderPhone: "024 000 0002",
      riderPhotoUrl: "/demo/rider-yaw.jpg",
      capitalInvested: 10900,
      numPayments: 44,
      startDaysAgo: 42,
      paidWeeks: [1, 2, 3, 5],
      missedWeeks: [4],
      reportedWeeks: [] as number[],
    },
  ];

  await Promise.all(riders.map(async (rider) => {
    const bikeId = await createBike(
      {
        bikeModel: rider.bikeModel,
        plateNumber: "",
        riderName: rider.riderName,
        riderPhone: rider.riderPhone,
        startDate: daysAgoISO(rider.startDaysAgo),
        weeklyAmount: 400,
        numPayments: rider.numPayments,
        riderPhotoUrl: rider.riderPhotoUrl,
        idDocUrl: null,
        contractDocUrl: null,
        capitalInvested: rider.capitalInvested,
      },
      true
    );

    const snap = await paymentsCol(bikeId, demo).orderBy("weekNumber").get();
    const batch = adminDb.batch();
    for (const doc of snap.docs) {
      const payment = paymentFromDoc(doc.data());
      if (rider.paidWeeks.includes(payment.weekNumber)) {
        const madeUp = rider.missedWeeks.includes(payment.weekNumber - 1);
        batch.update(doc.ref, {
          status: "paid",
          paidDate: payment.dueDate,
          ...(madeUp ? { madeUpDate: payment.dueDate } : {}),
        });
      } else if (rider.reportedWeeks.includes(payment.weekNumber)) {
        batch.update(doc.ref, { reportedPaidDate: toISODate(new Date()) });
      } else if (rider.missedWeeks.includes(payment.weekNumber)) {
        batch.update(doc.ref, {
          status: "missed",
          missedDate: payment.dueDate,
          reason: "Bike was in the workshop",
        });
      }
    }
    await batch.commit();

    const bike = await getBikeWithPayments(bikeId, true);
    if (!bike) return;
    const plan = planSweep(bike, bike.payments, new Date());
    await bikesCol(demo).doc(bikeId).update({ missedCount: plan.newMissedCount, status: plan.newStatus });
  }));
}
