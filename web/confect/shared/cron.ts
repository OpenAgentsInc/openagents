/**
 * Zero-dependency 5-field cron parser, timezone-aware next-run calculator,
 * and natural-language schedule parser.
 *
 * Pure ES2022 + Intl.DateTimeFormat — safe in Node, browsers, Edge, and Convex V8 isolates.
 * Keep byte-for-byte aligned with `src/shared/cron-schedule.ts`.
 */

export interface ParsedCron {
  readonly expression: string;
  readonly minutes: ReadonlyArray<number>;
  readonly hours: ReadonlyArray<number>;
  readonly daysOfMonth: ReadonlyArray<number>;
  readonly months: ReadonlyArray<number>;
  readonly daysOfWeek: ReadonlyArray<number>;
  readonly dayOfMonthWildcard: boolean;
  readonly dayOfWeekWildcard: boolean;
}

export type CronValidationResult =
  | { readonly ok: true; readonly fields: ParsedCron }
  | { readonly ok: false; readonly error: string };

export interface InferredCronSchedule {
  readonly cronExpression: string;
  readonly scheduleLabel: string;
}

interface FieldConfig {
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly maxWildcard: number;
  readonly isDow?: boolean;
  readonly names?: Readonly<Record<string, number>>;
}

const MONTH_NAMES: Readonly<Record<string, number>> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

const WEEKDAY_NAMES: Readonly<Record<string, number>> = {
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
};

const MINUTE_FIELD: FieldConfig = {
  name: "minute",
  min: 0,
  max: 59,
  maxWildcard: 59,
};

const HOUR_FIELD: FieldConfig = {
  name: "hour",
  min: 0,
  max: 23,
  maxWildcard: 23,
};

const DOM_FIELD: FieldConfig = {
  name: "dayOfMonth",
  min: 1,
  max: 31,
  maxWildcard: 31,
};

const MONTH_FIELD: FieldConfig = {
  name: "month",
  min: 1,
  max: 12,
  maxWildcard: 12,
  names: MONTH_NAMES,
};

const DOW_FIELD: FieldConfig = {
  name: "dayOfWeek",
  min: 0,
  max: 7,
  maxWildcard: 6,
  isDow: true,
  names: WEEKDAY_NAMES,
};

const parseAtom = (
  token: string,
  config: FieldConfig,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } => {
  if (token.length === 0) {
    return { ok: false, error: `Empty value in ${config.name} field.` };
  }
  const upper = token.toUpperCase();
  if (
    config.names !== undefined &&
    Object.prototype.hasOwnProperty.call(config.names, upper)
  ) {
    return { ok: true, value: config.names[upper]! };
  }
  if (!/^\d+$/.test(token)) {
    return {
      ok: false,
      error: `Invalid token "${token}" in ${config.name} field.`,
    };
  }
  const parsed = Number(token);
  if (!Number.isInteger(parsed) || parsed < config.min || parsed > config.max) {
    return {
      ok: false,
      error: `Value ${token} out of range (${config.min}-${config.max}) in ${config.name} field.`,
    };
  }
  return { ok: true, value: parsed };
};

