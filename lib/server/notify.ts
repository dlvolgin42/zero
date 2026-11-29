// Telegram messages from the login bot: when someone records an expense, everyone else in it who has a Telegram
// account hears about it ("Дмитрий: новая трата «Бар» — 900 ₽ ... Кому отдать: Дмитрий, 450 ₽").
// Names stay in the nominative and no verb carries a gender: names cannot be declined reliably.
// A bot may only write to people who opened it and pressed "Start" once; for everyone else Telegram refuses and the
// message is simply skipped. Needs TELEGRAM_BOT_TOKEN in the server's .env; without it nothing is sent.
import { fmt, pairDebts, type Cur, type Expense } from "@/lib/model";
import { appUrl } from "./auth";
import { db } from "./db";

type Part = { personId: string; amount: number };
export type NewExpense = { title: string; amount: number; currency: Cur; payers: Part[]; shares: Part[] };

const token = () => process.env.TELEGRAM_BOT_TOKEN ?? "";
export const notifyConfigured = () => !!token();

async function tg(method: string, body?: unknown) {
  const res = await fetch(`https://api.telegram.org/bot${token()}/${method}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(6000),
  });
  return { status: res.status, data: (await res.json().catch(() => null)) as { ok?: boolean; result?: unknown; description?: string } | null };
}

// The bot's @username, for the "open the bot" link in Settings. Asked from Telegram once and kept.
let botName: string | null | undefined;
export async function botUsername(): Promise<string | null> {
  if (!notifyConfigured()) return null;
  if (botName !== undefined) return botName;
  try {
    const r = await tg("getMe");
    const me = r.data?.result as { id?: number; username?: string } | undefined;
    botName = me?.username ?? null;
    // The login (TELEGRAM_CLIENT_ID) and the messages should come from the same bot, or people would have to start a
    // second, unfamiliar bot. Logged once; the id is public, the token is never printed.
    const loginId = process.env.TELEGRAM_CLIENT_ID;
    if (me?.id && loginId && String(me.id) !== loginId) console.warn(`notify: TELEGRAM_BOT_TOKEN is for bot ${me.id}, but login uses ${loginId}`);
  } catch (e) {
    console.error("notify: getMe failed:", e instanceof Error ? e.message : e);
    return null; // not cached: try again next time
  }
  return botName;
}

// The message one participant gets, in plain lines (the app link is added after them).
export function notifyLines(to: string, actorId: string, e: NewExpense, name: (id: string) => string, debts = pairDebts({ payers: e.payers, shares: e.shares } as Expense)): string[] {
  const lines = [`${name(actorId)}: новая трата «${e.title || "Трата"}» — ${fmt(e.amount, e.currency)}`];
  lines.push(`Платил: ${e.payers.map((p) => (p.personId === to ? "ты" : name(p.personId))).join(", ")}`);
  const share = e.shares.find((s) => s.personId === to)?.amount ?? 0;
  if (share > 0) lines.push(`Твоя доля: ${fmt(share, e.currency)}`);
  for (const d of debts) {
    if (d.from === to) lines.push(`Кому отдать: ${name(d.to)}, ${fmt(d.amount, e.currency)}`);
    if (d.to === to) lines.push(`Тебе вернёт: ${name(d.from)}, ${fmt(d.amount, e.currency)}`);
  }
  return lines;
}

// Called after a new expense is saved. Never throws: a message that cannot be sent must not break saving.
export async function notifyNewExpense(actorId: string, e: NewExpense): Promise<void> {
  if (!notifyConfigured()) return;
  try {
    const ids = [...new Set([...e.payers, ...e.shares].map((p) => p.personId))];
    const sql = db();
    const names = new Map((await sql<{ id: string; name: string }[]>`select id, name from people where id = any(${ids}::uuid[])`).map((r) => [r.id, r.name]));
    const chats = await sql<{ person_id: string; chat: string }[]>`
      select person_id, provider_user_id as chat from identities
      where provider = 'telegram' and person_id = any(${ids}::uuid[]) and person_id <> ${actorId}`;
    if (chats.length === 0) return;
    const name = (id: string) => names.get(id) ?? "кто-то";
    const debts = pairDebts({ payers: e.payers, shares: e.shares } as Expense);
    let refused = 0;
    for (const c of chats) {
      const lines = notifyLines(c.person_id, actorId, e, name, debts);
      lines.push("", appUrl());
      const r = await tg("sendMessage", { chat_id: c.chat, text: lines.join("\n"), link_preview_options: { is_disabled: true } });
      if (!r.data?.ok) refused++;
    }
    // Usually "the person has not started the bot yet". Only counts are logged, no ids or names.
    if (refused) console.log(`notify: ${chats.length - refused} sent, ${refused} not delivered`);
  } catch (err) {
    console.error("notify failed:", err instanceof Error ? err.message : err);
  }
}
