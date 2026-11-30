export type BikeStatus =
  | "active"
  | "repossession_flagged"
  | "repossessed"
  | "completed";

export interface Bike {
  id: string;
  bikeModel: string;
  plateNumber: string | null;
  riderName: string;
  riderPhone: string;
  riderPhotoUrl: string | null;
  idDocUrl: string | null;
  contractDocUrl: string | null;
  /** What the owner paid out to acquire this bike (GHS); null until entered. */
  capitalInvested: number | null;
  /** ISO date string (yyyy-mm-dd) */
  startDate: string;
  weeklyAmount: number;
  numPayments: number;
  totalValue: number;
  graceAllowance: number;
  missedCount: number;
  status: BikeStatus;
  createdAt: string;
}

export type PaymentStatus = "pending" | "paid" | "missed";

export interface Payment {
  weekNumber: number;
  /** ISO date string (yyyy-mm-dd) */
  dueDate: string;
  amountDue: number;
  status: PaymentStatus;
  /** ISO date string, set when marked paid */
  paidDate: string | null;
  /** ISO date string, set when a previously-missed payment is later paid */
  madeUpDate: string | null;
  reason: string | null;
  /** The date the payment was auto-flagged missed, if ever */
  missedDate: string | null;
  /** ISO date the rider tapped "I've paid" on their page; cleared when the owner approves or rejects it */
  reportedPaidDate: string | null;
}

export interface BikeWithPayments extends Bike {
  payments: Payment[];
}

export interface NewBikeInput {
  bikeModel: string;
  plateNumber: string;
  riderName: string;
  riderPhone: string;
  startDate: string;
  weeklyAmount: number;
  numPayments: number;
  riderPhotoUrl: string | null;
  idDocUrl: string | null;
  contractDocUrl: string | null;
  capitalInvested: number | null;
}

/** What the owner can see about a rider's link: whether it was opened and what happened on the last report. */
export interface RiderActivity {
  /** ISO timestamp of the last successful PIN entry. */
  lastUnlockAt: string | null;
  lastReport: {
    at: string;
    week: number | null;
    action: "report" | "cancel";
    ok: boolean;
    error: string | null;
  } | null;
  /** ISO time until which wrong-PIN tries have locked the link; null when it isn't locked right now. */
  lockedUntil: string | null;
}

export interface OwnerProfile {
  firstName: string;
  lastName: string;
  phone: string;
}
