// Pure date helpers for Teacher Sha Speaking Club. All calendar dates are
// "YYYY-MM-DD" strings in Malaysia time (Asia/Kuala_Lumpur, UTC+8, no DST).
// The cohort itself (blocks, class dates, prices) lives in the database
// (drizzle/migrations/0004_cohort_packages.sql).

export const TZ = "Asia/Kuala_Lumpur";
export const CAPACITY = 10;
/** Hour (MYT) at which the daily emails go out. */
export const EMAIL_HOUR = 11;
/** Month-link email goes out this many days before the month's first class. */
export const LINK_EMAIL_DAYS_BEFORE = 3;

const MYT_OFFSET_MS = 8 * 3600 * 1000;

/** Malaysia wall-clock parts for an instant. */
export function mytParts(now: Date) {
  const d = new Date(now.getTime() + MYT_OFFSET_MS);
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours(), dow: d.getUTCDay() };
}

export function addDays(date: string, days: number): string {
  const t = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10));
  return new Date(t + days * 864e5).toISOString().slice(0, 10);
}

export function dayOfWeek(date: string): number {
  return new Date(date + "T00:00:00Z").getUTCDay();
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
}

/** "20270105" -> "2027-01-05" */
export function fromCompact(s: string): string | null {
  return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null;
}
export function toCompact(d: string): string {
  return d.replace(/-/g, "");
}

/** Class start instant (8 PM MYT) for a date. */
export function classStart(date: string): Date {
  return new Date(Date.parse(date + "T20:00:00+08:00"));
}

/** The instant a daily email "for" a date is allowed to go out: 11:00 MYT on that date. */
export function emailInstant(date: string): Date {
  return new Date(Date.parse(`${date}T${String(EMAIL_HOUR).padStart(2, "0")}:00:00+08:00`));
}

/** Date the month's class-link email is due: 3 days before the first class. */
export function monthLinkDate(firstClassDate: string): string {
  return addDays(firstClassDate, -LINK_EMAIL_DAYS_BEFORE);
}

/** Date the "continue your class" email is due: the morning after the month's last class. */
export function continueDate(lastClassDate: string): string {
  return addDays(lastClassDate, 1);
}

/**
 * Month-link email: due from 11:00 MYT three days before the first class
 * until the class starts (so a missed run is caught up, but never after class began).
 */
export function monthLinkDue(firstClassDate: string, now: Date): boolean {
  return now >= emailInstant(monthLinkDate(firstClassDate)) && now < classStart(firstClassDate);
}

/**
 * "Continue your class" email: due from 11:00 MYT the day after the month's last class,
 * until the NEXT month's first class starts (booking closes then).
 */
export function continueDue(lastClassDate: string, nextFirstClassDate: string, now: Date): boolean {
  return now >= emailInstant(continueDate(lastClassDate)) && now < classStart(nextFirstClassDate);
}

/** Normalise a Malaysian / international phone number to E.164. */
export function toE164(raw: string): string | null {
  let s = raw.replace(/[\s\-().]/g, "");
  if (s.startsWith("+")) s = s.slice(1);
  else if (s.startsWith("00")) s = s.slice(2);
  else if (s.startsWith("0")) s = "60" + s.slice(1);
  if (!/^\d{9,15}$/.test(s)) return null;
  return "+" + s;
}

const MS = [
  "Januari",
  "Februari",
  "Mac",
  "April",
  "Mei",
  "Jun",
  "Julai",
  "Ogos",
  "September",
  "Oktober",
  "November",
  "Disember",
];
const MEN = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const DAY_MS = ["Ahad", "Isnin", "Selasa", "Rabu", "Khamis", "Jumaat", "Sabtu"];
const DAY_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function fmtMs(date: string) {
  return `${DAY_MS[dayOfWeek(date)]}, ${+date.slice(8, 10)} ${MS[+date.slice(5, 7) - 1]} ${date.slice(0, 4)}`;
}
export function fmtEn(date: string) {
  return `${DAY_EN[dayOfWeek(date)]}, ${+date.slice(8, 10)} ${MEN[+date.slice(5, 7) - 1]} ${date.slice(0, 4)}`;
}
export function fmtMoney(n: number) {
  return `RM${Number.isInteger(n) ? n : n.toFixed(2)}`;
}
