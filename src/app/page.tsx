import { isDemoUser, requireSessionUser } from "@/lib/session";
import { listBikesWithPayments } from "@/lib/firebase/bikes-admin";
import { collectedTotal, computeLiveMissedCount, computeLiveStatus, isPastDue, outstandingTotal } from "@/lib/payments";
import { formatGHS } from "@/lib/format";
import { DemoBanner } from "@/components/DemoBanner";
import { Navbar } from "@/components/Navbar";
import { StatCard } from "@/components/StatCard";
import { PendingApprovals, type PendingApproval } from "@/components/PendingApprovals";
import { PendingWatcher } from "@/components/PendingWatcher";
import { BikeCard } from "@/components/BikeCard";

export default async function DashboardPage() {
  const user = await requireSessionUser();
  const demo = isDemoUser(user);
  const bikes = await listBikesWithPayments(demo);
  const asOf = new Date();

  const derived = bikes.map((bike) => ({
    bike,
    missedCount: computeLiveMissedCount(bike.payments, asOf),
    liveStatus: computeLiveStatus(bike, bike.payments, asOf),
  }));

  const activeBikes = derived.filter(
    (d) => d.liveStatus === "active" || d.liveStatus === "repossession_flagged"
  ).length;

  // A repossessed bike is closed: what it still owed is void, but money it already paid
  // stays in the collected totals.
  const counted = bikes.filter((bike) => bike.status !== "repossessed");

  const now = new Date();
  const collectedThisMonth = bikes.reduce((sum, bike) => {
    const monthPaid = bike.payments
      .filter((p) => {
        if (p.status !== "paid" || !p.paidDate) return false;
        const d = new Date(p.paidDate);
        return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
      })
      .reduce((s, p) => s + p.amountDue, 0);
    return sum + monthPaid;
  }, 0);

  const totalCollected = bikes.reduce((sum, bike) => sum + collectedTotal(bike.payments), 0);
  const totalLeft = counted.reduce((sum, bike) => sum + outstandingTotal(bike.payments), 0);

  const inGraceZone = derived.filter(
    (d) => d.liveStatus === "active" && d.missedCount > 0
  ).length;
  const flagged = derived.filter((d) => d.liveStatus === "repossession_flagged").length;

  const statusWeight: Record<string, number> = {
    repossession_flagged: 0,
    active: 1,
    repossessed: 2,
    completed: 3,
  };

  const pending: PendingApproval[] = counted
    .flatMap((bike) =>
      bike.payments
        .filter((p) => p.status !== "paid" && p.reportedPaidDate !== null)
        .map((p) => ({
          bikeId: bike.id,
          riderName: bike.riderName,
          riderPhotoUrl: bike.riderPhotoUrl,
          weekNumber: p.weekNumber,
          amount: p.amountDue,
          dueDate: p.dueDate,
          reportedDate: p.reportedPaidDate!,
          late: p.status === "missed" || isPastDue(p.dueDate, now),
        }))
    )
    .sort((a, b) => a.reportedDate.localeCompare(b.reportedDate));

  const sorted = [...derived].sort((a, b) => {
    const weightDiff = statusWeight[a.liveStatus] - statusWeight[b.liveStatus];
    if (weightDiff !== 0) return weightDiff;
    return b.missedCount - a.missedCount;
  });

  return (
    <div className="flex-1 flex flex-col">
      {demo && <DemoBanner />}
      <Navbar />

      <div className="px-4 sm:px-10 py-6 sm:py-9 pb-16 sm:pb-14 flex-1">
        <PendingWatcher signature={pending.map((p) => `${p.bikeId}:${p.weekNumber}`).sort().join("|")} />
        <PendingApprovals items={pending} />

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 sm:gap-4.5 mb-8 sm:mb-9">
          <StatCard label="Active bikes" value={String(activeBikes)} />
          <StatCard label="Collected this month" value={formatGHS(collectedThisMonth)} />
          <StatCard label="Total collected" value={formatGHS(totalCollected)} />
          <StatCard label="Total amount left" value={formatGHS(totalLeft)} />
          <StatCard
            label="In grace zone"
            value={String(inGraceZone)}
            color="var(--color-status-grace-fg)"
          />
          <StatCard
            label="Flagged for repossession"
            value={String(flagged)}
            color="var(--color-status-flagged-fg)"
          />
        </div>

        <div className="flex items-baseline justify-between mb-4.5">
          <h1 className="text-lg sm:text-xl font-extrabold">Your bikes</h1>
          <span className="text-[13.5px] text-muted font-semibold hidden sm:inline">
            Sorted: overdue &amp; flagged first
          </span>
        </div>

        {sorted.length === 0 ? (
          <div className="bg-white border border-border rounded-2xl p-10 text-center text-muted font-semibold">
            No bikes yet. Add your first bike to generate its payment schedule.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4.5 sm:gap-5.5">
            {sorted.map(({ bike }) => (
              <BikeCard key={bike.id} bike={bike} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
