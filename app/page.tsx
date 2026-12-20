"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowLeft, CalendarDays, Camera, Check, ChevronLeft, ChevronRight, HandCoins, Send, Shuffle, Trash2, ChevronDown, Copy, Delete, Divide, Equal, Hash, Minus, Mic, Percent, Search, Plus, UserPlus, X } from "lucide-react";
import {
  App, Block, BlockTitle, Button, Chip, Link, List, ListInput, ListItem,
  Navbar, Page, Segmented, SegmentedButton,
} from "konsta/react";
import { ME, demoExpenses, demoPeople } from "@/lib/demo";
import {
  CURS, CUR_INFO, Cur, CurMap, Expense, Netting, Person, SYMBOL,
  balancesFor, fmt, involves, nonZero, num, pairDebts, rate, setRates as applyRates, splitEqual,
} from "@/lib/model";
import { Draft, parsePhrase } from "@/lib/parse";
import { avatarUri, isPhoto } from "@/lib/avatar";
import type { State } from "@/lib/server/data";
import { BottomSheet } from "@/components/BottomSheet";
import { PillSegmented } from "@/components/PillSegmented";
import { VoiceControl } from "@/components/VoiceControl";

type Screen =
  | { s: "login" }
  | { s: "home" }
  | { s: "friend"; id: string }
  | { s: "expense"; id: string }
  | { s: "net"; id: string }
  | { s: "history" }
  | { s: "settings" }
  // New or edited expense: a full page of its own, so back, swipe right and the Android back button close it.
  | { s: "form"; editId?: string; draft?: Draft; source: "manual" | "voice"; key: number };

type ThemePref = "auto" | "ios" | "material";
const THEME_KEY = "theme-pref";

const today = () => new Date().toISOString().slice(0, 10);
const uid = () => Math.random().toString(36).slice(2, 10);
// Expenses get their id on the device, so saving the same one twice never makes a duplicate.
const uuid = () => crypto.randomUUID();
const ruDate = (d: string) => new Date(d).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
const detectTheme = (): "ios" | "material" => (/android/i.test(navigator.userAgent) ? "material" : "ios");

const muted = "text-sm opacity-55";
const pos = "text-[#0E9F6E]";
const neg = "text-[#E0245E]";
// Brand: near-black ink on a light neutral base; lavender appears only in the logo and the plus icon.
const INK = "text-[#111827]";
const selectedChip = {
  fillBgIos: "bg-[#111827]", fillTextIos: "text-white",
  fillBgMaterial: "bg-[#111827]", fillTextMaterial: "text-white",
};
const mainBtn = {
  fillBgIos: "bg-[#111827] active:bg-black", fillBgMaterial: "bg-[#111827]",
  fillTextIos: "text-white", fillTextMaterial: "text-white",
};
const tonalBtn = {
  tonalBgIos: "bg-black/5 active:bg-black/10", tonalBgMaterial: "bg-black/5",
  tonalTextIos: INK, tonalTextMaterial: INK,
};
const clearBtn = { textIos: INK, textMaterial: INK };
const inkLink = { textIos: INK, textMaterial: INK, navbarTextIos: INK, navbarTextMaterial: INK };

type InputEv = React.ChangeEvent<HTMLInputElement>;

function Money({ v, cur }: { v: number; cur: Cur }) {
  return <span className={v > 0 ? pos : neg}>{v > 0 ? "+" : "−"}{fmt(v, cur)}</span>;
}