const parseField = (
  raw: string,
  config: FieldConfig,
):
  | { readonly ok: true; readonly values: ReadonlyArray<number> }
  | { readonly ok: false; readonly error: string } => {
  if (raw.length === 0) {
    return { ok: false, error: `Missing ${config.name} field.` };
  }
  const values = new Set<number>();
  const listItems = raw.split(",");

  for (const item of listItems) {
    if (item.length === 0) {
      return {
        ok: false,
        error: `Empty list entry in ${config.name} field "${raw}".`,
      };
    }

    const slashParts = item.split("/");
    if (slashParts.length > 2) {
      return {
        ok: false,
        error: `Invalid step expression "${item}" in ${config.name} field.`,
      };
    }

    const base = slashParts[0]!;
    const hasStep = slashParts.length === 2;
    let step = 1;
    if (hasStep) {
      const stepToken = slashParts[1]!;
      if (!/^\d+$/.test(stepToken)) {
        return {
          ok: false,
          error: `Invalid step "${stepToken}" in ${config.name} field.`,
        };
      }
      step = Number(stepToken);
      if (!Number.isInteger(step) || step < 1) {
        return {
          ok: false,
          error: `Step must be >= 1 in ${config.name} field ("${item}").`,
        };
      }
    }

    let rangeStart: number;
    let rangeEnd: number;

    if (base === "*") {
      rangeStart = config.min;
      rangeEnd = config.maxWildcard;
    } else if (base.includes("-")) {
      const dashParts = base.split("-");
      if (
        dashParts.length !== 2 ||
        dashParts[0]!.length === 0 ||
        dashParts[1]!.length === 0
      ) {
        return {
          ok: false,
          error: `Invalid range "${base}" in ${config.name} field.`,
        };
      }
      const startRes = parseAtom(dashParts[0]!, config);
      if (!startRes.ok) return startRes;
      const endRes = parseAtom(dashParts[1]!, config);
      if (!endRes.ok) return endRes;

      rangeStart = startRes.value;
      rangeEnd = endRes.value;

      // Allow named wrap to Sunday as 7 (e.g. MON-SUN, FRI-SUN)
      if (
        config.isDow === true &&
        dashParts[1]!.toUpperCase() === "SUN" &&
        rangeStart > 0
      ) {
        rangeEnd = 7;
      }

      if (rangeStart > rangeEnd) {
        return {
          ok: false,
          error: `Range start ${dashParts[0]} exceeds end ${dashParts[1]} in ${config.name} field.`,
        };
      }
    } else {
      const atomRes = parseAtom(base, config);
      if (!atomRes.ok) return atomRes;
      if (hasStep) {
        rangeStart =
          config.isDow === true && atomRes.value === 7 ? 0 : atomRes.value;
        rangeEnd = config.maxWildcard;
      } else {
        rangeStart = atomRes.value;
        rangeEnd = atomRes.value;
      }
    }

    for (let v = rangeStart; v <= rangeEnd; v += step) {
      const normalized = config.isDow === true && v === 7 ? 0 : v;
      values.add(normalized);
    }
  }

  if (values.size === 0) {
    return { ok: false, error: `No matching values in ${config.name} field.` };
  }

  const sorted = Array.from(values).sort((a, b) => a - b);
  return { ok: true, values: sorted };
};

export const validateCronExpression = (expr: string): CronValidationResult => {
  const trimmed = expr.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "Cron expression cannot be empty." };
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) {
    return {
      ok: false,
      error: `Expected 5 cron fields (minute hour dayOfMonth month dayOfWeek), got ${parts.length}.`,
    };
  }

  const [rawMin, rawHour, rawDom, rawMonth, rawDow] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];

  const minRes = parseField(rawMin, MINUTE_FIELD);
  if (!minRes.ok) return minRes;
  const hourRes = parseField(rawHour, HOUR_FIELD);
  if (!hourRes.ok) return hourRes;
  const domRes = parseField(rawDom, DOM_FIELD);
  if (!domRes.ok) return domRes;
  const monthRes = parseField(rawMonth, MONTH_FIELD);
  if (!monthRes.ok) return monthRes;
  const dowRes = parseField(rawDow, DOW_FIELD);
  if (!dowRes.ok) return dowRes;

  return {
    ok: true,
    fields: {
      expression: parts.join(" "),
      minutes: minRes.values,
      hours: hourRes.values,
      daysOfMonth: domRes.values,
      months: monthRes.values,
      daysOfWeek: dowRes.values,
      dayOfMonthWildcard: rawDom === "*",
      dayOfWeekWildcard: rawDow === "*",
    },
  };
};

