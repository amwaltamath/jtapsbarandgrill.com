/**
 * Standing hours for JTAPS Bar and Grill.
 *
 * These match the site header (December 2026):
 *   Mon–Thu 11am–12am, Fri–Sat 11am–1am, Sun 11am–11pm.
 * The contact page used to disagree (Mon–Thu until 11pm, Sunday until 10pm).
 * The owner still needs to confirm the real hours. Change this file only.
 * Header, footer, contact page, Christmas page, and schema.org openingHours
 * all read from here.
 *
 * Event pages (Burger Week, Wing Week) mention their own promo window and
 * are not the weekly schedule.
 */

export interface HoursPeriod {
  /** Schema.org day names. */
  days: string[];
  /** Footer and Christmas line, e.g. "Mon–Thu". */
  shortLabel: string;
  /** Header line, e.g. "Mon-Thu". */
  compactLabel: string;
  /** Contact page, e.g. "Monday - Thursday". */
  longLabel: string;
  /** 24-hour open time. */
  opens: string;
  /**
   * 24-hour close time. Midnight is "00:00" (12am), not "24:00".
   * Friday and Saturday close at 1am the next calendar day ("01:00").
   */
  closes: string;
}

export const BUSINESS_HOURS: HoursPeriod[] = [
  {
    days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday'],
    shortLabel: 'Mon–Thu',
    compactLabel: 'Mon-Thu',
    longLabel: 'Monday - Thursday',
    opens: '11:00',
    closes: '00:00',
  },
  {
    days: ['Friday', 'Saturday'],
    shortLabel: 'Fri–Sat',
    compactLabel: 'Fri-Sat',
    longLabel: 'Friday - Saturday',
    opens: '11:00',
    closes: '01:00',
  },
  {
    days: ['Sunday'],
    shortLabel: 'Sun',
    compactLabel: 'Sun',
    longLabel: 'Sunday',
    opens: '11:00',
    closes: '23:00',
  },
];

/** 24-hour HH:MM to a short label. 00:00 is 12am and 23:00 is 11pm. */
export function formatHoursClock(hhmm: string): string {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!match) throw new Error(`Invalid hours time: ${hhmm}`);
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) throw new Error(`Invalid hours time: ${hhmm}`);
  let display = hours % 12;
  if (display === 0) display = 12;
  const suffix = hours < 12 ? 'am' : 'pm';
  const minuteText = minutes === 0 ? '' : `:${String(minutes).padStart(2, '0')}`;
  return `${display}${minuteText}${suffix}`;
}

function range(period: HoursPeriod, separator: string): string {
  return `${formatHoursClock(period.opens)}${separator}${formatHoursClock(period.closes)}`;
}

/** Header utility bar. Example: "Mon-Thu 11am-12am · Fri-Sat 11am-1am · Sun 11am-11pm". */
export function headerHoursLine(): string {
  return BUSINESS_HOURS.map((period) => `${period.compactLabel} ${range(period, '-')}`).join(' · ');
}

/** Footer lines. Example: "Mon–Thu: 11am – 12am". */
export function footerHoursLines(): string[] {
  return BUSINESS_HOURS.map((period) => `${period.shortLabel}: ${range(period, ' – ')}`);
}

/** One line used on the Christmas page. */
export function shortHoursLine(): string {
  return BUSINESS_HOURS.map((period) => `${period.shortLabel} ${range(period, '–')}`).join(' · ');
}

export function contactHoursLines(): { label: string; hours: string }[] {
  return BUSINESS_HOURS.map((period) => ({
    label: period.longLabel,
    hours: range(period, ' - '),
  }));
}

/** schema.org OpeningHoursSpecification. Sunday is a string; the other groups are arrays. */
export function openingHoursSpecification() {
  return BUSINESS_HOURS.map((period) => ({
    '@type': 'OpeningHoursSpecification',
    dayOfWeek: period.days.length === 1 ? period.days[0] : period.days,
    opens: period.opens,
    closes: period.closes,
  }));
}