// Numbers that count from the old value to the new one, so a change is visible instead of just replacing the figure.
function useCountUp(target: number, initial: number = target, ms = 800) {
  const [shown, setShown] = useState(initial);
  const current = useRef(initial);
  useEffect(() => {
    if (target === current.current) return;
    const from = current.current, start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      // Whole units while counting, so cents do not flicker; the exact value lands at the end.
      const v = t < 1 ? Math.round((from + (target - from) * (1 - Math.pow(1 - t, 3))) / 100) * 100 : target;
      current.current = v; setShown(v);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return shown;
}

// `from` is only used when the figure first appears together with a change (e.g. a brand-new currency starts from 0).
// `bare`: no + or − in front, for places where words already say who owes whom.
function AnimatedMoney({ v, cur, from, bare }: { v: number; cur: Cur; from?: number; bare?: boolean }) {
  const shown = useCountUp(v, from ?? v);
  return <span className={v > 0 ? pos : neg}>{bare ? "" : v > 0 ? "+" : "−"}{fmt(Math.abs(shown), cur)}</span>;
}

function AnimatedNum({ v }: { v: number }) {
  return <>{num(useCountUp(v))}</>;
}

// A "+500 ₽" chip that pops up beside a balance and floats away, showing what the last expense added.
function DeltaBadge({ ch }: { ch?: CurMap }) {
  const items = nonZero(ch);
  if (items.length === 0) return null;
  return (
    <span className="delta-float pointer-events-none absolute top-[28%] right-full z-10 mr-1 flex flex-col items-end gap-0.5">
      {items.map(([c, d]) => (
        <span key={c} className={`rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-white shadow-md ${d > 0 ? "bg-[#0E9F6E]" : "bg-[#E0245E]"}`}>{d > 0 ? "+" : "−"}{fmt(d, c)}</span>
      ))}
    </span>
  );
}

function Face({ person, className = "size-10" }: { person: Person; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={avatarUri(person.avatarSeed ?? person.id)} alt="" draggable={false} className={`${className} shrink-0 rounded-full bg-black/5 object-cover`} />;
}

// A friend's balance in words: what they owe me and what I owe them, each under its own heading.
function BalanceLines({ m, ch }: { m: CurMap | undefined; ch?: CurMap }) {
  const items = nonZero(m);
  if (items.length === 0) return <div className="opacity-40">В расчёте</div>;
  const group = (label: string, list: typeof items) => list.length > 0 && (
    <div>
      <div className="text-sm font-normal opacity-55">{label}</div>
      {list.map(([c, v]) => <div key={c}><AnimatedMoney bare v={v} cur={c} from={ch?.[c] ? v - ch[c]! : undefined} /></div>)}
    </div>
  );
  return <div className="space-y-2">{group("Мне должны", items.filter(([, v]) => v > 0))}{group("Я должен", items.filter(([, v]) => v < 0))}</div>;
}

function Chips<T extends string>({ options, selected, onPick, extra }: {
  options: { value: T; label: string }[]; selected: T[]; onPick: (v: T) => void; extra?: React.ReactNode;
}) {
  return (
    <Block className="flex flex-wrap gap-2">
      {options.map((o) => (
        <Chip key={o.value} outline={!selected.includes(o.value)} colors={selectedChip}
          className="!h-10 cursor-pointer !px-4 !text-base" onClick={() => onPick(o.value)}>{o.label}</Chip>
      ))}
      {extra}
    </Block>
  );
}

// All currencies on one line, so every friend row has the same height.
function BalanceInline({ m, ch }: { m: CurMap | undefined; ch?: CurMap }) {
  const items = nonZero(m);
  // Nothing to show, but the row keeps its height so all friend rows stay equal.
  if (items.length === 0) return <span aria-hidden className="invisible">0</span>;
  // In words, so nobody has to guess what + and − mean: "мне должны 2 000 ₽ · я должен 100 €".
  const group = (label: string, list: typeof items) => list.length > 0 && (
    <span className="flex items-baseline gap-x-2 whitespace-nowrap">
      <span className="text-xs opacity-55">{label}</span>
      {list.map(([c, v]) => <AnimatedMoney key={c} bare v={v} cur={c} from={ch?.[c] ? v - ch[c]! : undefined} />)}
    </span>
  );
  // When money goes both ways the second group drops to its own line rather than being cut off.
  return <span className="flex flex-wrap gap-x-3 gap-y-0.5 overflow-hidden">{group("мне должны", items.filter(([, v]) => v > 0))}{group("я должен", items.filter(([, v]) => v < 0))}</span>;
}

// My net result in one expense, optionally only against one person.
function myNet(e: Expense, other?: string): number {
  let v = 0;
  for (const d of pairDebts(e)) {
    if (d.to === ME && (!other || d.from === other)) v += d.amount;
    if (d.from === ME && (!other || d.to === other)) v -= d.amount;
  }
  return v;
}

export default function Root() {
  const [stack, setStack] = useState<Screen[]>([{ s: "login" }]);
  const [people, setPeople] = useState<Person[]>([{ id: ME, name: "Я", hasAccount: true }]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  // Ids of my friends, in the server's order. null = demo mode, where everybody except me counts as a friend.
  const [friendIds, setFriendIds] = useState<string[] | null>(null);
  const [nettings, setNettings] = useState<Netting[]>([]);
  // Currency a new expense starts with (a friend's last shared currency wins). Chosen in Settings, kept on this device.
  const [defaultCur, setDefaultCur] = useState<Cur>("RUB");
  useEffect(() => {
    try { const c = localStorage.getItem("default-cur"); if (c && (CURS as string[]).includes(c)) setDefaultCur(c as Cur); } catch {}
  }, []);
  const chooseDefaultCur = (c: Cur) => { setDefaultCur(c); try { localStorage.setItem("default-cur", c); } catch {} };
  const [addOpen, setAddOpen] = useState(false);
  // "Return a debt" sheet, opened from a friend's page.
  const [settleWith, setSettleWith] = useState<Person | null>(null);
  const [settleOpen, setSettleOpen] = useState(false);
  // Called with the new person's id when "add person" was opened from the expense form.
  const [addCb, setAddCb] = useState<((id: string) => void) | null>(null);
  const openForm = (f: { editId?: string; draft?: Draft; source: "manual" | "voice" }) => go({ s: "form", ...f, key: Date.now() });
  const [recActive, setRecActive] = useState(false);
  const [profileName, setProfileName] = useState("Дмитрий");
  // "loading": asking the server who we are; "anon": not logged in; "user": logged in with Telegram;
  // "demo": the server has no database (local development), so the old demo login is offered.
  const [auth, setAuth] = useState<"loading" | "anon" | "user" | "demo">("loading");
  // Opened inside Telegram (a link tapped in a chat): its built-in browser marks itself in the user agent on Android and
  // with TelegramWebviewProxy on iOS. And whether the server came back from a failed login (?login=failed).
  const [inTelegram, setInTelegram] = useState(false);
  const [loginFailed, setLoginFailed] = useState(false);
  useEffect(() => {
    const w = window as unknown as { TelegramWebviewProxy?: unknown; TelegramWebview?: unknown };
    setInTelegram(/Telegram/i.test(navigator.userAgent) || !!w.TelegramWebviewProxy || !!w.TelegramWebview);
    setLoginFailed(new URLSearchParams(location.search).get("login") === "failed");
  }, []);
  const nameTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [friendOrder, setFriendOrder] = useState<string[]>([]);
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [curOpen, setCurOpen] = useState(false);
  // The Telegram bot that sends expense notifications (its @username), asked from the server when logged in.
  const [bot, setBot] = useState<string | null>(null);
  useEffect(() => {
    if (auth !== "user") return;
    fetch("/api/telegram/bot").then((r) => (r.ok ? r.json() : null)).then((d) => setBot(d?.username ?? null)).catch(() => {});
  }, [auth]);
  const [curQ, setCurQ] = useState("");
  const [avatarSeeds, setAvatarSeeds] = useState<string[]>([]);
  const [toast, setToast] = useState<{ text: string; action?: { label: string; run: () => void } } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = (text: string, action?: { label: string; run: () => void }) => {
    setToast({ text, action });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), action ? 7000 : 3500);
  };
  const [pref, setPref] = useState<ThemePref>("auto");
  const [detected, setDetected] = useState<"ios" | "material">("ios");

  // Device look: Android gets Material, everything else iOS; a manual choice wins.
  useEffect(() => {
    setDetected(detectTheme());
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "ios" || saved === "material") setPref(saved);
    } catch {}
  }, []);
  // Profile (name and avatar) is kept on this device until the real account exists.
  useEffect(() => {
    try {
      const n = localStorage.getItem("profile-name");
      if (n) setProfileName(n);
      const a = localStorage.getItem("avatar-seed");
      if (a) setPeople((ps) => ps.map((x) => (x.id === ME ? { ...x, avatarSeed: a } : x)));
    } catch {}
  }, []);
  // Manual friend order, kept on this device (it moves to the database with the real account).
  useEffect(() => {
    if (authRef.current === "user") return;
    try { const o = JSON.parse(localStorage.getItem("friend-order") ?? "[]"); if (Array.isArray(o)) setFriendOrder(o.filter((x) => typeof x === "string")); } catch {}
  }, [auth === "demo"]); // eslint-disable-line react-hooks/exhaustive-deps
  const apiCall = async (method: string, url: string, body?: unknown) => {
    const r = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error(String(r.status));
    return r.json().catch(() => null);
  };
  // Real link from the server; demo mode has no server, so it gets a sample link.
  const getInviteUrl = async (ghostId?: string): Promise<string> =>
    authRef.current === "user"
      ? ((await apiCall("GET", ghostId ? `/api/invite?ghost=${encodeURIComponent(ghostId)}` : "/api/invite")) as { url: string }).url
      : `${location.origin}/join/demo`;
  const applyState = (st: State) => {
    // The server calls me "me" with my real name; inside the app I am "Я".
    setPeople(st.people.map((p) => (p.id === ME ? { ...p, name: "Я" } : p)));
    setFriendIds(st.friendIds);
    setFriendOrder(st.manualOrder ? st.friendIds : []);
    setExpenses(st.expenses);
    setNettings(st.nettings);
  };
  const refresh = async () => {
    try { applyState((await apiCall("GET", "/api/state")) as State); } catch { notify("Не удалось обновить данные с сервера"); }
  };
  // Real rates for converting debts. Until they arrive (and in demo mode) the built-in sample rates are used.
  const [ratesDay, setRatesDay] = useState<string | null>(null);
  const loadRates = async () => {
    try {
      const r = (await apiCall("GET", "/api/rates")) as { day: string | null; perUsd: Record<string, number> };
      if (r.day) { applyRates(r.perUsd as Partial<Record<Cur, number>>); setRatesDay(r.day); }
    } catch {}
  };
  const enterDemo = () => {
    setPeople(demoPeople); setExpenses(demoExpenses); setNettings([]); setFriendIds(null);
    setStack([{ s: "home" }]);
  };

  // Who is logged in? The cookie is HttpOnly, so only the server can tell. Checked at start and whenever the user
  // comes back to the tab (after confirming in the Telegram app on a phone the browser is still waiting in the background).
  const authRef = useRef(auth);
  authRef.current = auth;
  useEffect(() => {
    let off = false;
    const boot = async () => {
      try {
        const r = await fetch("/api/me");
        if (off) return;
        if (r.ok) {
          const me = (await r.json()) as { name: string };
          const st = (await apiCall("GET", "/api/state")) as State;
          if (off) return;
          applyState(st);
          setProfileName(me.name);
          setAuth("user");
          setStack([{ s: "home" }]);
          void loadRates();
        } else setAuth(r.status === 503 ? "demo" : "anon");
      } catch { if (!off) { setAuth("anon"); notify("Не удалось загрузить данные. Обнови страницу"); } }
    };
    void boot();
    const onVisible = () => { if (document.visibilityState === "visible" && authRef.current === "anon") void boot(); };
    document.addEventListener("visibilitychange", onVisible);
    if (new URLSearchParams(location.search).get("login") === "failed") {
      history.replaceState(null, "", location.pathname);
      notify("Не удалось войти через Telegram. Попробуй ещё раз");
    }
    return () => { off = true; document.removeEventListener("visibilitychange", onVisible); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const reorderFriends = (ids: string[]) => {
    setFriendOrder(ids);
    if (auth === "user") void apiCall("PUT", "/api/friends/order", { ids }).catch(() => notify("Не удалось сохранить порядок"));
    else { try { localStorage.setItem("friend-order", JSON.stringify(ids)); } catch {} }
  };
  const patchMe = (body: { name?: string; avatarSeed?: string }) =>
    fetch("/api/me", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => {});
  const rename = (n: string) => {
    setProfileName(n);
    if (auth === "user") {
      if (nameTimer.current) clearTimeout(nameTimer.current);
      if (n.trim()) nameTimer.current = setTimeout(() => void patchMe({ name: n }), 600);
    } else { try { localStorage.setItem("profile-name", n); } catch {} }
  };
  const pickAvatar = (seed: string) => {
    setPeople((ps) => ps.map((x) => (x.id === ME ? { ...x, avatarSeed: seed } : x)));
    if (auth === "user") void patchMe({ avatarSeed: seed });
    else { try { localStorage.setItem("avatar-seed", seed); } catch {} }
    setAvatarOpen(false);
  };
  // Centre-crops a chosen picture to a 256 px square JPEG (about 20 KB) and uses it as the avatar.
  const uploadPhoto = async (file: File) => {
    try {
      const bmp = await createImageBitmap(file);
      const side = Math.min(bmp.width, bmp.height);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 256;
      canvas.getContext("2d")!.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 256, 256);
      pickAvatar(canvas.toDataURL("image/jpeg", 0.82));
    } catch { notify("Не получилось открыть это фото"); }
  };
  const logout = async () => {
    // The next account on this device starts from a clean "last shown" state.
    seen.current = undefined;
    try { localStorage.removeItem("seen-balances"); } catch {}
    if (auth === "user") { try { await fetch("/api/auth/logout", { method: "POST" }); } catch {} setAuth("anon"); }
    depth.current = 0;
    setStack([{ s: "login" }]);
  };
  const freshSeeds = (keep: string) => [keep, ...Array.from({ length: 11 }, () => Math.random().toString(36).slice(2, 10))];
  const openAvatarPicker = () => { setAvatarSeeds(freshSeeds(people.find((x) => x.id === ME)?.avatarSeed ?? ME)); setAvatarOpen(true); };
  const theme = pref === "auto" ? detected : pref;

  const screen = stack[stack.length - 1];
  // Screens are mirrored in the browser history, so the Android back button/gesture and Safari's back swipe go to the
  // previous screen instead of leaving the app. `depth` counts the history entries we pushed.
  const depth = useRef(0);
  const go = (s: Screen) => {
    setStack((st) => [...st, s]);
    try { history.pushState({ z: 1 }, ""); depth.current++; } catch {}
  };
  const back = () => {
    if (depth.current > 0) history.back();
    else setStack((st) => (st.length > 1 ? st.slice(0, -1) : st));
  };
  useEffect(() => {
    const onPop = () => { if (depth.current > 0) depth.current--; setStack((st) => (st.length > 1 ? st.slice(0, -1) : st)); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Swipe right anywhere = back (installed iOS apps have no system back gesture). Like dragging a sheet away: the page
  // follows the finger with the previous page revealed under it, and it only goes back once dragged past the middle
  // (or flicked fast); otherwise it springs back. Styles are written straight to the layers, not through React state,
  // so the app is not re-rendered on every finger move.
  const [peek, setPeek] = useState(false);
  const layerEls = useRef<Record<number, HTMLDivElement | null>>({});
  const settling = useRef(false); // a finished swipe is still animating: ignore new ones
  const swipe = useRef({ canBack: false, back, depth: 1 });
  swipe.current = { canBack: stack.length > 1 && !addOpen && !avatarOpen && !curOpen && !recActive, back, depth: stack.length };
  const clearLayerStyles = () => {
    for (const el of Object.values(layerEls.current)) if (el) { el.style.transition = ""; el.style.transform = ""; el.style.boxShadow = ""; }
  };
  // Whenever the stack changes the page is at rest again: drop the leftover drag styles and the page underneath.
  useEffect(() => {
    clearLayerStyles();
    settling.current = false;
    setPeek(false);
  }, [stack.length]);
  useEffect(() => {
    const EDGE = 30;
    const MS = 280;
    const EASE = `transform ${MS}ms cubic-bezier(0.32, 0.72, 0, 1)`;
    type Drag = { x0: number; y0: number; w: number; lock: "pending" | "swipe" | "scroll"; base: number; x: number; samples: { t: number; x: number }[] };
    let g: Drag | null = null;
    let quietUntil = 0; // the lift of the finger after a swipe must not count as a tap
    const paint = (x: number, w: number, animate: boolean) => {
      const n = swipe.current.depth;
      const top = layerEls.current[n - 1], under = layerEls.current[n - 2];
      if (!top) return;
      const p = Math.min(1, Math.max(0, x / w));
      top.style.transition = animate ? EASE : "none";
      top.style.transform = `translate3d(${x}px, 0, 0)`;
      top.style.boxShadow = x > 0 ? "-10px 0 30px rgba(17, 24, 39, 0.18)" : "";
      if (under) {
        under.style.transition = animate ? EASE : "none";
        under.style.transform = `translate3d(${-(1 - p) * w * 0.25}px, 0, 0)`;
        const dim = under.querySelector<HTMLElement>("[data-dim]");
        if (dim) { dim.style.transition = animate ? `opacity ${MS}ms ease` : "none"; dim.style.opacity = String(0.12 * (1 - p)); }
      }
    };
    const start = (e: TouchEvent) => {
      g = null;
      if (settling.current || e.touches.length !== 1) return;
      if (!swipe.current.canBack || document.documentElement.classList.contains("sheet-open")) return;
      if ((e.target as HTMLElement).closest("input, select, textarea, [data-no-swipe]")) return;
      const t = e.touches[0];
      // A swipe from the very left edge belongs to the system: iOS's own "back" (it slides the whole page and shows
      // its snapshot of the previous one) and Android's back gesture. Doing ours at the same time showed two home
      // screens side by side, in Safari and in the home-screen app alike, so the edge is always left to the system.
      if (t.clientX < EDGE) return;
      g = { x0: t.clientX, y0: t.clientY, w: window.innerWidth, lock: "pending", base: 0, x: 0, samples: [] };
    };
    const move = (e: TouchEvent) => {
      if (!g || g.lock === "scroll") return;
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - g.x0, dy = t.clientY - g.y0;
      if (g.lock === "pending") {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        // Mostly sideways and to the right: this is a swipe. Anything else is scrolling or something else; leave it alone.
        if (dx > 0 && Math.abs(dy) < dx * 0.6) { g.lock = "swipe"; g.base = dx; flushSync(() => setPeek(true)); }
        else { g.lock = "scroll"; return; }
      }
      if (e.cancelable) e.preventDefault(); // no page scrolling or rubber-banding while dragging
      g.x = Math.min(g.w, Math.max(0, dx - g.base));
      g.samples.push({ t: e.timeStamp, x: g.x });
      if (g.samples.length > 6) g.samples.shift();
      paint(g.x, g.w, false);
    };
    const end = (e: TouchEvent) => {
      const d = g; g = null;
      if (!d || d.lock !== "swipe") return;
      const a = d.samples[0], b = d.samples[d.samples.length - 1];
      const speed = a && b && b.t > a.t ? (b.x - a.x) / (b.t - a.t) : 0; // px per ms over the last few moves
      const commit = e.type !== "touchcancel" && (d.x > d.w * 0.5 || (speed > 0.6 && d.x > 30));
      settling.current = true;
      quietUntil = performance.now() + 400;
      if (commit) {
        paint(d.w, d.w, true);
        setTimeout(() => {
          swipe.current.back();
          // The stack effect above resets everything; if going back somehow did not happen, put the page back.
          setTimeout(() => { if (settling.current) { clearLayerStyles(); settling.current = false; setPeek(false); } }, 700);
        }, MS);
      } else {
        paint(0, d.w, true);
        setTimeout(() => { clearLayerStyles(); settling.current = false; setPeek(false); }, MS);
      }
    };
    const swallowClick = (e: MouseEvent) => { if (performance.now() < quietUntil) { e.stopPropagation(); e.preventDefault(); } };
    window.addEventListener("touchstart", start, { passive: true });
    window.addEventListener("touchmove", move, { passive: false });
    window.addEventListener("touchend", end);
    window.addEventListener("touchcancel", end);
    window.addEventListener("click", swallowClick, true);
    return () => {
      window.removeEventListener("touchstart", start); window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", end); window.removeEventListener("touchcancel", end);
      window.removeEventListener("click", swallowClick, true);
    };
  }, []);
  const name = (id: string) => people.find((p) => p.id === id)?.name ?? "?";
  const balances = useMemo(() => balancesFor(ME, expenses, nettings), [expenses, nettings]);
  // What changed per friend and currency since this device last showed the home screen. Shown once there as a floating
  // chip, a row flash and a count-up: after my own expense when I come back home, after someone else's on my next visit.
  // The last shown balances are kept on the device (only in memory in demo mode); the very first visit shows nothing.
  const [changes, setChanges] = useState<Record<string, CurMap>>({});
  const changesTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seen = useRef<Record<string, CurMap> | null | undefined>(undefined); // undefined: not loaded yet
  const SEEN_KEY = "seen-balances";
  useEffect(() => {
    if (stack[stack.length - 1].s !== "home" || (auth !== "user" && auth !== "demo")) return;
    if (seen.current === undefined) {
      seen.current = null;
      if (auth === "user") { try { seen.current = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "null"); } catch {} }
    }
    const before = seen.current;
    seen.current = balances;
    if (auth === "user") { try { localStorage.setItem(SEEN_KEY, JSON.stringify(balances)); } catch {} }
    if (!before) return;
    const diff: Record<string, CurMap> = {};
    for (const id of new Set([...Object.keys(before), ...Object.keys(balances)]))
      for (const c of CURS) {
        const d = (balances[id]?.[c] ?? 0) - (before[id]?.[c] ?? 0);
        if (d !== 0) (diff[id] ??= {})[c] = d;
      }
    if (Object.keys(diff).length === 0) return;
    setChanges(diff);
    if (changesTimer.current) clearTimeout(changesTimer.current);
    changesTimer.current = setTimeout(() => setChanges({}), 3300);
  }, [balances, stack, auth]);
  const tags = [...new Set(expenses.map((e) => e.tag).filter(Boolean))] as string[];

  const addPerson = async (n: string): Promise<string> => {
    if (auth !== "user") {
      // Demo mode does what the server does: a removed person without an account comes back under the same name.
      const visible = friendIds ?? people.filter((p) => p.id !== ME).map((p) => p.id);
      const back = people.find((p) => p.id !== ME && !p.hasAccount && !visible.includes(p.id) && p.name.trim().toLowerCase() === n.trim().toLowerCase());
      if (back) { setFriendIds([...visible, back.id]); return back.id; }
      const id = uid();
      setPeople((ps) => [...ps, { id, name: n, hasAccount: false }]);
      if (friendIds) setFriendIds([...friendIds, id]);
      return id;
    }
    // The server may hand back a person removed earlier (same name, no account), who is then already known here.
    const p = (await apiCall("POST", "/api/friends", { name: n })) as Person;
    setPeople((ps) => (ps.some((x) => x.id === p.id) ? ps : [...ps, p]));
    setFriendIds((f) => [...(f ?? []).filter((x) => x !== p.id), p.id]);
    return p.id;
  };
  // Removing a friend hides them from my list only; shared expenses stay, so adding them back restores the balance.
  const [removing, setRemoving] = useState<Person | null>(null);
  const lastRemoving = useRef<Person | null>(null);
  if (removing) lastRemoving.current = removing;
  const removeFriend = (p: Person) => {
    const visible = friendIds ?? people.filter((x) => x.id !== ME).map((x) => x.id);
    setFriendIds(visible.filter((x) => x !== p.id));
    setFriendOrder((o) => o.filter((x) => x !== p.id));
    setRemoving(null);
    notify(`${p.name} — больше не в друзьях`);
    if (auth === "user") apiCall("DELETE", `/api/friends/${p.id}`).then(() => refresh()).catch(() => { notify("Не удалось удалить из друзей"); void refresh(); });
  };

  // Currency of the most recent expense shared with this person.
  const lastCurWith = (id: string): Cur | undefined =>
    expenses.filter((e) => !e.deleted && involves(e, ME) && involves(e, id)).sort((a, b) => b.date.localeCompare(a.date))[0]?.currency;

  // Dictated phrase -> expense. If the phrase has an amount and someone to split with, it is saved at once
  // (with a way to edit it); otherwise the form opens pre-filled with whatever was understood.
  // The server asks Claude Haiku to read the phrase; without a server, a key or a network the rule-based parser does it.
  const recordFromVoice = async (text: string) => {
    const ppl = formPeople();
    let d: Draft = parsePhrase(text, ppl, ME, defaultCur);
    if (authRef.current === "user") {
      try {
        // At most 10 seconds: "processing" must not hang if the server or Claude is slow; the rules take over then.
        const r = await fetch("/api/voice", {
          method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(10_000),
          body: JSON.stringify({ text, me: ME, people: ppl.map((p) => ({ id: p.id, name: p.name })), defaultCur, today: today() }),
        });
        if (r.ok) d = (await r.json()) as Draft;
      } catch {}
    }
    if (d.amount > 0 && d.participantIds.some((id) => id !== d.payerId)) {
      const e: Expense = {
        id: uuid(), title: d.title, amount: d.amount, currency: d.currency, date: d.date ?? today(),
        payers: [{ personId: d.payerId, amount: d.amount }],
        shares: splitEqual(d.amount, d.participantIds, d.payerId),
        createdBy: ME, source: "voice", deleted: false,
        log: [{ who: "Я", when: today(), text: "внёс трату голосом" }],
      };
      saveExpense(e);
      notify(`Записано: ${e.title} · ${fmt(e.amount, e.currency)}`, { label: "Изменить", run: () => { setToast(null); openForm({ editId: e.id, source: "voice" }); } });
    } else {
      openForm({ draft: d, source: "voice" });
    }
  };

  // Changes show at once and are then sent to the server; if sending fails the state is reloaded from the server.
  const saveExpense = (e: Expense) => {
    setExpenses((list) => (list.some((x) => x.id === e.id) ? list.map((x) => (x.id === e.id ? e : x)) : [e, ...list]));
    if (auth !== "user") return;
    apiCall("PUT", `/api/expenses/${e.id}`, {
      title: e.title, amount: e.amount, currency: e.currency, date: e.date, payers: e.payers, shares: e.shares, tag: e.tag ?? null, source: e.source,
    }).then(() => refresh()).catch(() => { notify("Не удалось сохранить трату"); void refresh(); });
  };
  const markDeleted = (e: Expense, deleted: boolean) => {
    const entry = { who: "Я", when: today(), text: deleted ? "удалил трату" : "восстановил трату" };
    setExpenses((list) => list.map((x) => (x.id === e.id ? { ...x, deleted, log: [...x.log, entry] } : x)));
    if (auth !== "user") return;
    apiCall("PATCH", `/api/expenses/${e.id}`, { deleted }).then(() => refresh()).catch(() => { notify("Не удалось сохранить изменение"); void refresh(); });
  };
  // People who can take part in an expense: me and my friends (plus those already in the expense being edited).
  const formPeople = (editing?: Expense) => people.filter((p) =>
    p.id === ME || friendIds === null || friendIds.includes(p.id) || (editing && [...editing.payers, ...editing.shares].some((x) => x.personId === p.id)));

  // A plain back button: Konsta's navbar link wraps it in a glass bubble with shadows, which looked off.
  const backLink = (
    <button type="button" aria-label="Назад" onClick={back}
      className="-ml-1 grid size-10 place-items-center rounded-full text-[#111827] transition active:scale-90 active:bg-black/5">
      {theme === "ios" ? <ChevronLeft className="size-7" strokeWidth={2.25} /> : <ArrowLeft className="size-6" />}
    </button>
  );
  const page = (title: string, body: React.ReactNode, right?: React.ReactNode) => (
    <Page className="pb-40">
      <Navbar title={title} left={backLink} right={right} />
      {body}
    </Page>
  );

  // Bottom glass bar: add friend, new expense, account menu. The voice button floats above it and takes the bar's place while recording.
  const me = people.find((x) => x.id === ME)!;
  const bar = (draft?: Draft) => (
    <>
      <VoiceControl onActive={setRecActive} onMessage={notify}
        onText={recordFromVoice} />
      <div className={`pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center pb-[max(1rem,env(safe-area-inset-bottom))] transition duration-200 ${recActive ? "translate-y-6 opacity-0" : ""}`}>
        <button aria-label="Новая трата" onClick={() => openForm({ source: "manual", draft })}
          className="pointer-events-auto grid size-[4.5rem] place-items-center rounded-full bg-[#a5b4fc] text-[#111827] shadow-[inset_0_1.5px_1px_rgba(255,255,255,0.85),inset_0_-4px_8px_rgba(79,70,229,0.3),0_6px_16px_rgba(99,102,241,0.42)] transition active:scale-95"><Plus className="size-8" /></button>
      </div>
    </>
  );

  const expenseItem = (e: Expense, other?: string) => {
    const v = myNet(e, other);
    return (
      <ListItem
        key={e.id} link chevron={false} onClick={() => go({ s: "expense", id: e.id })}
        title={<span className={e.deleted ? "line-through opacity-55" : ""}>{e.title}</span>}
        subtitle={`${ruDate(e.date)} · ${fmt(e.amount, e.currency)} · платил ${e.payers.map((p) => name(p.personId)).join(", ")}`}
        text={[e.tag && `#${e.tag}`, e.source === "voice" && "голосом"].filter(Boolean).join(" · ") || undefined}
        after={e.deleted ? "удалена" : v !== 0 ? <Money v={v} cur={e.currency} /> : "—"}
      />
    );
  };

  // Draws one screen of the stack. The current page is drawn on its own; while a swipe back is in progress the previous
  // page is drawn too, under it, so it can be seen as the current one slides away.
  const renderScreen = (screen: Screen): React.ReactNode => {
    let content: React.ReactNode;

    if (screen.s === "login") {
      content = (
        <Page className="flex flex-col justify-center text-center">
          <h1 className="flex justify-center"><Logo className="text-5xl" /></h1>
          <p className={`${muted} mt-2`}>Общие траты с друзьями: кто кому сколько должен</p>
          <Block className="min-h-[5.5rem]">
            {auth === "anon" && (
              <>
                {/* Telegram's own built-in browser and a failed login both get a way out: the same link in Safari or
                    Chrome (it keeps the invite code), where the Telegram login is known to work. */}
                {(inTelegram || loginFailed) && (
                  <div className="mb-4 rounded-2xl bg-white p-4 text-left text-[#111827]">
                    <p className="font-medium">{loginFailed ? "Вход не получился" : "Zero открыт внутри Telegram"}</p>
                    <p className={`${muted} mt-1`}>
                      {inTelegram
                        ? "Отсюда вход может сорваться с ошибкой сети. Открой ссылку в браузере: «⋯» вверху → «Открыть в браузере». Или скопируй её и вставь в Safari или Chrome."
                        : "Попробуй ещё раз. Если снова не выйдет, открой эту ссылку в Safari или Chrome."}
                    </p>
                    <button className="mt-3 h-11 w-full rounded-xl bg-black/5 font-medium active:bg-black/10"
                      onClick={() => { navigator.clipboard?.writeText(location.href).then(() => notify("Ссылка скопирована"), () => notify(location.href)); }}>
                      Скопировать ссылку
                    </button>
                  </div>
                )}
                <Button large colors={mainBtn} onClick={() => { const inv = new URLSearchParams(location.search).get("invite"); location.assign(`/api/auth/telegram/login${inv ? `?invite=${encodeURIComponent(inv)}` : ""}`); }}>Войти через Telegram</Button>
                <p className={`${muted} mt-2`}>Откроется Telegram: подтверди вход и вернись в браузер</p>
              </>
            )}
            {auth === "demo" && (
              <>
                <Button large colors={mainBtn} onClick={enterDemo}>Войти в демо</Button>
                <p className={`${muted} mt-2`}>Здесь нет базы данных, поэтому вход через Telegram недоступен</p>
              </>
            )}
          </Block>
        </Page>
      );
    } else if (screen.s === "home") {
      const owed: CurMap = {}, owe: CurMap = {};
      // Only friends on the list count, so the totals match the rows below (a removed friend's balance is hidden).
      for (const id of friendIds ?? Object.keys(balances))
        for (const [c, v] of nonZero(balances[id])) {
          if (v > 0) owed[c] = (owed[c] ?? 0) + v; else owe[c] = (owe[c] ?? 0) - v;
        }
      const totals = (m: CurMap, cls: string) =>
        nonZero(m).length === 0
          ? <div className="text-xl font-semibold opacity-40">0</div>
          : (
            <div className={`grid grid-cols-[auto_1fr] gap-x-2 text-xl font-semibold tabular-nums ${cls}`}>
              {nonZero(m).map(([c, v]) => <Fragment key={c}><span>{SYMBOL[c]}</span><span><AnimatedNum v={v} /></span></Fragment>)}
            </div>
          );
      const friends = friendIds
        ? (friendIds.map((id) => people.find((p) => p.id === id)).filter(Boolean) as Person[])
        : people.filter((p) => p.id !== ME);
      const hasDebt = (p: Person) => nonZero(balances[p.id]).length > 0;
      // Default: friends with a balance first. Once the user has dragged rows, their order wins; new friends go to the end.
      const byDebt = [...friends.filter(hasDebt), ...friends.filter((p) => !hasDebt(p))];
      const sorted = friendOrder.length
        ? [...(friendOrder.map((id) => friends.find((f) => f.id === id)).filter(Boolean) as Person[]), ...byDebt.filter((f) => !friendOrder.includes(f.id))]
        : byDebt;
      content = (
        <Page className="pb-44">
          {/* Built like Konsta's navbar on the other screens (the same top padding and bar height for the look), so the logo
              and the avatar sit on the line of their titles and back buttons, with or without a notch. */}
          <div className={theme === "ios" ? "pt-[max(16px,var(--k-safe-area-top))]" : "pt-safe"}>
            <div className={`relative flex items-center justify-center px-4 ${theme === "ios" ? "h-11" : "h-16"}`}>
              <Logo className="text-2xl" />
              <button aria-label="Аккаунт" className="absolute right-3 grid size-11 place-items-center rounded-full active:bg-black/5" onClick={() => go({ s: "settings" })}><Face person={me} className="size-9" /></button>
            </div>
          </div>
          {/* Two separate cards, each with its title above it rather than inside. */}
          <div className="mt-2 grid grid-cols-2 gap-3 px-4">
            <div className="flex flex-col">
              <div className="mb-1.5 px-1 text-sm opacity-55">Мне должны</div>
              <div className="min-h-[4.5rem] flex-1 rounded-2xl bg-white p-4">{totals(owed, pos)}</div>
            </div>
            <div className="flex flex-col">
              <div className="mb-1.5 px-1 text-sm opacity-55">Я должен</div>
              <div className="min-h-[4.5rem] flex-1 rounded-2xl bg-white p-4">{totals(owe, neg)}</div>
            </div>
          </div>
          <div className="mx-4 mb-1.5 mt-6 flex items-center justify-between px-1">
            <span className="text-sm opacity-55">Друзья</span>
            <button aria-label="Добавить друга" className="grid size-8 place-items-center rounded-full bg-black/5 active:bg-black/10" onClick={() => { setAddCb(null); setAddOpen(true); }}><UserPlus className="size-4" /></button>
          </div>
          {friends.length === 0 ? (
            <div className="mx-4 rounded-2xl bg-white p-5 text-center">
              <p className="text-base font-medium">Пока никого нет</p>
              <p className={`${muted} mt-1`}>Добавь человека, с которым делишь траты. Можно даже без аккаунта, например «Саша».</p>
              <button className="mt-4 h-11 rounded-full bg-[#111827] px-5 font-medium text-white active:opacity-80" onClick={() => { setAddCb(null); setAddOpen(true); }}>Добавить человека</button>
            </div>
          ) : (
          <FriendList friends={sorted} balances={balances} changes={changes}
              onTap={(p) => go({ s: "friend", id: p.id })}
              onAdd={(p) => openForm({ source: "manual", draft: { title: "", amount: 0, currency: lastCurWith(p.id) ?? defaultCur, payerId: ME, participantIds: [p.id] } })}
              onReorder={reorderFriends} onDelete={setRemoving} />
          )}
          {bar()}
        </Page>
      );
    } else if (screen.s === "friend") {
      const p = people.find((x) => x.id === screen.id)!;
      const list = expenses.filter((e) => involves(e, ME) && involves(e, p.id));
      content = page(p.name, <>
        <Block strong inset>
          <div className="relative text-left text-2xl font-semibold [&>div]:text-left"><BalanceLines m={balances[p.id]} ch={changes[p.id]} /></div>
          <button className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[#111827] font-medium text-white active:opacity-80"
            onClick={() => { setSettleWith(p); setSettleOpen(true); }}>
            <HandCoins className="size-5" />Вернуть долг
          </button>
          {nonZero(balances[p.id]).length > 1 && <Button tonal colors={tonalBtn} large className="mt-3" onClick={() => go({ s: "net", id: p.id })}>Свести в одну валюту</Button>}
        </Block>
        {!p.hasAccount && (
          <Block strong inset>
            {p.name} пока без аккаунта. Отправь ему эту ссылку: когда он войдёт через Telegram, все траты с ним перейдут на его аккаунт, а вы станете друзьями. Ссылка одноразовая.
            <CopyLink label="Скопировать ссылку для него" getUrl={() => getInviteUrl(p.id)} />
          </Block>
        )}
        <BlockTitle>Общие траты</BlockTitle>
        <List strong inset dividers>
          {list.length === 0 && <ListItem title="Пока ничего" />}
          {list.map((e) => expenseItem(e, p.id))}
        </List>
        {bar({ title: "", amount: 0, currency: lastCurWith(p.id) ?? defaultCur, payerId: ME, participantIds: [p.id] })}
      </>);
    } else if (screen.s === "expense") {
      const e = expenses.find((x) => x.id === screen.id)!;
      const toggleDeleted = () => markDeleted(e, !e.deleted);
      const parts = (list: Expense["payers"]) => (
        <List strong inset dividers>{list.map((p) => <ListItem key={p.personId} title={name(p.personId)} after={fmt(p.amount, e.currency)} />)}</List>
      );
      content = page(e.title, <>
        <Block strong inset>
          <div className={`text-3xl font-semibold ${e.deleted ? "line-through opacity-55" : ""}`}>{fmt(e.amount, e.currency)}</div>
          <div className={muted}>{ruDate(e.date)}{e.tag ? ` · #${e.tag}` : ""}{e.source === "voice" ? " · внесено голосом" : ""}</div>
        </Block>
        <BlockTitle>Кто платил</BlockTitle>{parts(e.payers)}
        <BlockTitle>Доли</BlockTitle>{parts(e.shares)}
        <BlockTitle>История</BlockTitle>
        <List strong inset dividers>{e.log.map((l, i) => <ListItem key={i} title={`${l.who} ${l.text}`} after={ruDate(l.when)} />)}</List>
        <Block className="space-y-2">
          {!e.deleted && <Button tonal colors={tonalBtn} large onClick={() => openForm({ editId: e.id, source: e.source })}>Изменить</Button>}
          <Button clear large colors={clearBtn} className={e.deleted ? "" : "!text-[#E0245E]"} onClick={toggleDeleted}>{e.deleted ? "Восстановить" : "Удалить"}</Button>
        </Block>
      </>);
    } else if (screen.s === "net") {
      content = page(`Взаимозачёт: ${name(screen.id)}`,
        <NetForm ratesDay={ratesDay} bal={balances[screen.id] ?? {}} onApply={(items) => {
          const made = items.map(({ sign, ...it }) => ({
            id: uuid(), date: today(), ...it,
            debtor: sign > 0 ? screen.id : ME, creditor: sign > 0 ? ME : screen.id,
          }));
          setNettings((ns) => [...ns, ...made]);
          if (auth === "user") {
            Promise.all(made.map((n) => apiCall("POST", "/api/nettings", n))).then(() => refresh()).catch(() => { notify("Не удалось сохранить взаимозачёт"); void refresh(); });
          }
          back();
        }} />);
    } else if (screen.s === "history") {
      content = page("История", <HistoryList expenses={expenses} nettings={nettings} tags={tags} name={name} net={(e) => myNet(e)} open={(id) => go({ s: "expense", id })} />);
    } else {
      const meP = people.find((x) => x.id === ME)!;
      const card = "rounded-2xl bg-white p-4";
      content = page("Настройки", (
        <div className="space-y-3 px-4 pt-2 text-[#111827]">
          <div className={`${card} flex flex-col items-center pt-6 pb-5`}>
            <button className="relative" aria-label="Выбрать аватарку" onClick={openAvatarPicker}>
              <Face person={meP} className="size-24" />
            </button>
            <input aria-label="Имя" value={profileName} onChange={(e) => rename(e.target.value)} maxLength={24} placeholder="Твоё имя"
              className="mt-4 w-full bg-transparent text-center text-2xl font-semibold outline-none placeholder:opacity-35" />
            <div className="mt-1 flex items-center gap-1.5 text-sm opacity-55"><Send className="size-3.5" />Вход через Telegram</div>
          </div>

          {/* A bot may only write to someone who started it once, so notifications begin with this tap. */}
          {bot && (
            <a className={`${card} flex w-full items-center gap-3 text-left active:bg-black/5`} href={`https://t.me/${bot}?start=notify`} target="_blank" rel="noreferrer">
              <Send className="size-5 shrink-0 opacity-70" />
              <div className="min-w-0 flex-1">
                <div className="font-medium">Уведомления в Telegram</div>
                <div className="mt-0.5 text-sm opacity-55">Открой бота и нажми «Запустить»: он напишет, когда друг запишет трату с тобой</div>
              </div>
              <ChevronRight className="size-5 shrink-0 opacity-40" />
            </a>
          )}

          {/* Temporary home for the history until the owner decides where it belongs. */}
          <button className={`${card} flex w-full items-center justify-between text-left font-medium active:bg-black/5`} onClick={() => go({ s: "history" })}>
            История<ChevronRight className="size-5 opacity-40" />
          </button>

          <button className={`${card} flex w-full items-center gap-3 text-left active:bg-black/5`} onClick={() => { setCurQ(""); setCurOpen(true); }}>
            <div className="min-w-0 flex-1">
              <div className="text-sm opacity-55">Валюта по умолчанию</div>
              <div className="mt-0.5 truncate font-medium">{SYMBOL[defaultCur]} {defaultCur} · {CUR_INFO[defaultCur].name}</div>
            </div>
            <ChevronRight className="size-5 shrink-0 opacity-40" />
          </button>

          <button className="h-12 w-full rounded-2xl bg-white font-medium text-[#E0245E] active:bg-black/5" onClick={() => void logout()}>Выйти</button>
        </div>
      ));
    }

    if (screen.s === "form") {
      const f = screen;
      const editingExp = f.editId ? expenses.find((x) => x.id === f.editId) : undefined;
      content = (
        // Slides in from the right like a pushed page; the form fills the height so its parts never move.
        <Page key={f.key} className="slide-in flex flex-col">
          <Navbar title={editingExp ? "Изменить трату" : "Новая трата"} left={backLink} />
          <ExpenseForm
            people={formPeople(editingExp)} tags={tags} editing={editingExp} lastCurWith={lastCurWith} draft={f.draft} defaultCur={defaultCur}
            requestAddPerson={(cb) => { setAddCb(() => cb); setAddOpen(true); }}
            onSave={(data) => {
              if (editingExp) {
                const changes: string[] = [];
                if (editingExp.amount !== data.amount || editingExp.currency !== data.currency) changes.push(`сумма ${fmt(editingExp.amount, editingExp.currency)} → ${fmt(data.amount, data.currency)}`);
                if (editingExp.title !== data.title) changes.push(`название «${editingExp.title}» → «${data.title}»`);
                if (JSON.stringify([editingExp.payers, editingExp.shares]) !== JSON.stringify([data.payers, data.shares])) changes.push("плательщик или доли");
                if (editingExp.date !== data.date) changes.push("дата");
                if ((editingExp.tag ?? "") !== (data.tag ?? "")) changes.push("тег");
                saveExpense({ ...editingExp, ...data, log: [...editingExp.log, { who: "Я", when: today(), text: `изменил: ${changes.join(", ") || "без изменений"}` }] });
              } else {
                saveExpense({ ...data, id: uuid(), createdBy: ME, source: f.source, deleted: false, log: [{ who: "Я", when: today(), text: f.source === "voice" ? "внёс трату голосом" : "внёс трату" }] });
              }
              back();
            }}
          />
        </Page>
      );
    }
    return content;
  };

  // While a swipe back is under way the previous page is mounted under the current one.
  const showUnder = peek && stack.length > 1;
  const layers = showUnder ? [stack.length - 2, stack.length - 1] : [stack.length - 1];

  return (
    <App theme={theme} safeAreas>
      {layers.map((idx) => {
        const isTop = idx === stack.length - 1;
        return (
          <div key={idx} ref={(el) => { layerEls.current[idx] = el; }}
            className={`absolute inset-0 overflow-hidden ${isTop ? "z-10" : "z-0"}`}
            style={isTop ? undefined : { transform: "translate3d(-25%, 0, 0)" }}>
            {renderScreen(stack[idx])}
            {!isTop && <div data-dim className="pointer-events-none absolute inset-0 z-[60] bg-black" style={{ opacity: 0.12 }} />}
          </div>
        );
      })}
      {toast && (
        <div className="rise pointer-events-none fixed inset-x-4 bottom-[calc(7rem+env(safe-area-inset-bottom))] z-[70] flex justify-center">
          <div className="pointer-events-auto flex max-w-sm items-center gap-3 rounded-2xl bg-[#111827]/92 px-4 py-3 text-sm text-white shadow-lg backdrop-blur">
            <span className="text-center">{toast.text}</span>
            {toast.action && <button className="shrink-0 rounded-full bg-white/15 px-3 py-1 font-medium active:bg-white/25" onClick={toast.action.run}>{toast.action.label}</button>}
          </div>
        </div>
      )}
      <BottomSheet open={!!removing} onClose={() => setRemoving(null)} title="Удалить из друзей?">
        {lastRemoving.current && (() => {
          // Kept while the sheet slides away, so it does not go blank.
          const p = lastRemoving.current;
          const items = nonZero(balances[p.id]);
          const list = (sign: number) => items.filter(([, v]) => v * sign > 0).map(([c, v]) => fmt(Math.abs(v), c)).join(", ");
          const debt = [list(1) && `мне должны ${list(1)}`, list(-1) && `я должен ${list(-1)}`].filter(Boolean).join("; ");
          return (
            <div className="space-y-3 px-4 pt-2 pb-4 text-[#111827]">
              <p>{p.name} пропадёт из списка друзей. Общие траты останутся в истории. Если снова добавишь в друзья, вернётся и баланс.</p>
              {debt && <div className="rounded-2xl bg-[#E0245E]/10 p-3 text-[#E0245E]">Между вами не закрыт долг: {debt}</div>}
              <button className="h-12 w-full rounded-2xl bg-[#E0245E] font-medium text-white active:opacity-80" onClick={() => removing && removeFriend(removing)}>Удалить</button>
              <button className="h-12 w-full rounded-2xl bg-white font-medium active:bg-black/5" onClick={() => setRemoving(null)}>Отмена</button>
            </div>
          );
        })()}
      </BottomSheet>
      <BottomSheet open={curOpen} onClose={() => setCurOpen(false)} title="Валюта по умолчанию">
        <div className="px-4 pt-2 pb-4">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 opacity-50" />
            <input className="h-11 w-full rounded-2xl bg-black/5 pr-3 pl-10 text-base outline-none placeholder:opacity-40" placeholder="Поиск валюты" aria-label="Поиск валюты"
              value={curQ} onChange={(e) => setCurQ(e.target.value)} />
          </div>
          <div className="mt-2 max-h-[50vh] overflow-y-auto overscroll-contain">
            {(() => {
              const q = curQ.trim().toLowerCase().replace(/ё/g, "е");
              const list = CURS.filter((c) => !q || `${c} ${CUR_INFO[c].name} ${CUR_INFO[c].symbol}`.toLowerCase().replace(/ё/g, "е").includes(q));
              if (list.length === 0) return <div className="px-2 py-6 text-center text-sm opacity-55">Ничего не нашлось</div>;
              return list.map((c) => (
                <button key={c} className={`flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left ${defaultCur === c ? "bg-[#a5b4fc]/25" : "active:bg-black/5"}`}
                  onClick={() => { chooseDefaultCur(c); setCurOpen(false); }}>
                  <span className="w-8 shrink-0 text-center text-lg opacity-70">{CUR_INFO[c].symbol}</span>
                  <span className="font-medium">{c}</span>
                  <span className="min-w-0 flex-1 truncate text-sm opacity-55">{CUR_INFO[c].name}</span>
                  {defaultCur === c && <Check className="size-5 shrink-0 opacity-70" />}
                </button>
              ));
            })()}
          </div>
        </div>
      </BottomSheet>
      <BottomSheet open={avatarOpen} onClose={() => setAvatarOpen(false)} title="Аватарка">
        <div className="px-4 pt-2 pb-4">
          <div className="grid grid-cols-4 gap-3">
            {avatarSeeds.map((seed) => {
              const on = seed === (people.find((x) => x.id === ME)?.avatarSeed ?? ME);
              return (
                <button key={seed} aria-label="Выбрать аватарку" aria-pressed={on} onClick={() => pickAvatar(seed)} className="relative aspect-square">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={avatarUri(seed)} alt="" draggable={false} className={`size-full rounded-full bg-black/5 object-cover transition ${on ? "ring-2 ring-[#111827] ring-offset-2 ring-offset-[#f6f6f8]" : "active:scale-95"}`} />
                  {on && <Check className="absolute -right-0.5 -bottom-0.5 size-5 rounded-full bg-[#111827] p-0.5 text-white" />}
                </button>
              );
            })}
          </div>
          <label className="mt-4 flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[#111827] font-medium text-white active:opacity-80">
            <Camera className="size-5" />Загрузить своё фото
            <input type="file" accept="image/*" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void uploadPhoto(f); }} />
          </label>
          <button className="mt-2 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-white font-medium active:bg-black/5"
            onClick={() => setAvatarSeeds(freshSeeds(people.find((x) => x.id === ME)?.avatarSeed ?? ME))}>
            <Shuffle className="size-5" />Показать другие
          </button>
        </div>
      </BottomSheet>
      <SettleSheet open={settleOpen} onClose={() => setSettleOpen(false)} friend={settleWith} balance={settleWith ? balances[settleWith.id] : undefined}
        defaultCur={defaultCur} ratesDay={ratesDay}
        onSave={(giver, receiver, amount, currency, paidIn) => {
          // Paid in another currency: the debt is closed in its own currency, and the title keeps what was actually handed over.
          saveExpense({
            id: uuid(), title: paidIn ? `Возврат долга · ${fmt(paidIn.amount, paidIn.cur)}` : "Возврат долга", amount, currency, date: today(),
            payers: [{ personId: giver, amount }], shares: [{ personId: receiver, amount }],
            createdBy: ME, source: "manual", deleted: false,
            log: [{ who: "Я", when: today(), text: paidIn ? `записал возврат долга: ${fmt(paidIn.amount, paidIn.cur)} в счёт ${fmt(amount, currency)}` : "записал возврат долга" }],
          });
          setSettleOpen(false);
        }} />
      <AddPersonSheet open={addOpen} onClose={() => setAddOpen(false)} getInviteUrl={() => getInviteUrl()} onAdd={(n) => { void addPerson(n).then((id) => addCb?.(id)).catch(() => notify("Не удалось добавить человека")); }} />
    </App>
  );
}

// Friends list. A quick tap opens a new expense; press and hold a row, then drag it up or down to change the order.
// No handles or icons: the row lifts, the others slide out of the way, and on release it settles into the new place.
// Tapping a row opens the friend's page; the small + on the right starts a new expense with them.
// Swipe a row to the left to reveal a red delete sector with a bin (iOS style); tapping anywhere else closes it again.
const DEL_W = 88;

function FriendList({ friends, balances, changes, onTap, onAdd, onReorder, onDelete }: {
  friends: Person[]; balances: Record<string, CurMap>; changes: Record<string, CurMap>;
  onTap: (p: Person) => void; onAdd: (p: Person) => void; onReorder: (ids: string[]) => void; onDelete: (p: Person) => void;
}) {
  // The row being swiped (x follows the finger) and the row left open with its delete button showing.
  const [swipe, setSwipe] = useState<{ i: number; base: number; x: number } | null>(null);
  const swipeRef = useRef(swipe); swipeRef.current = swipe;
  const [openId, setOpenId] = useState<string | null>(null);
  const openRef = useRef(openId); openRef.current = openId;
  // A tap outside the open row closes it, and that tap must not also open a friend or a new expense.
  useEffect(() => {
    if (!openId) return;
    const close = (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest("[data-del]")) return;
      setOpenId(null);
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 400);
    };
    window.addEventListener("pointerdown", close, true);
    return () => window.removeEventListener("pointerdown", close, true);
  }, [openId]);
  type Drag = { i: number; dy: number; target: number; settling: boolean };
  const listRef = useRef<HTMLDivElement>(null);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const geo = useRef<{ tops: number[]; heights: number[] }>({ tops: [], heights: [] });
  const press = useRef<{ x: number; y: number; i: number; id: number; timer: ReturnType<typeof setTimeout> | null } | null>(null);
  const suppressClick = useRef(false);
  const friendsRef = useRef(friends); friendsRef.current = friends;
  const onReorderRef = useRef(onReorder); onReorderRef.current = onReorder;
  const buzz = (ms: number) => { try { navigator.vibrate?.(ms); } catch {} };
  const update = (d: Drag | null) => { dragRef.current = d; setDrag(d); };

  // While a row is being dragged the page must not scroll. That needs a non-passive native listener registered up front.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const stop = (e: TouchEvent) => { if (dragRef.current) e.preventDefault(); };
    el.addEventListener("touchmove", stop, { passive: false });
    return () => el.removeEventListener("touchmove", stop);
  }, []);

  const handlers = useRef<{ move: (e: PointerEvent) => void; up: (e: PointerEvent) => void } | null>(null);
  if (!handlers.current) {
    const detach = () => {
      window.removeEventListener("pointermove", handlers.current!.move);
      window.removeEventListener("pointerup", handlers.current!.up);
      window.removeEventListener("pointercancel", handlers.current!.up);
    };
    const move = (e: PointerEvent) => {
      const st = press.current;
      if (!st || e.pointerId !== st.id) return;
      const d = dragRef.current;
      if (!d) {
        const dx = e.clientX - st.x, dy = e.clientY - st.y;
        const sw = swipeRef.current;
        if (sw && sw.i === st.i) {
          // Sideways drag in progress: follow the finger, with some resistance past the button's width.
          let x = Math.min(0, sw.base + dx);
          if (x < -DEL_W) x = -DEL_W + (x + DEL_W) * 0.3;
          setSwipe({ ...sw, x });
          return;
        }
        if (Math.hypot(dx, dy) > 10) {
          if (st.timer) clearTimeout(st.timer);
          const isOpen = openRef.current === friendsRef.current[st.i]?.id;
          // Mostly sideways (to the left, or back to the right on an open row): a swipe, not scrolling or reordering.
          if (Math.abs(dx) > Math.abs(dy) * 1.2 && (dx < 0 || isOpen)) {
            suppressClick.current = true;
            const base = isOpen ? -DEL_W : 0;
            setSwipe({ i: st.i, base, x: Math.min(0, base + dx) });
            return;
          }
          // Moved before the hold finished: the user is scrolling, not reordering.
          press.current = null; detach();
        }
        return;
      }
      const { tops, heights } = geo.current, n = tops.length, i = d.i;
      const dy = Math.max(tops[0] - tops[i], Math.min(tops[n - 1] + heights[n - 1] - (tops[i] + heights[i]), e.clientY - st.y));
      const center = tops[i] + heights[i] / 2 + dy;
      let target = 0;
      for (let j = 0; j < n; j++) if (j !== i && tops[j] + heights[j] / 2 < center) target++;
      if (target !== d.target) buzz(6);
      update({ ...d, dy, target });
    };
    const up = (e: PointerEvent) => {
      const st = press.current;
      if (!st || e.pointerId !== st.id) return;
      if (st.timer) clearTimeout(st.timer);
      press.current = null; detach();
      const sw = swipeRef.current;
      if (sw && sw.i === st.i) {
        // Past half the button's width it stays open; otherwise it slides back.
        const id = friendsRef.current[sw.i]?.id ?? null;
        setOpenId(sw.x < -DEL_W / 2 ? id : null);
        setSwipe(null);
        setTimeout(() => { suppressClick.current = false; }, 60);
        return;
      }
      const d = dragRef.current;
      if (!d) return; // a plain tap: the click handler takes over
      const { heights } = geo.current, i = d.i, t = d.target;
      let finalDy = 0;
      if (t > i) for (let j = i + 1; j <= t; j++) finalDy += heights[j];
      else if (t < i) for (let j = t; j < i; j++) finalDy -= heights[j];
      update({ ...d, dy: finalDy, settling: true });
      setTimeout(() => {
        if (t !== i) {
          const ids = friendsRef.current.map((f) => f.id);
          const [moved] = ids.splice(i, 1);
          ids.splice(t, 0, moved);
          onReorderRef.current(ids);
        }
        update(null);
        setTimeout(() => { suppressClick.current = false; }, 60);
      }, 210);
    };
    handlers.current = { move, up };
  }

  const begin = (e: React.PointerEvent, i: number) => {
    if (dragRef.current || (e.pointerType === "mouse" && e.button !== 0)) return;
    const st = { x: e.clientX, y: e.clientY, i, id: e.pointerId, timer: null as ReturnType<typeof setTimeout> | null };
    st.timer = setTimeout(() => {
      if (press.current !== st) return;
      const rects = rows.current.map((el) => el!.getBoundingClientRect());
      geo.current = { tops: rects.map((r) => r.top), heights: rects.map((r) => r.height) };
      suppressClick.current = true;
      buzz(15);
      update({ i, dy: 0, target: i, settling: false });
    }, 380);
    press.current = st;
    window.addEventListener("pointermove", handlers.current!.move);
    window.addEventListener("pointerup", handlers.current!.up);
    window.addEventListener("pointercancel", handlers.current!.up);
  };

  return (
    <div ref={listRef} className="mx-4 rounded-2xl bg-white">
      {friends.map((p, j) => {
        const lifted = drag?.i === j;
        const x = swipe?.i === j ? swipe.x : openId === p.id ? -DEL_W : 0;
        let ty = 0;
        if (drag) {
          if (lifted) ty = drag.dy;
          else if (j > drag.i && j <= drag.target) ty = -geo.current.heights[drag.i];
          else if (j < drag.i && j >= drag.target) ty = geo.current.heights[drag.i];
        }
        return (
          <div key={p.id} ref={(el) => { rows.current[j] = el; }} role="button" tabIndex={0}
            onPointerDown={(e) => begin(e, j)} onContextMenu={(e) => e.preventDefault()}
            onClick={() => { if (!suppressClick.current) onTap(p); }}
            onKeyDown={(e) => { if (e.key === "Enter") onTap(p); }}
            style={{
              touchAction: "pan-y", WebkitTouchCallout: "none", WebkitUserSelect: "none", userSelect: "none",
              transform: drag ? `translate3d(0, ${ty}px, 0)${lifted && !drag.settling ? " scale(1.025)" : ""}` : undefined,
              transition: drag && !(lifted && !drag.settling) ? "transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)" : undefined,
              zIndex: lifted ? 20 : undefined, position: "relative",
            }}
            className={`border-b border-black/10 first:rounded-t-2xl last:rounded-b-2xl last:border-b-0 ${x < 0 ? "overflow-hidden" : ""} ${lifted ? "rounded-2xl bg-[#f3f4ff] shadow-[0_14px_32px_rgba(17,24,39,0.24)] ring-1 ring-[#a5b4fc]/70" : "active:bg-black/5"} ${changes[p.id] ? "flash-row" : ""}`}>
            {/* The red button fills exactly the space the row has slid away from. */}
            {x < 0 && (
              <button data-del aria-label={`Удалить: ${p.name}`} style={{ width: -x }}
                className="absolute inset-y-0 right-0 grid place-items-center overflow-hidden bg-[#E0245E] text-white"
                onPointerDown={(ev) => ev.stopPropagation()} onClick={(ev) => { ev.stopPropagation(); setOpenId(null); onDelete(p); }}>
                <Trash2 className="size-6 shrink-0" />
              </button>
            )}
            <div className="flex items-center gap-3 px-4 py-3"
              style={{ transform: x ? `translate3d(${x}px, 0, 0)` : undefined, transition: swipe?.i === j ? "none" : "transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)" }}>
            <Face person={p} className="size-11" />
            <div className="min-w-0 flex-1">
              <div>{p.name}{!p.hasAccount && <span className="ml-2 text-xs opacity-55">без аккаунта</span>}</div>
              <div className="text-sm"><BalanceInline m={balances[p.id]} ch={changes[p.id]} /></div>
            </div>
            <span className="relative flex items-center">
              <DeltaBadge ch={changes[p.id]} />
              {/* The padding widens the tap target around the small circle. */}
              <button className="group -m-2 grid place-items-center p-2" aria-label={`Новая трата: ${p.name}`}
                onPointerDown={(ev) => ev.stopPropagation()} onClick={(ev) => { ev.stopPropagation(); if (!suppressClick.current) onAdd(p); }}>
                <span className="grid size-8 place-items-center rounded-full bg-black/[0.06] transition group-active:scale-90 group-active:bg-black/15"><Plus className="size-4" strokeWidth={2.5} /></span>
              </button>
            </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Wordmark "Zero" where the letter O is the two-halves ring.
function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-baseline font-bold tracking-tight text-[#111827] ${className}`} role="img" aria-label="Zero">
      <span aria-hidden>Zer</span>
      <svg viewBox="0 0 56 56" className="ml-[0.03em] size-[0.66em] translate-y-[0.03em]" aria-hidden>
        <path d="M24.2 6.3A22 22 0 0 0 24.2 49.7" fill="none" stroke="#a5b4fc" strokeWidth="11" strokeLinecap="round" />
        <path d="M31.8 6.3A22 22 0 0 1 31.8 49.7" fill="none" stroke="#111827" strokeWidth="11" strokeLinecap="round" />
      </svg>
    </span>
  );
}

// Copies a ready invite message for a placeholder person. The one-time link is created on the server when the button is pressed.
function CopyLink({ label, getUrl }: { label: string; getUrl: () => Promise<string> }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  return (
    <Button tonal colors={tonalBtn} large className="mt-3" disabled={state === "busy"} onClick={async () => {
      setState("busy");
      try {
        const url = await getUrl();
        await navigator.clipboard.writeText(`Давай делить траты в Zero: ${url}`);
        setState("done");
        setTimeout(() => setState("idle"), 2500);
      } catch { setState("error"); }
    }}>
      <span className="flex items-center gap-2">
        {state === "done" ? <Check className="size-4" /> : <Copy className="size-4" />}
        {state === "done" ? "Скопировано" : state === "error" ? "Не получилось, ещё раз" : label}
      </span>
    </Button>
  );
}

function AddPersonSheet({ open, onClose, onAdd, getInviteUrl }: {
  open: boolean; onClose: () => void; onAdd: (name: string) => unknown; getInviteUrl: () => Promise<string>;
}) {
  const [nm, setNm] = useState("");
  const [url, setUrl] = useState<string | null>(null);
  const [qr, setQr] = useState("");
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const getRef = useRef(getInviteUrl); getRef.current = getInviteUrl;

  // The link is created on the server the first time the sheet opens; the QR is drawn right here from it.
  useEffect(() => {
    if (!open || url) return;
    let off = false;
    setFailed(false);
    getRef.current()
      .then(async (u) => {
        const QR = await import("qrcode");
        const svg = await QR.toString(u, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#111827", light: "#ffffff" } });
        if (!off) { setUrl(u); setQr(svg); }
      })
      .catch(() => { if (!off) setFailed(true); });
    return () => { off = true; };
  }, [open, url]);

  const message = url ? `Давай делить траты в Zero: ${url}` : "";
  const copy = async () => {
    if (!message) return;
    try { await navigator.clipboard.writeText(message); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch {}
  };
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  return (
    <BottomSheet open={open} onClose={onClose} title="Добавить человека" z={60}>
      <div className="mx-4 mt-3 rounded-2xl bg-white p-5">
        <div className="text-base font-medium">Пригласить по ссылке</div>
        <p className={`${muted} mt-1`}>Покажи QR или отправь ссылку. Друг войдёт через Telegram и сразу появится у тебя в списке.</p>
        <div className="mx-auto mt-4 grid size-44 place-items-center rounded-2xl border border-black/10 p-3">
          {qr ? <div className="size-full [&>svg]:size-full" role="img" aria-label="QR-код приглашения" dangerouslySetInnerHTML={{ __html: qr }} />
            : <span className={muted}>{failed ? "Не удалось создать ссылку" : "Готовлю ссылку…"}</span>}
        </div>
        <div className="mt-4 flex gap-2">
          <button disabled={!url} onClick={() => void copy()}
            className="flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-[#111827] font-medium text-white active:opacity-80 disabled:opacity-40">
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />}{copied ? "Скопировано" : "Скопировать приглашение"}
          </button>
          {canShare && (
            <button disabled={!url} aria-label="Поделиться" onClick={() => void navigator.share({ text: message }).catch(() => {})}
              className="grid size-12 place-items-center rounded-2xl bg-black/5 active:bg-black/10 disabled:opacity-40"><Send className="size-4" /></button>
          )}
        </div>
        {failed && <button className="mt-3 w-full text-center text-sm underline opacity-70" onClick={() => setFailed(false)}>Попробовать ещё раз</button>}
      </div>

      <div className="mx-4 mt-3 rounded-2xl bg-white p-5">
        <div className="text-base font-medium">Добавить без аккаунта</div>
        <p className={`${muted} mt-1`}>Например, «Саша». Траты запишутся на имя, а потом привяжутся к человеку.</p>
        <input value={nm} onChange={(e) => setNm(e.target.value)} placeholder="Имя" maxLength={60}
          className="mt-3 h-12 w-full rounded-2xl bg-black/5 px-4 text-base outline-none" />
        <button disabled={!nm.trim()} onClick={() => { onAdd(nm.trim()); setNm(""); onClose(); }}
          className="mt-3 h-12 w-full rounded-2xl bg-[#111827] font-medium text-white active:opacity-80 disabled:opacity-40">Добавить</button>
      </div>

      <p className={`${muted} mx-4 mb-4 mt-3 px-1`}>Поиск по нику в Telegram появится позже.</p>
    </BottomSheet>
  );
}

// A repayment is its own flow: one person hands money to the other. It is stored as an expense where the giver
// paid and the receiver carries the whole share, so balances and history work without special cases.
function SettleSheet({ open, onClose, friend, balance, defaultCur, ratesDay, onSave }: {
  open: boolean; onClose: () => void; friend: Person | null; balance: CurMap | undefined; defaultCur: Cur; ratesDay: string | null;
  onSave: (giver: string, receiver: string, amount: number, currency: Cur, paidIn?: { amount: number; cur: Cur }) => void;
}) {
  const [cur, setCur] = useState<Cur>(defaultCur);
  const [give, setGive] = useState(true); // true: I give the money back, false: the friend gives it to me
  const [amountStr, setAmountStr] = useState("");
  // The money may be handed over in another currency: a debt in baht paid in lari at today's rate.
  const [payCur, setPayCur] = useState<Cur>(defaultCur);
  const [paidStr, setPaidStr] = useState("");

  // Start from the biggest open debt with this friend; with none, from the default currency.
  useEffect(() => {
    if (!open || !friend) return;
    const debts = nonZero(balance);
    if (debts.length === 0) { setCur(defaultCur); setPayCur(defaultCur); setGive(true); setAmountStr(""); return; }
    const [c, v] = [...debts].sort((a, b) => Math.abs(b[1]) / CUR_INFO[b[0]].rate - Math.abs(a[1]) / CUR_INFO[a[0]].rate)[0];
    setCur(c); setPayCur(c); setGive(v < 0); setAmountStr(String(Math.abs(v) / 100));
  }, [open, friend?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!friend) return null;
  const debt = balance?.[cur] ?? 0; // > 0: the friend owes me
  const toMinor = (x: string) => Math.round(parseFloat((x || "0").replace(",", ".")) * 100) || 0;
  const amount = toMinor(amountStr);
  const converted = payCur !== cur;
  const r = rate(cur, payCur); // one unit of the debt currency in the payment currency
  const show = (minor: number) => (minor ? String(minor / 100) : "");
  const paid = converted ? toMinor(paidStr) : amount;
  const pickCur = (c: Cur) => {
    setCur(c); setPayCur(c);
    const v = balance?.[c] ?? 0;
    if (v !== 0) { setGive(v < 0); setAmountStr(String(Math.abs(v) / 100)); }
  };
  // The two amounts follow each other: type the debt and see what to hand over, or type what was handed over.
  const editDebt = (x: string) => { setAmountStr(x); setPaidStr(show(Math.round(toMinor(x) * rate(cur, payCur)))); };
  const editPaid = (x: string) => { setPaidStr(x); setAmountStr(show(Math.round(toMinor(x) / r))); };
  const pickPayCur = (c: Cur) => { setPayCur(c); setPaidStr(show(Math.round(amount * rate(cur, c)))); };
  // Read the rate the way people say it: "1 ₾ = 12,5 ฿" rather than "1 ฿ = 0,08 ₾".
  const rateLine = r >= 1 ? `1 ${SYMBOL[cur]} = ${num(Math.round(r * 10000) / 100)} ${SYMBOL[payCur]}` : `1 ${SYMBOL[payCur]} = ${num(Math.round(10000 / r) / 100)} ${SYMBOL[cur]}`;
  const hint = debt > 0 ? `${friend.name} должен тебе ${fmt(debt, cur)}` : debt < 0 ? `Твой долг: ${fmt(-debt, cur)}` : "В этой валюте долга нет";
  const debtCurs = nonZero(balance).map(([c]) => c);
  const curList = [...debtCurs, ...CURS.filter((c) => !debtCurs.includes(c))];

  return (
    <BottomSheet open={open} onClose={onClose} title="Вернуть долг" z={60}>
      <div className="mx-4 mt-3 space-y-3 text-[#111827]">
        <div className="flex items-center gap-3 rounded-2xl bg-white p-4">
          <Face person={friend} className="size-12" />
          <div className="min-w-0">
            <div className="truncate text-lg font-medium">{friend.name}</div>
            <div className={muted}>{hint}</div>
          </div>
        </div>

        <PillSegmented value={give ? "give" : "take"} onChange={(v) => setGive(v === "give")}
          options={[{ value: "give", label: "Я отдаю" }, { value: "take", label: "Мне отдают" }]} />

        <div className="rounded-2xl bg-white p-4">
          <div className="mb-2 text-sm opacity-55">{converted ? "Сколько долга закрывается" : give ? "Сумма, которую ты отдаёшь" : `Сумма, которую отдаёт ${friend.name}`}</div>
          <div className="flex gap-2">
            <input inputMode="decimal" value={amountStr} onChange={(e) => editDebt(e.target.value.replace(/[^\d.,]/g, ""))} placeholder="0"
              className="h-14 min-w-0 flex-1 rounded-2xl bg-black/5 px-4 text-2xl font-semibold tabular-nums outline-none" />
            <select aria-label="Валюта" value={cur} onChange={(e) => pickCur(e.target.value as Cur)}
              className="h-14 w-28 rounded-2xl bg-black/5 px-3 text-base outline-none">
              {curList.map((c) => <option key={c} value={c}>{SYMBOL[c]} {c}</option>)}
            </select>
          </div>

          <div className="mt-4 mb-2 text-sm opacity-55">{give ? "Отдаёшь в валюте" : "Отдаёт в валюте"}</div>
          <div className="flex gap-2">
            {converted && (
              <input aria-label="Сумма в валюте оплаты" inputMode="decimal" value={paidStr} placeholder="0"
                onChange={(e) => editPaid(e.target.value.replace(/[^\d.,]/g, ""))}
                className="h-14 min-w-0 flex-1 rounded-2xl bg-black/5 px-4 text-2xl font-semibold tabular-nums outline-none" />
            )}
            <select aria-label="Валюта оплаты" value={payCur} onChange={(e) => pickPayCur(e.target.value as Cur)}
              className={`h-14 rounded-2xl bg-black/5 px-3 text-base outline-none ${converted ? "w-28" : "w-full"}`}>
              {CURS.map((c) => <option key={c} value={c}>{c === cur ? `${SYMBOL[c]} ${c} · та же, что долг` : `${SYMBOL[c]} ${c}`}</option>)}
            </select>
          </div>
          {converted && (
            <div className={`${muted} mt-2`}>
              {rateLine} · {ratesDay ? `курс на ${ruDate(ratesDay)}` : "примерный курс"}. Сумму можно поправить.
            </div>
          )}
        </div>

        <button disabled={amount <= 0 || paid <= 0}
          onClick={() => onSave(give ? ME : friend.id, give ? friend.id : ME, amount, cur, converted ? { amount: paid, cur: payCur } : undefined)}
          className="h-12 w-full rounded-2xl bg-[#111827] font-medium text-white active:opacity-80 disabled:opacity-40">
          {amount > 0 && paid > 0 ? (converted ? `Записать ${fmt(paid, payCur)} = ${fmt(amount, cur)}` : `Записать ${fmt(amount, cur)}`) : "Записать возврат"}
        </button>
        <p className={`${muted} px-1 pb-4`}>Это не трата: просто деньги вернулись, и баланс изменится на эту сумму.</p>
      </div>
    </BottomSheet>
  );
}

// The expense amount field accepts a sum: numbers joined by +, − and ×, × first. Numbers use a decimal comma.
const MAX_MINOR = 99_999_999_999_99; // keeps the result well inside safe integers
function calcMinor(expr: string): number {
  const num = (s: string) => parseFloat((s || "0").replace("%", "").replace(",", ".")) || 0;
  // Inside a product a percent is a hundredth part: 200 × 10% = 20.
  const factor = (s: string) => (s.endsWith("%") ? num(s) / 100 : num(s));
  // A term is numbers joined by × and ÷, worked left to right; dividing by zero gives 0.
  const product = (term: string) => {
    const t = term.split(/([×÷])/);
    let r = factor(t[0]);
    for (let i = 1; i < t.length; i += 2) r = t[i] === "×" ? r * factor(t[i + 1]) : factor(t[i + 1]) ? r / factor(t[i + 1]) : 0;
    return r;
  };
  // "a+b−c" -> ["a", "+", "b", "−", "c"]: each term is added or subtracted by the sign before it.
  const parts = expr.replace(/[+−×÷]$/, "").split(/([+−])/);
  let total = product(parts[0]);
  for (let i = 1; i < parts.length; i += 2) {
    const term = parts[i + 1];
    // A bare percent after + or − counts from everything before it, like a phone calculator: 1000 + 10% = 1100.
    const v = /^[\d,]+%$/.test(term) ? (total * num(term)) / 100 : product(term);
    total += (parts[i] === "−" ? -1 : 1) * v;
  }
  return Math.round(total * 100);
}
// Writes a result back as text the keypad can keep editing: "1234,5". A result below zero keeps the sum, so it can be fixed.
const calcStr = (expr: string) => {
  const m = calcMinor(expr);
  if (m < 0) return expr;
  if (m === 0) return "";
  return (m / 100).toFixed(2).replace(/\.?0+$/, "").replace(".", ",");
};
const groupNum = (v: string) => {
  const [i, d] = v.split(",");
  const grouped = i.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return d !== undefined ? `${grouped},${d}` : grouped;
};
const prettyExpr = (v: string) => v.split(/([+−×÷])/).map((part) => (/^[+−×÷]$/.test(part) ? ` ${part} ` : groupNum(part))).join("");
const fmtPlain = (minor: number) => (minor < 0 ? "−" : "") + groupNum((Math.abs(minor) / 100).toFixed(2).replace(/\.00$/, "").replace(".", ","));

type FormData = Pick<Expense, "title" | "amount" | "currency" | "date" | "payers" | "shares" | "tag">;

function ExpenseForm({ people, tags, editing, draft, defaultCur, onSave, requestAddPerson, lastCurWith }: {
  people: Person[]; tags: string[]; editing?: Expense; draft?: Draft; defaultCur: Cur; onSave: (d: FormData) => void;
  requestAddPerson: (cb: (id: string) => void) => void; lastCurWith: (personId: string) => Cur | undefined;
}) {
  const init = editing
    ? { title: editing.title, amount: editing.amount, currency: editing.currency, payerId: editing.payers[0].personId, participantIds: editing.shares.map((s) => s.personId) }
    : draft ?? { title: "", amount: 0, currency: defaultCur, payerId: ME, participantIds: [ME] };
  const wasEqual = !editing || new Set(editing.shares.map((s) => s.amount)).size <= 2;
  const [amountStr, setAmountStr] = useState(init.amount ? String(init.amount / 100).replace(".", ",") : "");
  // Own keypad for the amount, so the system keyboard never covers the form. It always sits at the bottom and only
  // steps aside while a text field (title, new tag, currency search) has the phone's own keyboard.
  const [textFocus, setTextFocus] = useState(false);
  // Which field the keypad types into: the total ("amount") or one person's share in "по суммам" (their id).
  const [padFor, setPadFor] = useState<string>("amount");
  const amountRef = useRef<HTMLDivElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  // Which dropdown is open under the two tiles; the date picker and tag select are native.
  const [dd, setDd] = useState<null | "payer" | "split" | "cur">(null);
  const [curQuery, setCurQuery] = useState("");
  const [tagNew, setTagNew] = useState(false);
  // A new expense starts with the amount focused, so a hardware keyboard types into it at once.
  useEffect(() => {
    if (editing || draft?.amount) return;
    // The page is still sliding in on mount, so focus once it is in place.
    const t = setTimeout(() => amountRef.current?.focus({ preventScroll: true }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The amount can be a sum like "1200+350×2−100": the keypad has +, −, × and ÷, and = (or closing the keypad) collapses it to the result.
  const edit = (prev: string, k: string) => {
    if (k === "back") return prev.slice(0, -1);
    if (k === "=") return calcStr(prev);
    if (k === "+" || k === "−" || k === "×" || k === "÷") {
      const base = prev.replace(/,$/, "");
      if (!base) return prev;
      return /[+−×÷]$/.test(base) ? base.slice(0, -1) + k : base + k;
    }
    const num = prev.split(/[+−×÷]/).pop()!; // the number being typed
    // % closes a number: only after digits, once, and after it only an operation can follow.
    if (k === "%") return num && !num.endsWith(",") && !num.includes("%") ? prev + "%" : prev;
    if (num.endsWith("%")) return prev;
    if (k === ",") return num.includes(",") ? prev : prev + (num ? "," : "0,");
    if (num.includes(",") && num.split(",")[1].length >= 2) return prev;
    if (num === "0") return prev.slice(0, -1) + k;
    if (num.replace(",", "").length >= 9) return prev;
    return prev + k;
  };
  // Tapping a field that holds a number selects all of it, like a text field: the next digit replaces the number, so
  // nothing has to be erased first. Backspace clears it; +, −, × and ÷ keep it and go on from it. A second tap on the
  // same field drops the selection and puts the caret at the end.
  const [sel, setSel] = useState(false);
  const press = (k: string) => {
    const replace = sel && !/^[+−×÷=%]$/.test(k);
    setSel(false);
    const apply = (prev: string) => (replace ? (k === "back" ? "" : edit("", k)) : edit(prev, k));
    if (padFor === "amount") setAmountStr(apply);
    else setExact((x) => ({ ...x, [padFor]: apply(x[padFor] ?? "") }));
  };
  const openPad = (target: string) => {
    const has = (target === "amount" ? amountStr : exact[target] ?? "") !== "";
    if (target !== padFor) { setPadFor(target); setSel(has); }
    else setSel((s) => !s && has);
  };
  // Turns every unfinished sum (the total and the shares) into its result.
  const collapseSums = () => {
    setAmountStr((prev) => (/[+−×÷%]/.test(prev) ? calcStr(prev) : prev));
    setExact((x) => {
      const done = Object.entries(x).filter(([, v]) => /[+−×÷%]/.test(v));
      return done.length ? { ...x, ...Object.fromEntries(done.map(([id, v]) => [id, calcStr(v)])) } : x;
    });
  };
  const onAmountKey = (e: React.KeyboardEvent) => {
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === "," || e.key === ".") press(",");
    else if (e.key === "+") press("+");
    else if (e.key === "-") press("−");
    else if (e.key === "*" || e.key === "x" || e.key === "х") press("×");
    else if (e.key === "/" || e.key === ":") press("÷");
    else if (e.key === "%") press("%");
    else if (e.key === "=" || e.key === "Enter") press("=");
    else if (e.key === "Backspace") press("back");
  };
  const [currency, setCurrency] = useState<Cur>(init.currency);
  const [curTouched, setCurTouched] = useState(!!editing);
  const [title, setTitle] = useState(init.title);
  const [payerId, setPayerId] = useState(init.payerId);
  const [ids, setIds] = useState<string[]>(init.participantIds);
  // Whether the user has picked who shares the cost. Until then a one-person split follows the payer (see choosePayer).
  const [idsTouched, setIdsTouched] = useState(!!editing);
  // An expense with one friend is, by default, all on the one who did not pay: I pay, he owes it; he pays, I owe it.
  const choosePayer = (id: string) => {
    setPayerId(id);
    if (!idsTouched && ids.length === 1 && ids[0] === id && payerId !== id) setIds([payerId]);
  };
  const [mode, setMode] = useState<"equal" | "exact">(wasEqual ? "equal" : "exact");
  // The payer list and an equal split need no digits, so the keypad gives them its room; "по суммам" keeps it for the shares.
  const pad = !textFocus && dd !== "payer" && !(dd === "split" && mode !== "exact");
  useEffect(() => { if (!pad) setSel(false); }, [pad]);
  // Closing the keypad, or moving it to another field, turns an unfinished sum into its result.
  useEffect(() => {
    const active = pad ? padFor : null;
    if (active !== "amount") setAmountStr((prev) => (/[+−×÷%]/.test(prev) ? calcStr(prev) : prev));
    setExact((x) => {
      const done = Object.entries(x).filter(([id, v]) => id !== active && /[+−×÷%]/.test(v));
      return done.length ? { ...x, ...Object.fromEntries(done.map(([id, v]) => [id, calcStr(v)])) } : x;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pad, padFor]);
  const [exact, setExact] = useState<Record<string, string>>(
    editing ? Object.fromEntries(editing.shares.map((s) => [s.personId, String(s.amount / 100).replace(".", ",")])) : {},
  );
  const [date, setDate] = useState(editing?.date ?? draft?.date ?? today());
  const [tag, setTag] = useState(editing?.tag ?? "");

  const toMinor = (s: string) => Math.round(parseFloat((s || "0").replace(",", ".")) * 100) || 0;
  const amount = calcMinor(amountStr);
  const isExpr = /[+−×÷%]/.test(amountStr);
  // "По суммам": a share typed by hand stays as typed; people whose field is empty split what is left of the total
  // equally (900 total, 200 typed for me: the other two get 350 each). Erasing a field makes it automatic again.
  const typed = (id: string) => (exact[id] ?? "") !== "";
  const autoIds = ids.filter((id) => !typed(id));
  const typedSum = ids.filter(typed).reduce((a, id) => a + calcMinor(exact[id]), 0);
  const autoShares = splitEqual(Math.max(0, amount - typedSum), autoIds, payerId);
  const autoShare = (id: string) => autoShares.find((x) => x.personId === id)?.amount ?? 0;
  const shares = mode === "equal" ? splitEqual(amount, ids, payerId) : ids.map((personId) => ({ personId, amount: typed(personId) ? calcMinor(exact[personId]) : autoShare(personId) }));
  const sum = shares.reduce((a, s) => a + s.amount, 0);
  const error =
    amount < 0 ? "Сумма получилась меньше нуля" :
    amount <= 0 ? "Введи сумму" :
    amount > MAX_MINOR ? "Слишком большая сумма" :
    ids.length === 0 ? "Выбери, на кого делим" :
    !ids.includes(ME) && payerId !== ME ? "Ты сам должен участвовать: платить или быть в долях" :
    ids.length === 1 && ids[0] === payerId ? "Добавь хотя бы одного человека, кроме плательщика" :
    mode === "exact" && shares.some((x) => x.amount < 0) ? "Доля не может быть меньше нуля" :
    mode === "exact" && sum !== amount ? `Доли в сумме дают ${fmt(sum, currency)}, а трата ${fmt(amount, currency)}` : "";

  // Until the user picks a currency by hand, follow the last one used with the single other participant.
  const toggle = (id: string) => {
    const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
    setIds(next);
    setIdsTouched(true);
    const others = next.filter((x) => x !== ME);
    if (!curTouched && others.length === 1) {
      const c = lastCurWith(others[0]);
      if (c) setCurrency(c);
    }
  };

  const card = "rounded-2xl bg-white p-4";
  
  // What this expense means for me: positive = I am owed, negative = I owe.
  const myResult = error ? 0 : pairDebts({ payers: [{ personId: payerId, amount }], shares } as Expense)
    .reduce((a, d) => a + (d.to === ME ? d.amount : d.from === ME ? -d.amount : 0), 0);
  const others = [...new Set([payerId, ...ids])].filter((x) => x !== ME);
  const nameOf = (id: string) => people.find((x) => x.id === id)?.name ?? "";
  const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const dateLabel = date === today() ? "Сегодня" : date === yesterday ? "Вчера" : ruDate(date);

  const isText = (t: EventTarget | null) => !!(t as HTMLElement | null)?.matches?.("input:not([type=date]), textarea");
  return (
    // Fills the page height: the keypad and the save button stay at the bottom, everything else keeps its place.
    <div className="flex flex-1 flex-col gap-3 px-4 pt-2 text-[#111827]"
      onFocus={(e) => { if (isText(e.target)) setTextFocus(true); }}
      onBlur={(e) => { if (isText(e.target) && !isText(e.relatedTarget)) setTextFocus(false); }}
      onClickCapture={(e) => {
        const t = e.target as HTMLElement;
        if (!t.closest("[data-amount],[data-pad]")) collapseSums();
        if (!t.closest("[data-dd],[data-pad]")) setDd(null); // typing a share must not close the split list
      }}>
      <div className={card}>
        <div className="flex items-center gap-3">
          <div data-amount ref={amountRef} role="textbox" aria-label="Сумма" tabIndex={0}
            onClick={() => openPad("amount")} onKeyDown={onAmountKey}
            className={`-ml-3 flex h-14 min-w-0 flex-1 cursor-text flex-col justify-center rounded-xl px-3 outline-none transition ${pad && padFor === "amount" ? "bg-[#a5b4fc]/25 ring-1 ring-[#111827]/20" : ""}`}>
            {/* A long sum is cut from the left (rtl), so the end being typed stays visible. */}
            <div className={`truncate font-semibold tabular-nums ${isExpr ? "text-2xl text-left [direction:rtl]" : "text-4xl"}`}>
              <bdi>
                {amountStr ? <span className={sel && pad && padFor === "amount" ? "rounded-md bg-[#a5b4fc]/70" : ""}>{prettyExpr(amountStr)}</span> : <span className="opacity-25">0</span>}
                {pad && padFor === "amount" && !sel && <span className={`ml-0.5 inline-block w-0.5 caret bg-[#111827] ${isExpr ? "h-6 translate-y-0.5" : "h-8 translate-y-1"}`} />}
              </bdi>
            </div>
          </div>
          <div data-dd className="relative shrink-0">
            <button aria-label="Валюта" aria-expanded={dd === "cur"} onClick={() => { setDd(dd === "cur" ? null : "cur"); setCurQuery(""); }}
              className={`flex h-10 items-center gap-1.5 rounded-full bg-black/5 pr-3 pl-4 text-base font-medium transition ${dd === "cur" ? "ring-2 ring-[#a5b4fc]" : ""}`}>
              {SYMBOL[currency]} {currency}
              <ChevronDown className={`size-4 opacity-55 transition ${dd === "cur" ? "rotate-180" : ""}`} />
            </button>
            {/* Drops straight out of the pill and floats over the form, so nothing moves. No autofocus: the keyboard would jump the layout. */}
            {dd === "cur" && (
              <div className="rise absolute top-full right-0 z-40 mt-2 w-[19rem] max-w-[calc(100vw-3rem)] rounded-2xl bg-white p-2 shadow-[0_14px_40px_rgba(17,24,39,0.24)] ring-1 ring-black/5">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 opacity-50" />
                  <input className="h-10 w-full rounded-xl bg-black/5 pr-3 pl-9 text-base outline-none placeholder:opacity-40" placeholder="Поиск валюты" aria-label="Поиск валюты"
                    value={curQuery} onChange={(e) => setCurQuery(e.target.value)} />
                </div>
                <div className="mt-1 max-h-56 overflow-y-auto overscroll-contain">
                  {(() => {
                    const q = curQuery.trim().toLowerCase().replace(/ё/g, "е");
                    const list = CURS.filter((c) => !q || `${c} ${CUR_INFO[c].name} ${CUR_INFO[c].symbol}`.toLowerCase().replace(/ё/g, "е").includes(q));
                    if (list.length === 0) return <div className="px-2 py-4 text-center text-sm opacity-55">Ничего не нашлось</div>;
                    return list.map((c) => (
                      <button key={c} className={`flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left ${currency === c ? "bg-[#a5b4fc]/25" : ""}`}
                        onClick={() => { setCurrency(c); setCurTouched(true); setDd(null); setCurQuery(""); }}>
                        <span className="w-8 shrink-0 text-center text-lg opacity-70">{CUR_INFO[c].symbol}</span>
                        <span className="font-medium">{c}</span>
                        <span className="min-w-0 flex-1 truncate text-sm opacity-55">{CUR_INFO[c].name}</span>
                        {currency === c && <Check className="size-5 shrink-0 opacity-70" />}
                      </button>
                    ));
                  })()}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* What it was for: its own field under the amount card, not inside it. */}
      <input className="h-12 w-full shrink-0 rounded-2xl bg-white px-4 text-base outline-none placeholder:opacity-40" placeholder="На что?" aria-label="Название"
        value={title} onChange={(e) => setTitle(e.target.value)} />

      {/* One row of fixed height right under the amount: what is left to split, what is wrong, or who owes whom.
          It is always there, so nothing below it moves as the numbers change. */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 rounded-2xl bg-white px-4">
        {amount > 0 && mode === "exact" && sum !== amount ? (
          <>
            <span className="truncate opacity-70">{sum < amount ? "Осталось распределить" : "Больше суммы на"}</span>
            <span className={`shrink-0 text-lg font-semibold tabular-nums ${sum > amount ? neg : ""}`}>{fmt(Math.abs(amount - sum), currency)}</span>
          </>
        ) : error && amount !== 0 ? (
          <span className="line-clamp-2 text-sm leading-tight text-[#E0245E]">{error}</span>
        ) : amount > 0 && myResult !== 0 ? (
          <>
            <span className="truncate opacity-70">{myResult > 0 ? "Мне должны" : "Я должен"}{others.length === 1 ? ` · ${nameOf(others[0])}` : ""}</span>
            <span className={`shrink-0 text-lg font-semibold tabular-nums ${myResult > 0 ? pos : neg}`}>{fmt(myResult, currency)}</span>
          </>
        ) : (
          <span className="truncate opacity-40">{amount > 0 ? "Никто никому не должен" : "Здесь будет, кто кому должен"}</span>
        )}
      </div>

      {/* Two selects side by side: who paid (one person) and who it is split between (several). */}
      <div className="grid grid-cols-2 gap-3" data-dd>
        <button className={`rounded-2xl bg-white p-3 text-left transition ${dd === "payer" ? "ring-2 ring-[#a5b4fc]" : ""}`} onClick={() => setDd(dd === "payer" ? null : "payer")}>
          <div className="text-[11px] opacity-55">Платил</div>
          <div className="mt-1 flex items-center gap-2">
            <Face person={people.find((x) => x.id === payerId)!} className="size-8" />
            <span className="min-w-0 flex-1 truncate font-medium">{payerId === ME ? "Я" : nameOf(payerId)}</span>
            <ChevronDown className={`size-4 shrink-0 opacity-55 transition ${dd === "payer" ? "rotate-180" : ""}`} />
          </div>
        </button>
        <button className={`rounded-2xl bg-white p-3 text-left transition ${dd === "split" ? "ring-2 ring-[#a5b4fc]" : ""}`} onClick={() => setDd(dd === "split" ? null : "split")}>
          <div className="flex items-baseline justify-between gap-2 text-[11px] opacity-55">
            <span className="shrink-0">Делим на</span>
            <span className="truncate">{mode === "exact" ? "по суммам" : ids.length === 1 && ids[0] !== payerId ? "целиком" : ids.length > 1 && amount > 0 ? `по ${num(Math.floor(amount / ids.length))}` : "поровну"}</span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="flex min-w-0 flex-1 items-center">
              {ids.slice(0, 4).map((id, i) => <Face key={id} person={people.find((x) => x.id === id)!} className={`size-8 ring-2 ring-white ${i ? "-ml-3" : ""}`} />)}
              {ids.length > 4 && <span className="-ml-3 grid size-8 place-items-center rounded-full bg-black/10 text-xs font-medium ring-2 ring-white">+{ids.length - 4}</span>}
              {ids.length === 0 && <span className="grid size-8 place-items-center rounded-full border border-dashed border-black/30 text-xs opacity-55">?</span>}
            </span>
            <ChevronDown className={`size-4 shrink-0 opacity-55 transition ${dd === "split" ? "rotate-180" : ""}`} />
          </div>
        </button>
      </div>

      {dd === "payer" && (
        <div data-dd className="rise rounded-2xl bg-white p-2">
          {people.map((p) => (
            <button key={p.id} className={`flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left ${payerId === p.id ? "bg-[#a5b4fc]/25" : ""}`}
              onClick={() => { choosePayer(p.id); setDd(null); }}>
              <Face person={p} className="size-9" />
              <span className="flex-1 truncate">{p.id === ME ? "Я" : p.name}</span>
              {payerId === p.id && <Check className="size-5 opacity-70" />}
            </button>
          ))}
        </div>
      )}

      {dd === "split" && (
        <div data-dd className="rise rounded-2xl bg-white p-3">
          <PillSegmented value={mode} onChange={setMode} options={[{ value: "equal", label: "Поровну" }, { value: "exact", label: "По суммам" }]} />
          {mode === "exact" && <p className="mt-2 px-1 text-xs opacity-55">Впиши суммы, которые знаешь. Остаток поровну поделят те, у кого поле пустое.</p>}
          <div className="mt-2 space-y-0.5">
            {people.map((p) => {
              const on = ids.includes(p.id);
              const share = shares.find((x) => x.personId === p.id)?.amount ?? 0;
              return (
                <div key={p.id} role="button" tabIndex={0} onClick={() => toggle(p.id)} aria-pressed={on}
                  className={`flex items-center gap-3 rounded-xl px-2 py-1.5 transition ${on ? "bg-[#a5b4fc]/25" : ""}`}>
                  <Face person={p} className={`size-9 transition ${on ? "" : "opacity-50"}`} />
                  <span className={`flex-1 truncate ${on ? "" : "opacity-60"}`}>{p.id === ME ? "Я" : p.name}</span>
                  {on && mode === "equal" && amount > 0 && <span className="tabular-nums opacity-70">{fmt(share, currency)}</span>}
                  {on && mode === "exact" && (() => {
                    // Same keypad as the total: digits, comma, +, −, × and ÷; the result shows under a sum.
                    const v = exact[p.id] ?? "";
                    const active = pad && padFor === p.id;
                    const expr = /[+−×÷%]/.test(v);
                    return (
                      <div data-amount role="textbox" tabIndex={0} aria-label={`Сумма: ${p.name}`}
                        onClick={(e) => { e.stopPropagation(); openPad(p.id); e.currentTarget.scrollIntoView({ block: "center", behavior: "smooth" }); }}
                        onKeyDown={(e) => { if (padFor !== p.id) openPad(p.id); onAmountKey(e); }}
                        className={`flex h-9 w-32 cursor-text flex-col justify-center rounded-xl px-3 text-right tabular-nums outline-none ${active ? "bg-[#a5b4fc]/35 ring-1 ring-[#111827]/20" : "bg-black/5"} ${expr ? "h-11" : ""}`}>
                        <div className={`truncate [direction:rtl] ${expr ? "text-sm" : "text-base"}`}>
                          <bdi>
                            {/* An empty field shows its automatic share, pale, until a number is typed into it. */}
                            {v ? <span className={sel && active ? "rounded bg-[#a5b4fc]/70" : ""}>{prettyExpr(v)}</span> : <span className="opacity-40">{fmtPlain(autoShare(p.id))}</span>}
                            {active && !(sel && v) && <span className="ml-0.5 inline-block h-4 w-0.5 translate-y-0.5 caret bg-[#111827]" />}
                          </bdi>
                        </div>
                        {expr && <div className="truncate text-xs opacity-55">= {fmtPlain(calcMinor(v))}</div>}
                      </div>
                    );
                  })()}
                </div>
              );
            })}
            <button className="flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left opacity-70" onClick={() => requestAddPerson((id) => { setIds((l) => [...l, id]); setIdsTouched(true); })}>
              <span className="grid size-9 place-items-center rounded-full border border-dashed border-black/30"><UserPlus className="size-4" /></span>
              <span>Добавить человека</span>
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        {/* The real date input covers the whole tile, so a tap opens the system calendar directly. */}
        <label className="relative flex h-12 cursor-pointer items-center gap-2 rounded-2xl bg-white px-4">
          <CalendarDays className="size-5 opacity-55" />
          <span>{dateLabel}</span>
          <input type="date" aria-label="Дата" className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            value={date} onChange={(e) => { if (e.target.value) setDate(e.target.value); }}
            onClick={(e) => { try { e.currentTarget.showPicker(); } catch {} }} />
        </label>
        {/* Native select: existing tags, "no tag" and "new tag"; the system picker does the work. */}
        <label className={`relative flex h-12 cursor-pointer items-center gap-2 rounded-2xl px-4 ${tag.trim() || tagNew ? "bg-[#111827] text-white" : "bg-white"}`}>
          <Hash className="size-5 shrink-0 opacity-60" />
          <span className="min-w-0 flex-1 truncate">{tagNew ? "Новый тег" : tag.trim() || "Тег"}</span>
          <ChevronDown className="size-4 shrink-0 opacity-60" />
          <select aria-label="Тег" className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            value={tagNew ? "__new" : tag.trim()}
            onChange={(e) => {
              if (e.target.value === "__new") { setTagNew(true); setTag(""); }
              else { setTagNew(false); setTag(e.target.value); }
            }}>
            <option value="">Без тега</option>
            {[...new Set([...tags, tag.trim()].filter(Boolean))].map((t) => <option key={t} value={t}>#{t}</option>)}
            <option value="__new">+ Новый тег…</option>
          </select>
        </label>
      </div>
      {tagNew && (
        <input autoFocus className="rise h-12 w-full rounded-2xl bg-white px-4 text-base outline-none placeholder:opacity-40" placeholder="Название тега" aria-label="Название нового тега"
          value={tag} onChange={(e) => setTag(e.target.value)}
          onBlur={() => { if (!tag.trim()) setTagNew(false); }} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
      )}

      <div className="sticky bottom-0 -mx-4 mt-auto bg-[#f6f6f8] px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {pad && (
          // preventDefault keeps focus on the amount, so tapping a key does not hide the keypad.
          <div data-pad data-no-sheet-drag className="mb-3 grid grid-cols-5 gap-1.5" onMouseDown={(e) => e.preventDefault()}>
            {/* Calculator layout: digits on the left, operators in the fourth column (% beside 0), erase on top and a tall "=" on the right. */}
            {[
              ["1", ""], ["2", ""], ["3", ""], ["÷", ""], ["back", ""],
              ["4", ""], ["5", ""], ["6", ""], ["×", ""], ["=", "row-span-3"],
              ["7", ""], ["8", ""], ["9", ""], ["−", ""],
              [",", ""], ["0", ""], ["%", ""], ["+", ""],
            ].map(([k, span]) => {
              const op = ["+", "−", "×", "÷", "%", "=", "back"].includes(k);
              const label = { back: "Стереть", "+": "Плюс", "−": "Минус", "×": "Умножить", "÷": "Разделить", "%": "Процент", "=": "Посчитать" }[k] ?? k;
              return (
                <button key={k} aria-label={label} onClick={() => press(k)}
                  className={`${span ? "" : "h-11"} rounded-xl text-xl font-medium active:bg-black/10 ${span} ${op ? "bg-black/[0.06]" : "bg-white"}`}>
                  {k === "back" ? <Delete className="mx-auto size-5" /> : k === "+" ? <Plus className="mx-auto size-5" />
                    : k === "−" ? <Minus className="mx-auto size-5" /> : k === "×" ? <X className="mx-auto size-5" />
                    : k === "÷" ? <Divide className="mx-auto size-5" /> : k === "%" ? <Percent className="mx-auto size-5" /> : k === "=" ? <Equal className="mx-auto size-5" /> : k}
                </button>
              );
            })}
          </div>
        )}
        <Button large colors={mainBtn} disabled={!!error} onClick={() => onSave({
          title: title.trim() || "Трата", amount, currency, date,
          payers: [{ personId: payerId, amount }], shares, tag: tag.trim() || undefined,
        })}>Сохранить</Button>
      </div>
    </div>
  );
}

function NetForm({ bal, ratesDay, onApply }: {
  bal: CurMap; ratesDay: string | null;
  onApply: (items: { fromCur: Cur; fromAmount: number; toCur: Cur; toAmount: number; rate: number; sign: number }[]) => void;
}) {
  const items = nonZero(bal);
  const [target, setTarget] = useState<Cur>(items[0][0]);
  const [rates, setRates] = useState<Record<string, string>>({});
  const rows = items.filter(([c]) => c !== target).map(([c, v]) => {
    const key = `${c}>${target}`;
    const r = parseFloat((rates[key] ?? "").replace(",", ".")) || rate(c, target);
    return { c, v, key, r, converted: Math.round(Math.abs(v) * r) * Math.sign(v) };
  });
  const total = (bal[target] ?? 0) + rows.reduce((a, r) => a + r.converted, 0);
  return (
    <>
      <BlockTitle>В какую валюту свести</BlockTitle>
      <p className={`${muted} mx-4 mb-2 px-1`}>{ratesDay ? `Курсы на ${ruDate(ratesDay)}, ExchangeRate-API. Курс можно поправить вручную.` : "Курсы пока примерные. Курс можно поправить вручную."}</p>
      <Chips options={items.map(([c]) => ({ value: c, label: `${c} ${SYMBOL[c]}` }))} selected={[target]} onPick={setTarget} />
      <List strong inset dividers>
        {rows.map((r) => (
          <ListInput key={r.key} type="text" inputMode="decimal"
            label={<><Money v={r.v} cur={r.c} /> → <Money v={r.converted} cur={target} /></>}
            info="Курс на сегодня, можно поправить"
            value={rates[r.key] ?? String(+r.r.toFixed(4))} onChange={(e: InputEv) => setRates((x) => ({ ...x, [r.key]: e.target.value }))} />
        ))}
        {(bal[target] ?? 0) !== 0 && <ListItem title={`Уже в ${SYMBOL[target]}`} after={<Money v={bal[target]!} cur={target} />} />}
      </List>
      <Block strong inset>
        <div className={muted}>Итог после взаимозачёта</div>
        <div className="text-2xl font-semibold">{total === 0 ? "в расчёте" : <Money v={total} cur={target} />}</div>
      </Block>
      <Block className="space-y-3">
        <p className={muted}>Курсы в прототипе выдуманные. Курс фиксируется в момент взаимозачёта и потом не меняется.</p>
        <Button large colors={mainBtn} onClick={() => onApply(rows.map((r) => ({
          fromCur: r.c, fromAmount: Math.abs(r.v), toCur: target, toAmount: Math.abs(r.converted), rate: r.r, sign: Math.sign(r.v),
        })))}>Свести</Button>
      </Block>
    </>
  );
}

function HistoryList({ expenses, nettings, tags, name, net, open }: {
  expenses: Expense[]; nettings: Netting[]; tags: string[]; name: (id: string) => string; net: (e: Expense) => number; open: (id: string) => void;
}) {
  const [tag, setTag] = useState("all");
  const byTag = tag !== "all";
  const events = [
    ...expenses.filter((e) => !byTag || e.tag === tag).flatMap((e) => e.log.map((l, i) => ({ key: e.id + i, when: l.when, text: `${l.who} ${l.text}`, sub: `${e.title} · ${fmt(e.amount, e.currency)}`, id: e.id as string | null, v: e.deleted ? 0 : net(e), cur: e.currency as Cur | null }))),
    ...(byTag ? [] : nettings.map((n) => ({ key: n.id, when: n.date, text: `Взаимозачёт: ${name(n.debtor)} → ${name(n.creditor)}`, sub: `${fmt(n.fromAmount, n.fromCur)} → ${fmt(n.toAmount, n.toCur)} по курсу ${+n.rate.toFixed(4)}`, id: null, v: 0, cur: null as Cur | null }))),
  ].sort((a, b) => b.when.localeCompare(a.when));
  return (
    <>
      <Chips options={[{ value: "all", label: "Все" }, ...tags.map((t) => ({ value: t, label: `#${t}` }))]} selected={[tag]} onPick={setTag} />
      <List strong inset dividers>
        {events.map((ev) => (
          <ListItem key={ev.key} link={!!ev.id} chevron={false} title={ev.text} subtitle={ev.sub} after={<span className="flex flex-col items-end">{ruDate(ev.when)}{ev.cur && ev.v !== 0 && <Money v={ev.v} cur={ev.cur} />}</span>} onClick={() => ev.id && open(ev.id)} />
        ))}
      </List>
    </>
  );
}
