/**
 * Made-up presence for the demo and the render test.
 * Nobody in here is a real person.
 */
import { calendarInZone, shiftDate, zonedTimeToUtc } from "../ha-anwesenheit-card.js";

export const TIME_ZONE = "Europe/Berlin";
/** Wednesday 9 Dec 2026, 18:40 in Berlin. The demo freezes the clock here. */
export const SAMPLE_NOW = Date.parse("2026-12-09T18:40:00+01:00");

export const SAMPLE_CONFIG = {
  title: "Anwesenheit",
  entities: [
    { entity: "person.mira", name: "Mira" },
    { entity: "device_tracker.telefon_von_leo", name: "Leo" },
    { entity: "person.noa", name: "Noa" },
  ],
  merge_gaps_minutes: 15,
  seed: [
    {
      entity: "person.mira",
      start: "2024-03-02T18:10:00+01:00",
      end: "2024-03-03T07:45:00+01:00",
    },
  ],
};

function at(date, hh, mm) {
  return zonedTimeToUtc(date.y, date.m, date.d, hh, mm, 0, TIME_ZONE);
}

function point(date, hh, mm, state) {
  return { s: state, lu: at(date, hh, mm) / 1000 };
}

/** Recorder-style history for the three days ending on the sample day. */
export function sampleHistory(now = SAMPLE_NOW, timeZone = TIME_ZONE) {
  const today = calendarInZone(now, timeZone);
  const yesterday = shiftDate(today, -1);
  const before = shiftDate(today, -2);
  return {
    "person.mira": [
      point(before, 19, 0, "home"),
      point(before, 23, 10, "not_home"),
      point(today, 17, 50, "home"),
    ],
    "device_tracker.telefon_von_leo": [
      point(before, 8, 0, "home"),
      point(before, 17, 0, "not_home"),
      point(yesterday, 10, 0, "home"),
      point(yesterday, 14, 30, "not_home"),
      point(yesterday, 22, 40, "home"),
      point(today, 1, 5, "not_home"),
      point(today, 7, 48, "home"),
      point(today, 9, 2, "not_home"),
      point(today, 9, 14, "home"),
      point(today, 12, 20, "not_home"),
      point(today, 15, 5, "home"),
      point(today, 16, 40, "not_home"),
    ],
    "person.noa": [
      point(before, 8, 0, "not_home"),
      point(yesterday, 12, 0, "home"),
      point(yesterday, 20, 15, "not_home"),
      point(today, 8, 0, "arbeit"),
    ],
  };
}

/**
 * Same slice `history/history_during_period` returns with
 * include_start_time_state: the last state before the window, then changes inside it.
 * `endMs` is exclusive.
 */
export function historyDuringPeriod(all, startMs, endMs) {
  const out = {};
  for (const [id, states] of Object.entries(all || {})) {
    const sorted = [...states].sort((a, b) => a.lu - b.lu);
    let prior = null;
    const rows = [];
    for (const row of sorted) {
      const ms = row.lu * 1000;
      if (ms < startMs) prior = row;
      else if (ms < endMs) rows.push(row);
    }
    if (prior) rows.unshift(prior);
    if (rows.length) out[id] = rows.map(({ s, lu }) => ({ s, lu }));
  }
  return out;
}
