import type { NextRequest } from "next/server";
import { withMe } from "@/lib/server/http";
import { botUsername } from "@/lib/server/notify";

// The bot that sends expense notifications, for the "open the bot" link in Settings. null when it is not set up.
export async function GET(request: NextRequest) {
  return withMe(request, async () => ({ username: await botUsername() }));
}