// ---- Timezone-aware next-run calculation ----

const MAX_FORMATTER_CACHE = 64;
const formatterCache = new Map<string, Intl.DateTimeFormat>();

const getZonedFormatter = (timezone: string): Intl.DateTimeFormat => {
  const cached = formatterCache.get(timezone);
  if (cached !== undefined) return cached;
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  if (formatterCache.size >= MAX_FORMATTER_CACHE) {
    const oldest = formatterCache.keys().next().value;
    if (oldest !== undefined) formatterCache.delete(oldest);
  }
  formatterCache.set(timezone, fmt);
  return fmt;
};

export const normalizeTimezone = (timezone?: string): string => {
  const trimmed = (timezone ?? "").trim();
  if (trimmed.length === 0) return "UTC";
  if (trimmed === "UTC" || trimmed === "Etc/UTC" || trimmed === "GMT") {
    return "UTC";
  }
  try {
    getZonedFormatter(trimmed);
    return trimmed;
  } catch {
    return "UTC";
  }
};

interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

const getZonedParts = (utcMs: number, timezone: string): ZonedParts => {
  if (timezone === "UTC") {
    const d = new Date(utcMs);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
    };
  }
  const parts = getZonedFormatter(timezone).formatToParts(new Date(utcMs));
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") {
      const h = Number(part.value);
      hour = h === 24 ? 0 : h;
    } else if (part.type === "minute") minute = Number(part.value);
  }
  return { year, month, day, hour, minute };
};

const getTimezoneOffsetMs = (utcMs: number, timezone: string): number => {
  if (timezone === "UTC") return 0;
  const p = getZonedParts(utcMs, timezone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - utcMs;
};

const THREE_HOURS_MS = 3 * 60 * 60 * 1000;

const resolveLocalToUtc = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
  minUtcMs: number,
): number | null => {
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute);
  if (timezone === "UTC") {
    return wallAsUtc >= minUtcMs ? wallAsUtc : null;
  }

  const off0 = getTimezoneOffsetMs(wallAsUtc, timezone);
  const cand0 = wallAsUtc - off0;
  const probes = [cand0 - THREE_HOURS_MS, cand0, cand0 + THREE_HOURS_MS];
  const valid: Array<number> = [];

  for (let i = 0; i < probes.length; i += 1) {
    const off = getTimezoneOffsetMs(probes[i]!, timezone);
    const cand = wallAsUtc - off;
    if (cand < minUtcMs || valid.includes(cand)) continue;
    const p = getZonedParts(cand, timezone);
    if (
      p.year === year &&
      p.month === month &&
      p.day === day &&
      p.hour === hour &&
      p.minute === minute
    ) {
      valid.push(cand);
    }
  }

  if (valid.length === 0) return null;
  valid.sort((a, b) => a - b);
  return valid[0]!;
};

const daysInMonth = (year: number, month: number): number =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

const findAtOrAfter = (
  sorted: ReadonlyArray<number>,
  target: number,
): number | undefined => {
  for (let i = 0; i < sorted.length; i += 1) {
    const v = sorted[i]!;
    if (v >= target) return v;
  }
  return undefined;
};

/**
 * Computes the strictly next UTC epoch millisecond (`> fromMs`, aligned to `:00.000`)
 * matching a 5-field cron expression in the given IANA timezone (falling back to UTC).
 * Returns `null` if the expression is invalid or matches no date (e.g., Feb 31).
 */
