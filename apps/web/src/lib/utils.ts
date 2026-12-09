import { type CxOptions, cx } from "class-variance-authority";
import { extendTailwindMerge } from "tailwind-merge";

export { formatLongDate } from "@maildust/shared/replyDraft";

const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: [
        "title",
        "subject",
        "body",
        "ui",
        "row",
        "row-meta",
        "meta",
        "label",
        "file-name",
        "type-label",
        "code",
        "mono-20",
        "mono-28",
        "mono-36",
      ],
    },
  },
});

export function cn(...inputs: CxOptions) {
  return twMerge(cx(inputs));
}

const TIME_FORMAT = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const WEEKDAY_FORMAT = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const MONTH_DAY_FORMAT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const FULL_DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  year: "2-digit",
  month: "numeric",
  day: "numeric",
});
const DAY_MILLIS = 24 * 60 * 60 * 1000;

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Mail's list style: a time today, "Yesterday", a weekday this week, then a short date. */
export function formatListDate(isoDate: string, now: Date = new Date()): string {
  const date = new Date(isoDate);
  const daysAgo = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MILLIS);
  if (daysAgo === 0) return TIME_FORMAT.format(date);
  if (daysAgo === 1) return "Yesterday";
  if (daysAgo > 1 && daysAgo < 7) return WEEKDAY_FORMAT.format(date);
  if (date.getFullYear() === now.getFullYear()) return MONTH_DAY_FORMAT.format(date);
  return FULL_DATE_FORMAT.format(date);
}

const READER_DAY_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
});
const READER_DAY_YEAR_FORMAT = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** The open message's date: "Today, 4:53 PM", "Yesterday, 9:10 AM", then the day and time. */
export function formatReaderDate(isoDate: string, now: Date = new Date()): string {
  const date = new Date(isoDate);
  const daysAgo = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MILLIS);
  const time = TIME_FORMAT.format(date);
  if (daysAgo === 0) return `Today, ${time}`;
  if (daysAgo === 1) return `Yesterday, ${time}`;
  if (date.getFullYear() === now.getFullYear()) return `${READER_DAY_FORMAT.format(date)}, ${time}`;
  return `${READER_DAY_YEAR_FORMAT.format(date)}, ${time}`;
}

/** An earlier message's day: a weekday this week, then a short date. */
export function formatShortDay(isoDate: string, now: Date = new Date()): string {
  const date = new Date(isoDate);
  const daysAgo = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MILLIS);
  if (daysAgo === 0) return TIME_FORMAT.format(date);
  if (daysAgo === 1) return "Yesterday";
  if (daysAgo > 1 && daysAgo < 7) return WEEKDAY_FORMAT.format(date);
  if (date.getFullYear() === now.getFullYear()) return MONTH_DAY_FORMAT.format(date);
  return FULL_DATE_FORMAT.format(date);
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = Math.round(bytes / 1024);
  if (kilobytes < 1024) return `${kilobytes.toLocaleString()} KB`;
  const megabytes = bytes / (1024 * 1024);
  if (megabytes < 1024) return `${megabytes.toFixed(1)} MB`;
  return `${(megabytes / 1024).toFixed(1)} GB`;
}

export function formatCount(count: number): string {
  if (count < 10_000) return count.toLocaleString();
  return `${Math.floor(count / 1000)}K`;
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}

export function randomId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const isMac =
  typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform ?? "");
