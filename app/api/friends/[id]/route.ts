import type { NextRequest } from "next/server";
import { removeFriend } from "@/lib/server/data";
import { withMe } from "@/lib/server/http";

// Remove a friend from my list. Shared expenses are kept; adding the friend back brings the old balance back.
export async function DELETE(request: NextRequest, ctx: RouteContext<"/api/friends/[id]">) {
  const { id } = await ctx.params;
  return withMe(request, (me) => removeFriend(me, id));
}
