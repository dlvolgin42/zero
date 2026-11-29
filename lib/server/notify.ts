// Telegram messages from the login bot: when someone records an expense, everyone else in it who has a Telegram
// account hears about it: the amount, what for, who paid, what they owe or get back, and the whole balance between them.
// A bot may only write to people who opened it and pressed "Start" once; for everyone else Telegram refuses and the
// message is simply skipped. Needs TELEGRAM_BOT_TOKEN in the server's .env; without it nothing is sent.
import { balancesFor, fmt, pairDebts, type Cur, type Expense } from "@/lib/model";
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

// Telegram's HTML mode: titles and names are typed by people, so they are escaped.
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const owe = (v: number, cur: Cur) => (v > 0 ? `тебе вернут <b>${fmt(v, cur)}</b>` : v < 0 ? `с тебя <b>${fmt(-v, cur)}</b>` : "вы в расчёте");
const cap = (t: string) => t[0].toUpperCase() + t.slice(1);

// The message one participant gets (Telegram HTML):
//   🧾 900 ₽ — Бар
//   Кто платил: Дмитрий
//   С тебя 450 ₽
//
//   Всего между вами: с тебя 1 200 ₽
// "С тебя" / "тебе вернут" and "Кто платил" read right for anyone; "ты должен" or "платил" would need the gender.
// `totals`: the whole balance with each person this expense ties them to, in its currency (positive = they owe `to`).
export function notifyText(to: string, e: NewExpense, name: (id: string) => string, totals: Map<string, number>, debts = pairDebts({ payers: e.payers, shares: e.shares } as Expense)): string {
  const lines = [`🧾 <b>${fmt(e.amount, e.currency)}</b> — ${esc(e.title || "Трата")}`];
  lines.push(`Кто платил: ${e.payers.map((p) => (p.personId === to ? "ты" : esc(name(p.personId)))).join(", ")}`);
  const mine = debts.reduce((a, d) => a + (d.to === to ? d.amount : d.from === to ? -d.amount : 0), 0);
  if (mine !== 0) lines.push(cap(owe(mine, e.currency)));
  if (totals.size === 1) lines.push("", `Всего между вами: ${owe([...totals.values()][0], e.currency)}`);
  else if (totals.size > 1) lines.push("", "Всего:", ...[...totals].map(([id, v]) => `${esc(name(id))} — ${owe(v, e.currency)}`));
  return lines.join("\n");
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
    // Imported here, not at the top: data.ts imports this file.
    const { loadState } = await import("./data");
    let refused = 0;
    for (const c of chats) {
      // The whole balance with everyone this expense ties them to. loadState calls the person "me".
      const st = await loadState(c.person_id);
      const bal = balancesFor("me", st.expenses, st.nettings);
      const others = [...new Set(debts.flatMap((d) => (d.from === c.person_id ? [d.to] : d.to === c.person_id ? [d.from] : [])))];
      const totals = new Map(others.map((id) => [id, bal[id]?.[e.currency] ?? 0]));
      const r = await tg("sendMessage", {
        chat_id: c.chat, text: notifyText(c.person_id, e, name, totals, debts), parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: [[{ text: "Открыть Zero", url: appUrl() }]] },
      });
      if (!r.data?.ok) refused++;
    }
    // Usually "the person has not started the bot yet". Only counts are logged, no ids or names.
    if (refused) console.log(`notify: ${chats.length - refused} sent, ${refused} not delivered`);
  } catch (err) {
    console.error("notify failed:", err instanceof Error ? err.message : err);
  }
}