export const computeNextCronRunMs = (
  expr: string,
  timezone?: string,
  fromMs?: number,
): number | null => {
  const parsed = validateCronExpression(expr);
  if (!parsed.ok) return null;

  const baseMs = fromMs ?? Date.now();
  if (!Number.isFinite(baseMs)) return null;

  const tz = normalizeTimezone(timezone);
  const minUtcMs = (Math.floor(baseMs / 60_000) + 1) * 60_000;
  const { fields } = parsed;

  const domSet = new Set(fields.daysOfMonth);
  const dowSet = new Set(fields.daysOfWeek);
  const bothDayRestricted =
    !fields.dayOfMonthWildcard && !fields.dayOfWeekWildcard;

  const start = getZonedParts(minUtcMs, tz);
  let year = start.year;
  let month = start.month;
  let day = start.day;
  let hour = start.hour;
  let minute = start.minute;

  // Search up to 8 years to handle leap-day expressions (`0 0 29 2 *`), including across century boundaries.
  const maxYear = year + 8;
  let steps = 0;

  while (year <= maxYear && steps < 10_000) {
    steps += 1;

    // 1. Month
    const nextMonth = findAtOrAfter(fields.months, month);
    if (nextMonth === undefined) {
      year += 1;
      month = fields.months[0]!;
      day = 1;
      hour = fields.hours[0]!;
      minute = fields.minutes[0]!;
      continue;
    }
    if (nextMonth > month) {
      month = nextMonth;
      day = 1;
      hour = fields.hours[0]!;
      minute = fields.minutes[0]!;
      continue;
    }

    // 2. Day of month / day of week
    const maxDay = daysInMonth(year, month);
    if (day > maxDay) {
      month += 1;
      if (month > 12) {
        year += 1;
        month = 1;
      }
      day = 1;
      hour = fields.hours[0]!;
      minute = fields.minutes[0]!;
      continue;
    }

    const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const domMatches = domSet.has(day);
    const dowMatches = dowSet.has(dow);
    const dayMatches = bothDayRestricted
      ? domMatches || dowMatches
      : domMatches && dowMatches;

    if (!dayMatches) {
      day += 1;
      hour = fields.hours[0]!;
      minute = fields.minutes[0]!;
      continue;
    }

    // 3. Hour
    const nextHour = findAtOrAfter(fields.hours, hour);
    if (nextHour === undefined) {
      day += 1;
      hour = fields.hours[0]!;
      minute = fields.minutes[0]!;
      continue;
    }
    if (nextHour > hour) {
      hour = nextHour;
      minute = fields.minutes[0]!;
      continue;
    }

    // 4. Minute
    const nextMinute = findAtOrAfter(fields.minutes, minute);
    if (nextMinute === undefined) {
      hour += 1;
      minute = fields.minutes[0]!;
      if (hour > 23) {
        day += 1;
        hour = fields.hours[0]!;
      }
      continue;
    }
    minute = nextMinute;

    // 5. Resolve wall-clock time to UTC (handles DST gaps & ambiguities)
    const resolved = resolveLocalToUtc(
      year,
      month,
      day,
      hour,
      minute,
      tz,
      minUtcMs,
    );
    if (resolved !== null) {
      return resolved;
    }

    // Nonexistent local minute (spring-forward gap): step past it
    minute += 1;
    if (minute > 59) {
      minute = 0;
      hour += 1;
      if (hour > 23) {
        hour = 0;
        day += 1;
      }
    }
  }

  return null;
};

// ---- Human schedule label parser ----

const DAY_PATTERNS: ReadonlyArray<{
  readonly regex: RegExp;
  readonly cronDow: number;
  readonly pluralLabel: string;
}> = [
  { regex: /\b(?:sunday|sundays|sun)\b/i, cronDow: 0, pluralLabel: "Sundays" },
  { regex: /\b(?:monday|mondays|mon)\b/i, cronDow: 1, pluralLabel: "Mondays" },
  { regex: /\b(?:tuesday|tuesdays|tue|tues)\b/i, cronDow: 2, pluralLabel: "Tuesdays" },
  { regex: /\b(?:wednesday|wednesdays|wed)\b/i, cronDow: 3, pluralLabel: "Wednesdays" },
  { regex: /\b(?:thursday|thursdays|thu|thur|thurs)\b/i, cronDow: 4, pluralLabel: "Thursdays" },
  { regex: /\b(?:friday|fridays|fri)\b/i, cronDow: 5, pluralLabel: "Fridays" },
  { regex: /\b(?:saturday|saturdays|sat)\b/i, cronDow: 6, pluralLabel: "Saturdays" },
];

