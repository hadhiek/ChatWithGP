import { format } from "date-fns";

// Calendar dates are date-only values. Store them at UTC midnight so the
// selected day survives serialization and servers running in another zone.
export function parseCalendarDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return new Date("invalid");
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month && date.getUTCDate() === day
    ? date
    : new Date("invalid");
}

export function formatCalendarDate(value: Date | string, pattern: string) {
  const raw = new Date(value);
  const localCalendarDate = new Date(raw.getUTCFullYear(), raw.getUTCMonth(), raw.getUTCDate());
  return format(localCalendarDate, pattern);
}

export function calendarDateAsLocal(value: Date | string) {
  const raw = new Date(value);
  return new Date(raw.getUTCFullYear(), raw.getUTCMonth(), raw.getUTCDate());
}

export function parseSlotRange(label: string) {
  const match = /^\s*(\d{1,2}):(\d{2})\s*(AM|PM)\s*-\s*(\d{1,2}):(\d{2})\s*(AM|PM)\s*$/i.exec(label);
  if (!match) return null;
  const [, sh, sm, sap, eh, em, eap] = match;
  const toMinutes = (h: string, m: string, ap: string) => {
    const hour = Number(h) % 12 + (/PM/i.test(ap) ? 12 : 0);
    return hour * 60 + Number(m);
  };
  const start = toMinutes(sh, sm, sap);
  let end = toMinutes(eh, em, eap);
  if (end <= start) end += 24 * 60;
  return { start, end };
}

export function formatSlotTime(minutes: number) {
  const hour24 = Math.floor(minutes / 60) % 24;
  const minute = minutes % 60;
  const hour12 = hour24 % 12 || 12;
  return `${hour12}:${String(minute).padStart(2, "0")} ${hour24 >= 12 ? "PM" : "AM"}`;
}

export function slotStartDate(date: Date, label: string, timeZone = process.env.APPOINTMENT_TIME_ZONE || "Asia/Kolkata") {
  const range = parseSlotRange(label);
  if (!range) return null;
  const day = date.toISOString().slice(0, 10);
  const time = formatSlotTime(range.start);
  // Convert a local wall time in the configured appointment zone to UTC.
  const hour12 = Number(time.split(":")[0]) % 12;
  const hour24 = hour12 + (/PM$/i.test(time) ? 12 : 0);
  const minute = Number(time.split(":")[1].slice(0, 2));
  const utcGuess = new Date(`${day}T${String(hour24).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00Z`);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(utcGuess);
  const values = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const represented = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day), Number(values.hour), Number(values.minute));
  return new Date(utcGuess.getTime() + (utcGuess.getTime() - represented));
}
