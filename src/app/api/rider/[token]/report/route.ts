import { NextResponse } from "next/server";
import { recordRiderActivity, reportPaymentByRider } from "@/lib/firebase/bikes-admin";
import { hasRiderAccess } from "@/lib/rider-access";

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const body = await request.json().catch(() => ({}));
  const weekNumber = Number(body.weekNumber);
  const action = body.action === "cancel" ? "cancel" : "report";

  // Every attempt is noted against the rider's link so the owner can see what happened, including
  // a browser that lost its PIN unlock and so never got as far as sending anything.
  const note = (ok: boolean, error: string | null) =>
    recordRiderActivity(token, {
      riderLastReport: {
        at: new Date().toISOString(),
        week: Number.isInteger(weekNumber) ? weekNumber : null,
        action,
        ok,
        error,
      },
    });

  if (!(await hasRiderAccess(token))) {
    await note(false, "This browser had not entered the PIN");
    return NextResponse.json({ error: "Please enter your PIN first." }, { status: 401 });
  }

  if (!Number.isInteger(weekNumber) || weekNumber <= 0) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  try {
    await reportPaymentByRider(token, weekNumber, action);
    await note(true, null);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Something went wrong.";
    await note(false, message);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