const formatTime12h = (hour: number, minute: number): string => {
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const suffix = hour >= 12 ? "PM" : "AM";
  return `${h12}:${String(minute).padStart(2, "0")} ${suffix}`;
};

const parseTimeOfDay = (
  text: string,
): { readonly hour: number; readonly minute: number } | null => {
  if (/\bmidnight\b/i.test(text)) {
    return { hour: 0, minute: 0 };
  }
  if (/\bnoon\b/i.test(text)) {
    return { hour: 12, minute: 0 };
  }

  // Explicit am/pm (e.g., "9am", "8:30 AM", "12:15pm")
  const ampmMatch = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (ampmMatch !== null) {
    let h = Number(ampmMatch[1]);
    const m = ampmMatch[2] !== undefined ? Number(ampmMatch[2]) : 0;
    const period = ampmMatch[3]!.toLowerCase();
    if (h >= 1 && h <= 12 && m >= 0 && m <= 59) {
      if (period === "pm" && h < 12) h += 12;
      if (period === "am" && h === 12) h = 0;
      return { hour: h, minute: m };
    }
  }

  // Explicit HH:MM (e.g., "14:30", "09:00")
  const colonMatch = text.match(/\b(\d{1,2}):(\d{2})\b/);
  if (colonMatch !== null) {
    const h = Number(colonMatch[1]);
    const m = Number(colonMatch[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return { hour: h, minute: m };
    }
  }

  // Explicit "at H" without ordinal/unit suffix (e.g., "daily at 9")
  const atHourMatch = text.match(
    /\bat\s+(\d{1,2})\b(?!\s*(?:st|nd|rd|th|min|mins|minute|minutes|hr|hrs|hour|hours|day|days)\b)/i,
  );
  if (atHourMatch !== null) {
    const h = Number(atHourMatch[1]);
    if (h >= 0 && h <= 23) {
      return { hour: h, minute: 0 };
    }
  }

  return null;
};

/**
 * Infers a normalized 5-field cron expression and readable schedule label from
 * natural-language descriptions (e.g. `"every 15 minutes"`, `"weekdays at 9am"`,
 * `"weekly on monday at 8:30am"`, `"daily at 9:00 AM"`).
 */
export const inferCronFromScheduleLabel = (
  label: string,
): InferredCronSchedule => {
  const trimmed = label.trim();
  if (trimmed.length === 0) {
    return { cronExpression: "0 9 * * *", scheduleLabel: "Daily at 9:00 AM" };
  }

  // Raw 5-field cron expression passed directly
  const directCron = validateCronExpression(trimmed);
  if (directCron.ok) {
    return {
      cronExpression: directCron.fields.expression,
      scheduleLabel: directCron.fields.expression,
    };
  }

  // Every minute / every N minutes
  if (/^(?:every\s+minute|every\s+1\s+min(?:ute)?|minutely)$/i.test(trimmed)) {
    return { cronExpression: "* * * * *", scheduleLabel: "Every minute" };
  }
  const everyNMin = trimmed.match(
    /\bevery\s+(\d{1,2})\s*(?:min|mins|minute|minutes)\b/i,
  );
  if (everyNMin !== null) {
    const n = Number(everyNMin[1]);
    if (n === 1) {
      return { cronExpression: "* * * * *", scheduleLabel: "Every minute" };
    }
    if (n >= 2 && n <= 59) {
      return {
        cronExpression: `*/${n} * * * *`,
        scheduleLabel: `Every ${n} minutes`,
      };
    }
  }

  // Every hour / hourly / every N hours
  if (/\b(?:every\s+hour|every\s+1\s+hr|every\s+1\s+hour|hourly)\b/i.test(trimmed)) {
    return { cronExpression: "0 * * * *", scheduleLabel: "Every hour" };
  }
  const everyNHours = trimmed.match(
    /\bevery\s+(\d{1,2})\s*(?:hr|hrs|hour|hours)\b/i,
  );
  if (everyNHours !== null) {
    const n = Number(everyNHours[1]);
    if (n === 1) {
      return { cronExpression: "0 * * * *", scheduleLabel: "Every hour" };
    }
    if (n >= 2 && n <= 23) {
      return {
        cronExpression: `0 */${n} * * *`,
        scheduleLabel: `Every ${n} hours`,
      };
    }
  }

  const parsedTime = parseTimeOfDay(trimmed);
  const defaultHour = /\b(?:nightly|every\s+night)\b/i.test(trimmed)
    ? 22
    : /\bevery\s+evening\b/i.test(trimmed)
      ? 18
      : 9;
  const hour = parsedTime?.hour ?? defaultHour;
  const minute = parsedTime?.minute ?? 0;
  const timeFmt = formatTime12h(hour, minute);

  // Weekdays
  if (/\b(?:weekdays|weekday|mon\s*-\s*fri)\b/i.test(trimmed)) {
    return {
      cronExpression: `${minute} ${hour} * * 1-5`,
      scheduleLabel: `Weekdays at ${timeFmt}`,
    };
  }

  // Weekends
  if (/\b(?:weekends|weekend|sat\s*-\s*sun)\b/i.test(trimmed)) {
    return {
      cronExpression: `${minute} ${hour} * * 0,6`,
      scheduleLabel: `Weekends at ${timeFmt}`,
    };
  }

  // Specific day(s) of week (e.g. "weekly on monday at 8:30am", "every friday at 5pm")
  const matchedDays = DAY_PATTERNS.filter((d) => d.regex.test(trimmed));
  if (matchedDays.length > 0) {
    const dows = matchedDays
      .map((d) => d.cronDow)
      .sort((a, b) => a - b)
      .join(",");
    const dayLabel =
      matchedDays.length === 1
        ? matchedDays[0]!.pluralLabel
        : matchedDays.map((d) => d.pluralLabel).join(", ");
    return {
      cronExpression: `${minute} ${hour} * * ${dows}`,
      scheduleLabel: `${dayLabel} at ${timeFmt}`,
    };
  }

  // Generic weekly
  if (/\b(?:weekly|every\s+week)\b/i.test(trimmed)) {
    return {
      cronExpression: `${minute} ${hour} * * 1`,
      scheduleLabel: `Mondays at ${timeFmt}`,
    };
  }

  // Monthly
  if (/\b(?:monthly|every\s+month|of\s+(?:every|each)\s+month)\b/i.test(trimmed)) {
    const domMatch = trimmed.match(
      /\b(?:day\s+|the\s+)?(\d{1,2})(?:st|nd|rd|th)?\b/i,
    );
    let dom = 1;
    if (domMatch !== null) {
      const candidate = Number(domMatch[1]);
      if (candidate >= 1 && candidate <= 31) {
        dom = candidate;
      }
    }
    return {
      cronExpression: `${minute} ${hour} ${dom} * *`,
      scheduleLabel: `Monthly on day ${dom} at ${timeFmt}`,
    };
  }

  // Daily / morning / evening / nightly / explicit time
  if (
    parsedTime !== null ||
    /\b(?:daily|every\s+day|every\s+morning|every\s+evening|every\s+night|nightly)\b/i.test(
      trimmed,
    )
  ) {
    return {
      cronExpression: `${minute} ${hour} * * *`,
      scheduleLabel: `Daily at ${timeFmt}`,
    };
  }

  return { cronExpression: "0 9 * * *", scheduleLabel: "Daily at 9:00 AM" };
};
