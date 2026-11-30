import { NextResponse } from "next/server";
import { isDemoUser, requireApiUser } from "@/lib/session";
import { listPendingReportKeys } from "@/lib/firebase/bikes-admin";

/** Which rider reports are waiting for approval, as one string the dashboard compares to what it shows. */
export async function GET() {
  const user = await requireApiUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const keys = await listPendingReportKeys(isDemoUser(user));
  return NextResponse.json({ signature: keys.join("|") }, { headers: { "Cache-Control": "no-store" } });
}
