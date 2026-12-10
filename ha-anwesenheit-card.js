/**
 * Anwesenheit — who was home on which day.
 * One module, no runtime dependencies. Home Assistant loads it as a dashboard resource.
 * Helpers are exported for tests.
 *
 * History comes from the recorder websocket
 * `history/history_during_period` (minimal_response + no_attributes):
 * each row is `{ s, lu, lc? }` with `lu`/`lc` in epoch seconds,
 * or the long form `{ state, last_changed, last_updated }`.
 * Only the state `home` counts as present.
 */

export const DEFAULT_GAP_MINUTES = 15;
export const MAX_RANGE_DAYS = 31;
/** Days before the first shown day. The recorder stamps its start-time row on the query start; one day is not enough for a stay longer than 24 h. */
const HISTORY_LEAD_DAYS = 2;
const HOME = "home";
const UNSURE = new Set(["unknown", "unavailable"]);

const Root = globalThis.HTMLElement ?? class {};

const fmtCache = new Map();

function formatter(timeZone, options) {
  const key = timeZone + JSON.stringify(options);
  let fmt = fmtCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("de-DE", { timeZone, ...options });
    fmtCache.set(key, fmt);
  }
  return fmt;
}

function partsFormatter(timeZone) {
  return formatter(timeZone, {
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** Wall-clock parts of an instant in `timeZone`. */
export function zonedParts(ms, timeZone) {
  const bag = { year: "0", month: "1", day: "1", hour: "0", minute: "0", second: "0" };
  for (const part of partsFormatter(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== "literal") bag[part.type] = part.value;
  }
  let y = Number(bag.year);
  let m = Number(bag.month);
  let d = Number(bag.day);
  let hh = Number(bag.hour);
  // Some ICU builds report midnight as hour 24 on the day that just ended.
  if (hh === 24) {
    const next = shiftDate({ y, m, d }, 1);
    y = next.y;
    m = next.m;
    d = next.d;
    hh = 0;
  }
  return { y, m, d, hh, mm: Number(bag.minute), ss: Number(bag.second) };
}

function offsetMs(ms, timeZone) {
  const p = zonedParts(ms, timeZone);
  return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - ms;
}

/** UTC epoch ms of a wall-clock time in `timeZone`. */
export function zonedTimeToUtc(y, m, d, hh, mm, ss, timeZone) {
  const desired = Date.UTC(y, m - 1, d, hh, mm, ss);
  let utc = desired - offsetMs(desired, timeZone);
  const adjusted = desired - offsetMs(utc, timeZone);
  if (adjusted !== utc) utc = desired - offsetMs(adjusted, timeZone);
  return utc;
}

export function shiftDate(date, days) {
  const dt = new Date(Date.UTC(date.y, date.m - 1, date.d + days));
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

export function compareDate(a, b) {
  if (a.y !== b.y) return a.y - b.y;
  if (a.m !== b.m) return a.m - b.m;
  return a.d - b.d;
}

export function dateKey(date) {
  const p = (n) => String(n).padStart(2, "0");
  return `${date.y}-${p(date.m)}-${p(date.d)}`;
}

export function parseDateKey(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
  if (!match) return null;
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

export function calendarInZone(ms, timeZone) {
  const p = zonedParts(ms, timeZone);
  return { y: p.y, m: p.m, d: p.d };
}

export function inclusiveDays(start, end) {
  const ms = Date.UTC(end.y, end.m - 1, end.d) - Date.UTC(start.y, start.m - 1, start.d);
  return Math.round(ms / 86400000) + 1;
}

export function eachDate(start, end) {
  const out = [];
  let cur = start;
  while (compareDate(cur, end) <= 0 && out.length <= MAX_RANGE_DAYS + 1) {
    out.push(cur);
    cur = shiftDate(cur, 1);
  }
  return out;
}

/** Local midnight → next local midnight. A DST day is 23 h or 25 h. */
export function dayBounds(date, timeZone) {
  const next = shiftDate(date, 1);
  return {
    start: zonedTimeToUtc(date.y, date.m, date.d, 0, 0, 0, timeZone),
    end: zonedTimeToUtc(next.y, next.m, next.d, 0, 0, 0, timeZone),
  };
}

/** Query start: before the first shown midnight, so a synthetic start row is not that midnight. */
export function historyQueryStart(startDate, timeZone) {
  return dayBounds(shiftDate(startDate, -HISTORY_LEAD_DAYS), timeZone).start;
}

/** Keep a range inside today and at most `maxDays` long. */
export function clampRange(start, end, today, maxDays = MAX_RANGE_DAYS) {
  let rangeStart = compareDate(start, today) > 0 ? today : start;
  let rangeEnd = compareDate(end, today) > 0 ? today : end;
  if (compareDate(rangeStart, rangeEnd) > 0) rangeStart = rangeEnd;
  let clamped = false;
  if (inclusiveDays(rangeStart, rangeEnd) > maxDays) {
    rangeStart = shiftDate(rangeEnd, -(maxDays - 1));
    clamped = true;
  }
  return { start: rangeStart, end: rangeEnd, clamped };
}

export function formatClock(ms, timeZone, dayEnd) {
  if (dayEnd != null && ms === dayEnd) return "24:00";
  return formatter(timeZone, { hour: "2-digit", minute: "2-digit" }).format(ms);
}

export function formatLongDay(ms, timeZone) {
  return formatter(timeZone, { weekday: "long", day: "numeric", month: "long" }).format(ms);
}

/** Compact row label, e.g. "Mi 9." */
export function formatDayChip(ms, timeZone) {
  const weekday = formatter(timeZone, { weekday: "short" }).format(ms).replaceAll(".", "");
  return `${weekday} ${zonedParts(ms, timeZone).d}.`;
}

export function formatRangeLabel(startMs, endMs, timeZone, now = Date.now()) {
  const last = endMs - 1;
  const a = zonedParts(startMs, timeZone);
  const b = zonedParts(last, timeZone);
  const todayYear = zonedParts(now, timeZone).y;
  if (a.y === b.y && a.m === b.m && a.d === b.d) return formatLongDay(startMs, timeZone);
  if (a.y === b.y && a.m === b.m) {
    const month = formatter(timeZone, { month: "long" }).format(last);
    return a.y === todayYear ? `${a.d}.–${b.d}. ${month}` : `${a.d}.–${b.d}. ${month} ${a.y}`;
  }
  const withYear = a.y !== todayYear || b.y !== todayYear;
  const short = (ms) => formatter(timeZone, {
    day: "numeric",
    month: "short",
    ...(withYear ? { year: "numeric" } : {}),
  }).format(ms);
  return `${short(startMs)} – ${short(last)}`;
}

function entryTimeMs(entry) {
  const raw = entry.lc ?? entry.last_changed ?? entry.lu ?? entry.last_updated;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (raw == null || raw === "") return null;
  const ms = Date.parse(String(raw));
  return Number.isNaN(ms) ? null : ms;
}

function entryState(entry) {
  const state = entry.s ?? entry.state;
  return state == null ? "" : String(state);
}

function collectPoints(states) {
  const points = [];
  for (const entry of states || []) {
    if (!entry || typeof entry !== "object") continue;
    const t = entryTimeMs(entry);
    const state = entryState(entry);
    if (t == null || state === "") continue;
    points.push({ t, state });
  }
  points.sort((a, b) => a.t - b.t);
  const deduped = [];
  for (const point of points) {
    const last = deduped[deduped.length - 1];
    if (last && last.t === point.t) deduped[deduped.length - 1] = point;
    else deduped.push(point);
  }
  return deduped;
}

/**
 * Home stretches inside [windowStart, windowEnd).
 * `start` may lie before the window when that state was already active.
 * `endIsOpen` means the stay was still open at the end of the window.
 */
export function historyToSegments(states, windowStart, windowEnd) {
  const points = collectPoints(states);
  const segments = [];
  for (let i = 0; i < points.length; i++) {
    if (points[i].state !== HOME) continue;
    // A repeated `home` is the same stay, not a new arrival.
    if (i > 0 && points[i - 1].state === HOME) continue;
    let endAt = i + 1;
    while (endAt < points.length && points[endAt].state === HOME) endAt++;
    const next = points[endAt];
    const rawStart = points[i].t;
    const rawEnd = next ? next.t : windowEnd;
    if (rawEnd <= windowStart || rawStart >= windowEnd) continue;
    segments.push({
      start: rawStart,
      end: Math.min(rawEnd, windowEnd),
      endIsOpen: !next || rawEnd > windowEnd,
    });
  }
  return segments;
}

/**
 * From the first informative state through the end of the window.
 * `unknown` and `unavailable` at the start of the history, including the
 * synthetic row at the query start, do not erase a seed stay.
 */
export function liveCoverage(states, windowStart, windowEnd) {
  const known = collectPoints(states).find((point) => !UNSURE.has(point.state));
  if (!known || known.t >= windowEnd) return null;
  const start = known.t <= windowStart ? windowStart : known.t;
  if (start >= windowEnd) return null;
  return { start, end: windowEnd };
}

export function mergeGaps(segments, gapMinutes) {
  const gapMs = Math.max(0, Number(gapMinutes) || 0) * 60 * 1000;
  const sorted = [...segments].sort((a, b) => a.start - b.start || a.end - b.end);
  const out = [];
  for (const seg of sorted) {
    if (!(seg.end > seg.start)) continue;
    const prev = out[out.length - 1];
    if (prev && seg.start <= prev.end + gapMs) {
      if (seg.end > prev.end) {
        prev.end = seg.end;
        prev.endIsOpen = !!seg.endIsOpen;
      } else if (seg.end === prev.end) {
        prev.endIsOpen = prev.endIsOpen || !!seg.endIsOpen;
      }
      if (seg.start < prev.start) prev.start = seg.start;
    } else {
      out.push({ start: seg.start, end: seg.end, endIsOpen: !!seg.endIsOpen });
    }
  }
  return out;
}

export function parseSeed(seed, entity) {
  const out = [];
  for (const item of seed || []) {
    if (!item || item.entity !== entity) continue;
    const start = Date.parse(item.start);
    const end = Date.parse(item.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    out.push({ start, end, endIsOpen: false });
  }
  return mergeGaps(out, 0);
}

function subtractCoverage(segments, coverage) {
  if (!coverage) return segments.map((seg) => ({ ...seg }));
  const out = [];
  for (const seg of segments) {
    if (seg.end <= coverage.start || seg.start >= coverage.end) {
      out.push({ ...seg });
      continue;
    }
    if (seg.start < coverage.start) {
      out.push({ start: seg.start, end: coverage.start, endIsOpen: false });
    }
    if (seg.end > coverage.end) {
      out.push({ start: coverage.end, end: seg.end, endIsOpen: !!seg.endIsOpen });
    }
  }
  return out;
}

/** Seed fills time the recorder does not cover. Live states win on the covered stretch, including `not_home`. */
export function mergeSeedAndLive(seedSegments, states, windowStart, windowEnd) {
  const live = historyToSegments(states, windowStart, windowEnd);
  const kept = subtractCoverage(seedSegments, liveCoverage(states, windowStart, windowEnd));
  const clipped = [];
  for (const seg of [...kept, ...live]) {
    if (seg.end <= windowStart || seg.start >= windowEnd) continue;
    const end = Math.min(seg.end, windowEnd);
    if (end <= seg.start) continue;
    clipped.push({
      start: seg.start,
      end,
      endIsOpen: !!seg.endIsOpen && seg.end >= windowEnd,
    });
  }
  return mergeGaps(clipped, 0);
}

/**
 * Cut absolute stays onto one local day.
 * `crossesPrev` when the stay began before this midnight, or exactly at the history
 * query start (the recorder's synthetic start-time row). `crossesNext` when it runs past the next midnight.
 * On the current day an open stay ends at `now` (“noch da”) instead of running into the future.
 */
export function clipToDay(segments, dayStart, dayEnd, now, historyStart) {
  const horizon = Math.min(dayEnd, now);
  const out = [];
  for (const seg of segments) {
    if (seg.end <= dayStart || seg.start >= dayEnd || seg.start >= horizon) continue;
    let end = Math.min(seg.end, dayEnd);
    let crossesNext = seg.end > dayEnd || (!!(seg.endIsOpen) && seg.end >= dayEnd);
    let ongoing = false;
    if (now < dayEnd && end > now) {
      end = now;
      ongoing = true;
      crossesNext = false;
    }
    const start = Math.max(seg.start, dayStart);
    if (end <= start) continue;
    out.push({
      start,
      end,
      crossesPrev: seg.start < dayStart || seg.start === historyStart,
      crossesNext,
      ongoing,
    });
  }
  return out;
}

/** Line under the name. A stay from yesterday is „bis …“, one that runs past midnight is „ab …“. */
export function summaryLine(segments, timeZone, dayEnd) {
  if (
    segments.length === 1 &&
    segments[0].crossesPrev &&
    segments[0].crossesNext
  ) {
    return "ganztägig";
  }
  return segments
    .map((seg) => {
      if (seg.crossesPrev && seg.crossesNext) return "ganztägig";
      if (seg.crossesPrev) {
        return `bis ${seg.ongoing ? "jetzt" : formatClock(seg.end, timeZone, dayEnd)}`;
      }
      const start = formatClock(seg.start, timeZone, dayEnd);
      if (seg.ongoing) return `${start}–jetzt`;
      if (seg.crossesNext) return `ab ${start}`;
      return `${start}–${formatClock(seg.end, timeZone, dayEnd)}`;
    })
    .join(" · ");
}

/** Kommen and Gehen on the day they happen. A midnight crossing adds no 00:00 or 24:00 row. */
export function eventsFor(segments, timeZone, dayEnd) {
  const events = [];
  for (const seg of segments) {
    if (!seg.crossesPrev) {
      events.push({ timeLabel: formatClock(seg.start, timeZone, dayEnd), label: "Kommen" });
    }
    if (seg.ongoing) events.push({ timeLabel: "jetzt", label: "noch da" });
    else if (!seg.crossesNext) {
      events.push({ timeLabel: formatClock(seg.end, timeZone, dayEnd), label: "Gehen" });
    }
  }
  return events;
}

export function rangeSummary(present, total) {
  if (present <= 0) return "nicht anwesend";
  if (present === total && total > 1) return "jeden Tag";
  const noun = total === 1 ? "Tag" : "Tagen";
  return `${present} von ${total} ${noun}`;
}

export function normalizeConfig(config) {
  if (!config || !Array.isArray(config.entities)) {
    throw new Error("Bitte „entities“ als Liste angeben.");
  }
  const entities = [];
  for (const item of config.entities) {
    if (typeof item === "string" && item) entities.push({ entity: item, name: "" });
    else if (item && typeof item.entity === "string" && item.entity) {
      entities.push({
        entity: item.entity,
        name: typeof item.name === "string" ? item.name : "",
      });
    }
  }
  let gap = config.merge_gaps_minutes;
  if (gap == null || gap === "") gap = DEFAULT_GAP_MINUTES;
  else {
    gap = Number(gap);
    if (!Number.isFinite(gap) || gap < 0) gap = DEFAULT_GAP_MINUTES;
  }
  return {
    title: typeof config.title === "string" && config.title.trim() ? config.title.trim() : "Anwesenheit",
    entities,
    gap,
    seed: Array.isArray(config.seed) ? config.seed : [],
  };
}

/**
 * People present on at least one day of the inclusive range.
 * Absent people are left out. In a multi-day range, days without presence stay
 * in the row so the bars line up.
 */
export function buildPeriod({ entities, history, seed, timeZone, startDate, endDate, now, gapMinutes, names, historyStart }) {
  const days = eachDate(startDate, endDate).map((date) => ({ date, ...dayBounds(date, timeZone) }));
  const windowStart = days[0].start;
  const windowEnd = days[days.length - 1].end;
  const queryStart = historyStart ?? windowStart;
  const people = [];
  for (const ent of entities) {
    const segments = mergeGaps(
      mergeSeedAndLive(parseSeed(seed, ent.entity), history?.[ent.entity], windowStart, windowEnd),
      gapMinutes,
    );
    const dayViews = days.map((day) => {
      const clipped = clipToDay(segments, day.start, day.end, now, queryStart);
      const present = clipped.length > 0;
      return {
        ...day,
        present,
        segments: clipped,
        events: present ? eventsFor(clipped, timeZone, day.end) : [],
        summary: present ? summaryLine(clipped, timeZone, day.end) : "",
      };
    });
    const presentDays = dayViews.filter((day) => day.present);
    if (!presentDays.length) continue;
    const name = ent.name || names?.[ent.entity] || ent.entity;
    people.push({
      entity: ent.entity,
      name,
      days: dayViews,
      presentDays: presentDays.length,
      summary: days.length === 1 ? presentDays[0].summary : rangeSummary(presentDays.length, days.length),
    });
  }
  return { timeZone, startDate, endDate, days, windowStart, windowEnd, people };
}

/** Payload for `hass.callWS`. The card passes a start two local days before the first shown day. */
export function historyQuery(entityIds, startMs, endMs) {
  return {
    type: "history/history_during_period",
    start_time: new Date(startMs).toISOString(),
    end_time: new Date(endMs).toISOString(),
    entity_ids: [...entityIds],
    minimal_response: true,
    no_attributes: true,
    significant_changes_only: true,
    include_start_time_state: true,
  };
}

function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

const ICON_PREV = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M14.5 5.5 8 12l6.5 6.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_NEXT = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M9.5 5.5 16 12l-6.5 6.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const CSS = `
:host {
  display: block;
  color: var(--primary-text-color);
  font-family: var(--ha-font-family, var(--primary-font-family, system-ui, -apple-system, "Segoe UI", sans-serif));
  font-size: 14px;
  line-height: 1.4;
  -webkit-font-smoothing: antialiased;
}
* { box-sizing: border-box; }
ha-card { display: block; color: inherit; }
button {
  font: inherit;
  color: inherit;
  background: none;
  border: 0;
  padding: 0;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}
button:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
}
button:disabled { opacity: 0.35; cursor: default; }
.top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 16px 0;
}
.title {
  margin: 0;
  font-size: var(--ha-card-header-font-size, 20px);
  font-weight: var(--ha-card-header-font-weight, 500);
  letter-spacing: -0.012em;
  line-height: 1.25;
}
.chip {
  flex: none;
  min-height: 36px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid var(--divider-color);
  font-size: 14px;
}
.chip[aria-pressed="true"] {
  background: color-mix(in srgb, var(--primary-color) 18%, transparent);
  border-color: transparent;
  color: var(--primary-color);
}
.nav {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) 44px;
  align-items: center;
  padding: 4px 8px 0;
}
.icon {
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border-radius: 22px;
  color: var(--primary-color);
}
.icon:active:not(:disabled) {
  background: color-mix(in srgb, var(--primary-color) 14%, transparent);
}
.datehit {
  position: relative;
  justify-self: center;
  max-width: 100%;
  min-height: 36px;
  display: inline-flex;
  align-items: center;
  padding: 6px 12px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--primary-text-color) 6%, transparent);
  font-size: 15px;
}
.datehit input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  border: 0;
  cursor: pointer;
  font-size: 16px;
}
.datelabel {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.range {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  padding: 8px 16px 0;
}
.field { min-width: 0; }
.field span {
  display: block;
  margin-bottom: 4px;
  color: var(--secondary-text-color);
  font-size: 12px;
}
input[type="date"] {
  display: block;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  min-height: 40px;
  padding: 8px;
  border-radius: 8px;
  border: 1px solid var(--divider-color);
  background: color-mix(in srgb, var(--primary-text-color) 5%, transparent);
  color: var(--primary-text-color);
  font: inherit;
  font-size: 16px;
}
.note, .warn, .status {
  margin: 10px 16px 0;
  font-size: 13px;
}
.note, .status { color: var(--secondary-text-color); }
.warn {
  padding: 8px 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--error-color, #db4437) 16%, transparent);
}
.people { margin-top: 8px; padding-bottom: 8px; }
.who + .who { border-top: 1px solid var(--divider-color); }
.person {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  text-align: left;
}
.who-text { flex: 1; min-width: 0; }
@media (hover: hover) {
  .person:hover { background: color-mix(in srgb, var(--primary-text-color) 4%, transparent); }
}
.person:active { background: color-mix(in srgb, var(--primary-text-color) 6%, transparent); }
.name {
  display: block;
  font-size: 16px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.summary {
  display: block;
  color: var(--secondary-text-color);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.chev {
  flex: none;
  display: grid;
  place-items: center;
  color: var(--secondary-text-color);
}
.chev svg { width: 18px; height: 18px; display: block; }
.person[aria-expanded="true"] .chev { transform: rotate(90deg); }
.detail { padding: 0 16px 12px; }
.track {
  position: relative;
  height: 16px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--primary-text-color) 12%, transparent);
  overflow: hidden;
}
.track.compact { height: 8px; border-radius: 4px; }
.seg {
  position: absolute;
  top: 0;
  bottom: 0;
  min-width: 2px;
  background: var(--primary-color);
}
.now {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  margin-left: -1px;
  background: var(--primary-text-color);
  opacity: 0.85;
}
.scale {
  display: flex;
  justify-content: space-between;
  margin-top: 4px;
  color: var(--secondary-text-color);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.dayrow {
  display: grid;
  grid-template-columns: 4.6rem minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}
.daylab {
  color: var(--secondary-text-color);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.events {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
}
.events li {
  display: grid;
  grid-template-columns: 4.2rem minmax(0, 1fr);
  gap: 6px;
  align-items: baseline;
  padding: 3px 0;
  font-variant-numeric: tabular-nums;
}
.dayblock .events { margin-top: 4px; }
.what { color: var(--secondary-text-color); }
.empty { margin: 4px 0 8px; padding: 8px 16px 12px; color: var(--secondary-text-color); }
`;

function barHtml(segments, day, now, { compact, scale, label }) {
  const span = day.end - day.start;
  const pieces = segments.map((seg) => {
    const left = ((seg.start - day.start) / span) * 100;
    const width = ((seg.end - seg.start) / span) * 100;
    return `<i class="seg" style="left:${left}%;width:${Math.max(width, 0)}%"></i>`;
  });
  if (now >= day.start && now < day.end) {
    const left = ((now - day.start) / span) * 100;
    pieces.push(`<i class="now" style="left:${left}%"></i>`);
  }
  const scaleHtml = scale
    ? `<div class="scale"><span>0</span><span>6</span><span>12</span><span>18</span><span>24</span></div>`
    : "";
  return `<div class="track${compact ? " compact" : ""}" role="img" aria-label="${esc(label)}">${pieces.join("")}</div>${scaleHtml}`;
}

function eventsHtml(events) {
  if (!events.length) return "";
  const items = events
    .map((event) => `<li><span class="when">${esc(event.timeLabel)}</span><span class="what">${esc(event.label)}</span></li>`)
    .join("");
  return `<ul class="events">${items}</ul>`;
}

function personHtml(person, { ranged, open, now, timeZone }) {
  const expanded = open.has(person.entity);
  let detail = "";
  if (ranged) {
    detail = person.days
      .map((day) => {
        const label = day.present ? day.summary : "nicht anwesend";
        const events = expanded && day.present ? eventsHtml(day.events) : "";
        return `<div class="dayblock">
          <div class="dayrow">
            <span class="daylab">${esc(formatDayChip(day.start, timeZone))}</span>
            ${barHtml(day.segments, day, now, { compact: true, scale: false, label })}
          </div>
          ${events}
        </div>`;
      })
      .join("");
  } else if (expanded && person.days[0]) {
    const day = person.days[0];
    detail = `${barHtml(day.segments, day, now, { compact: false, scale: true, label: day.summary })}${eventsHtml(day.events)}`;
  }
  return `<section class="who">
    <button class="person" type="button" data-action="toggle" data-entity="${esc(person.entity)}" aria-expanded="${expanded ? "true" : "false"}">
      <span class="who-text">
        <span class="name">${esc(person.name)}</span>
        <span class="summary">${esc(person.summary)}</span>
      </span>
      <span class="chev" aria-hidden="true">${ICON_NEXT}</span>
    </button>
    ${detail ? `<div class="detail">${detail}</div>` : ""}
  </section>`;
}

class AnwesenheitCard extends Root {
  static getStubConfig(hass) {
    const states = hass?.states || {};
    const person = Object.keys(states).find((id) => id.startsWith("person."));
    return {
      title: "Anwesenheit",
      entities: person ? [{ entity: person }] : [],
      merge_gaps_minutes: DEFAULT_GAP_MINUTES,
    };
  }

  constructor() {
    super();
    this._config = null;
    this._hass = null;
    this._tz = "Europe/Berlin";
    this._date = null;
    this._rangeStart = null;
    this._rangeEnd = null;
    this._ranged = false;
    this._clamped = false;
    this._open = new Set();
    this._history = null;
    this._historyKey = "";
    this._loading = false;
    this._error = null;
    this._req = 0;
    this._ready = false;
    this._sig = "";
    if (typeof this.attachShadow === "function") {
      this.attachShadow({ mode: "open" });
      this.shadowRoot.innerHTML = `<style>${CSS}</style><ha-card></ha-card>`;
      this.shadowRoot.addEventListener("click", (event) => this._onClick(event));
      this.shadowRoot.addEventListener("change", (event) => this._onChange(event));
    }
  }

  connectedCallback() {
    this._timer = setInterval(() => {
      if (!this._showsToday() || !this._history) return;
      if (this.shadowRoot?.activeElement) return;
      this._render();
    }, 60000);
  }

  disconnectedCallback() {
    clearInterval(this._timer);
    clearTimeout(this._reload);
  }

  setConfig(config) {
    const next = normalizeConfig(config);
    const prev = this._config;
    this._config = next;
    const changed = !prev
      || prev.gap !== next.gap
      || JSON.stringify(prev.entities) !== JSON.stringify(next.entities)
      || JSON.stringify(prev.seed) !== JSON.stringify(next.seed);
    if (changed) this._historyKey = "";
    this._render();
    if (changed && this._hass) this._load();
  }

  set hass(hass) {
    this._hass = hass;
    const tz = hass?.config?.time_zone || "Europe/Berlin";
    if (!this._ready) {
      this._ready = true;
      this._tz = tz;
      this._date = calendarInZone(Date.now(), tz);
      this._rangeEnd = this._date;
      this._rangeStart = shiftDate(this._date, -6);
      this._sig = this._entitySig();
      this._render();
      this._load();
      return;
    }
    if (tz !== this._tz) {
      this._tz = tz;
      this._historyKey = "";
      this._render();
      this._load();
      return;
    }
    const sig = this._entitySig();
    if (sig !== this._sig) {
      this._sig = sig;
      if (this._showsToday()) this._loadSoon();
    }
  }

  get hass() {
    return this._hass;
  }

  getCardSize() {
    const rows = this._config?.entities?.length || 1;
    return 2 + Math.min(rows, 6);
  }

  _entitySig() {
    const states = this._hass?.states || {};
    return (this._config?.entities || [])
      .map((ent) => `${ent.entity}:${states[ent.entity]?.last_changed || ""}`)
      .join("|");
  }

  _showsToday() {
    if (!this._date) return false;
    const today = calendarInZone(Date.now(), this._tz);
    if (!this._ranged) return compareDate(this._date, today) === 0;
    return compareDate(this._rangeStart, today) <= 0 && compareDate(today, this._rangeEnd) <= 0;
  }

  _commitDates() {
    const today = calendarInZone(Date.now(), this._tz);
    this._date = this._date && compareDate(this._date, today) <= 0 ? this._date : today;
    const range = clampRange(this._rangeStart || this._date, this._rangeEnd || this._date, today);
    this._rangeStart = range.start;
    this._rangeEnd = range.end;
    this._clamped = range.clamped;
  }

  _shift(dir) {
    const today = calendarInZone(Date.now(), this._tz);
    if (this._ranged) {
      const end = shiftDate(this._rangeEnd, dir);
      if (dir > 0 && compareDate(end, today) > 0) return;
      this._rangeStart = shiftDate(this._rangeStart, dir);
      this._rangeEnd = end;
    } else {
      const next = shiftDate(this._date, dir);
      if (dir > 0 && compareDate(next, today) > 0) return;
      this._date = next;
    }
    this._commitDates();
    this._render();
    this._load();
  }

  _onClick(event) {
    const btn = event.target.closest("[data-action]");
    if (!btn || btn.disabled) return;
    const action = btn.dataset.action;
    if (action === "prev") this._shift(-1);
    else if (action === "next") this._shift(1);
    else if (action === "range") {
      this._ranged = !this._ranged;
      if (this._ranged && compareDate(this._rangeStart, this._rangeEnd) === 0) {
        this._rangeEnd = this._date;
        this._rangeStart = shiftDate(this._date, -6);
      }
      if (!this._ranged) this._date = this._rangeEnd;
      this._commitDates();
      this._render();
      this._load();
    } else if (action === "toggle") {
      const id = btn.dataset.entity;
      if (this._open.has(id)) this._open.delete(id);
      else this._open.add(id);
      this._render();
    }
  }

  _onChange(event) {
    const input = event.target;
    if (!input || input.tagName !== "INPUT") return;
    const date = parseDateKey(input.value);
    if (!date) return;
    if (input.dataset.field === "day") this._date = date;
    if (input.dataset.field === "start") this._rangeStart = date;
    if (input.dataset.field === "end") this._rangeEnd = date;
    this._commitDates();
    this._render();
    this._load();
  }

  _loadSoon() {
    clearTimeout(this._reload);
    this._reload = setTimeout(() => this._load({ refresh: true }), 1500);
  }

  async _load({ refresh = false } = {}) {
    const hass = this._hass;
    const cfg = this._config;
    if (!hass || !cfg || !this._date) return;
    if (!cfg.entities.length) {
      this._history = {};
      this._error = null;
      this._loading = false;
      this._render();
      return;
    }
    this._commitDates();
    const startDate = this._ranged ? this._rangeStart : this._date;
    const endDate = this._ranged ? this._rangeEnd : this._date;
    const windowStart = historyQueryStart(startDate, this._tz);
    const windowEnd = dayBounds(endDate, this._tz).end;
    const ids = cfg.entities.map((ent) => ent.entity);
    const key = `${this._tz}|${windowStart}|${windowEnd}|${ids.join(",")}`;
    if (!refresh && this._history && this._historyKey === key) return;
    const requestId = ++this._req;
    const sameWindow = this._historyKey === key;
    this._loading = !sameWindow;
    if (!sameWindow) this._history = null;
    this._render();
    let failed = null;
    let history = {};
    try {
      if (typeof hass.callWS !== "function") throw new Error("callWS fehlt");
      const result = await hass.callWS(historyQuery(ids, windowStart, windowEnd));
      history = result && typeof result === "object" && !Array.isArray(result) ? result : {};
    } catch (err) {
      failed = err;
      history = {};
    }
    if (requestId !== this._req) return;
    this._history = history;
    this._historyKey = key;
    this._error = failed;
    this._loading = false;
    this._sig = this._entitySig();
    this._render();
  }

  _names() {
    const states = this._hass?.states || {};
    const names = {};
    for (const ent of this._config?.entities || []) {
      names[ent.entity] = ent.name || states[ent.entity]?.attributes?.friendly_name || ent.entity;
    }
    return names;
  }

  _model() {
    if (!this._config || !this._history || !this._date) return null;
    const startDate = this._ranged ? this._rangeStart : this._date;
    const endDate = this._ranged ? this._rangeEnd : this._date;
    return buildPeriod({
      entities: this._config.entities.map((ent) => ({ ...ent, name: this._names()[ent.entity] })),
      history: this._history,
      seed: this._config.seed,
      timeZone: this._tz,
      startDate,
      endDate,
      now: Date.now(),
      gapMinutes: this._config.gap,
      names: this._names(),
      historyStart: historyQueryStart(startDate, this._tz),
    });
  }

  _render() {
    const root = this.shadowRoot?.querySelector("ha-card");
    if (!root || !this._config) return;
    const today = this._date ? calendarInZone(Date.now(), this._tz) : null;
    const atEnd = today && (this._ranged
      ? compareDate(this._rangeEnd, today) >= 0
      : compareDate(this._date, today) >= 0);
    const model = this._history ? this._model() : null;
    const labelMs = model
      ? model.days[0].start
      : this._date
        ? dayBounds(this._ranged ? this._rangeStart : this._date, this._tz).start
        : Date.now();
    const heading = this._ranged
      ? formatRangeLabel(
          model ? model.windowStart : dayBounds(this._rangeStart, this._tz).start,
          model ? model.windowEnd : dayBounds(this._rangeEnd, this._tz).end,
          this._tz,
        )
      : formatLongDay(labelMs, this._tz);
    const dayValue = this._date ? dateKey(this._date) : "";
    const max = today ? dateKey(today) : "";
    const people = model
      ? model.people.map((person) => personHtml(person, {
          ranged: this._ranged,
          open: this._open,
          now: Date.now(),
          timeZone: this._tz,
        })).join("")
      : "";
    const body = !this._config.entities.length
      ? `<p class="empty">Keine Personen konfiguriert.</p>`
      : this._loading && !model
        ? `<p class="status">Laden…</p>`
        : model && !model.people.length
          ? `<p class="empty">Niemand anwesend.</p>`
          : `<div class="people">${people}</div>`;
    const warn = this._error
      ? `<p class="warn">Verlauf konnte nicht geladen werden.</p>`
      : "";
    const note = this._ranged && this._clamped
      ? `<p class="note">Es werden höchstens ${MAX_RANGE_DAYS} Tage gezeigt.</p>`
      : "";
    const rangeFields = this._ranged
      ? `<div class="range">
          <label class="field"><span>Von</span><input type="date" data-field="start" max="${max}" value="${dateKey(this._rangeStart)}"></label>
          <label class="field"><span>Bis</span><input type="date" data-field="end" max="${max}" value="${dateKey(this._rangeEnd)}"></label>
        </div>`
      : "";
    const dateControl = this._ranged
      ? `<div class="datehit"><span class="datelabel">${esc(heading)}</span></div>`
      : `<div class="datehit">
          <span class="datelabel">${esc(heading)}</span>
          <input type="date" data-field="day" max="${max}" value="${dayValue}" aria-label="Tag wählen">
        </div>`;
    root.innerHTML = `
      <div class="top">
        <h2 class="title">${esc(this._config.title)}</h2>
        <button class="chip" type="button" data-action="range" aria-pressed="${this._ranged ? "true" : "false"}">Zeitraum</button>
      </div>
      <div class="nav">
        <button class="icon" type="button" data-action="prev" aria-label="${this._ranged ? "Vorheriger Zeitraum" : "Vorheriger Tag"}">${ICON_PREV}</button>
        ${dateControl}
        <button class="icon" type="button" data-action="next" aria-label="${this._ranged ? "Nächster Zeitraum" : "Nächster Tag"}" ${atEnd ? "disabled" : ""}>${ICON_NEXT}</button>
      </div>
      ${rangeFields}
      ${note}
      ${warn}
      ${body}
    `;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("anwesenheit-card")) {
  customElements.define("anwesenheit-card", AnwesenheitCard);
}

if (typeof window !== "undefined") {
  window.customCards = window.customCards || [];
  if (!window.customCards.some((card) => card.type === "anwesenheit-card")) {
    window.customCards.push({
      type: "anwesenheit-card",
      name: "Anwesenheit",
      description: "Wer war an welchem Tag zu Hause, und wann.",
    });
  }
}
