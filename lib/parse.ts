// Rule-based stand-in for the AI step "phrase -> expense draft". Runs in the browser, works offline.
import * as chrono from "chrono-node";
import Fuse from "fuse.js";
import { Cur, Person } from "./model";

export interface Draft {
  title: string;
  amount: number;
  currency: Cur;
  payerId: string;
  participantIds: string[];
  date?: string; // YYYY-MM-DD; today when absent
}

const CUR_WORDS: [RegExp, Cur][] = [
  [/евро|€/i, "EUR"],
  [/доллар|бакс|\$/i, "USD"],
  [/лари|₾/i, "GEL"],
  [/руб|₽/i, "RUB"],
];

const lower = (s: string) => s.toLowerCase().replace(/ё/g, "е");
// Drops a Russian case ending so "Катя", "Кате", "Катей", "Кати" all become "кат".
const nameStem = (s: string) => {
  const w = lower(s);
  const cut = w.replace(/(ой|ей|ою|ею|ом|ем|ы|и|а|я|у|ю|е|о|ь|й)$/, "");
  return cut.length >= 2 ? cut : w;
};
const day = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// "вчера", "в субботу", "3 декабря", "2 дня назад". An expense is always in the past, so a weekday that chrono
// puts ahead of today means the last one, and a date later this year means last year.
function findDate(text: string, now: Date): { date?: string; rest: string } {
  const hit = chrono.ru.parse(text, now, { forwardDate: false })[0];
  if (!hit) return { rest: text };
  const p = hit.start.date();
  // Compared as whole days: chrono puts "3 декабря" at noon, which is still "today" in the morning.
  const d = new Date(p.getFullYear(), p.getMonth(), p.getDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (d > today && !hit.start.isCertain("month")) d.setDate(d.getDate() - 7);
  if (d > today) d.setFullYear(d.getFullYear() - 1);
  return { date: day(d), rest: text.slice(0, hit.index) + " " + text.slice(hit.index + hit.text.length) };
}

// Each friend found in the phrase, with the position of the word that named them.
function findPeople(words: string[], others: Person[]): Map<string, number> {
  const found = new Map<string, number>();
  const stems = others.map((p) => ({ p, stem: nameStem(p.name) }));
  // Typos and suffixes the case rule misses ("Кетя", "Сашке"): close in spelling and starting with the same letter.
  const fuse = new Fuse(stems, { keys: ["p.name"], includeScore: true, threshold: 0.4, ignoreLocation: true });
  words.forEach((w, i) => {
    if (w.length < 3) return;
    const exact = stems.find((s) => nameStem(w) === s.stem);
    const near = exact ?? (w.length >= 4 ? fuse.search(w).find((r) => lower(r.item.p.name)[0] === w[0])?.item : undefined);
    if (near && !found.has(near.p.id)) found.set(near.p.id, i);
  });
  return found;
}

export function parsePhrase(text: string, people: Person[], me: string, defaultCur: Cur, now = new Date()): Draft {
  const { date, rest } = findDate(text, now);
  const norm = lower(rest);
  const num = norm.match(/(\d[\d\s]*)(?:[.,](\d{1,2}))?\s*(тыс|к(?![а-я]))?/);
  let amount = 0;
  if (num) {
    amount = parseInt(num[1].replace(/\s/g, ""), 10) * 100 + (num[2] ? parseInt(num[2].padEnd(2, "0"), 10) : 0);
    if (num[3]) amount *= 1000;
  }
  const currency = CUR_WORDS.find(([re]) => re.test(norm))?.[1] ?? defaultCur;

  const words = norm.split(/[^а-яa-z]+/).filter(Boolean);
  const others = people.filter((p) => p.id !== me);
  const mentioned = findPeople(words, others);
  // The payer is the friend named right next to "заплатил", "платила", "оплатил"...
  const paidAt = words.flatMap((w, i) => (/^о?(за)?платил/.test(w) ? [i] : []));
  const payerId = [...mentioned].find(([, at]) => paidAt.some((p) => Math.abs(p - at) === 1))?.[0];

  const place = norm.match(/(?:^|\s)в(?:о)?\s+([а-я]+)/);
  const title = place ? place[1][0].toUpperCase() + place[1].slice(1) : "Трата";
  return {
    title,
    amount,
    currency,
    payerId: payerId ?? me,
    participantIds: [me, ...mentioned.keys()],
    date,
  };
}
