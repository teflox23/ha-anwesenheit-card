import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPeriod,
  clampRange,
  clipToDay,
  dayBounds,
  formatClock,
  historyQuery,
  historyQueryStart,
  historyToSegments,
  mergeGaps,
  mergeSeedAndLive,
  normalizeConfig,
  parseSeed,
} from "../ha-anwesenheit-card.js";
import { SAMPLE_NOW, TIME_ZONE, sampleHistory } from "../demo/fixture.js";

const TZ = "Europe/Berlin";
const DEC9 = { y: 2026, m: 12, d: 9 };
const at = (iso) => Date.parse(iso);

function home(iso, state = "home") {
  return { s: state, lu: at(iso) / 1000 };
}

test("day bounds follow Europe/Berlin, including DST", () => {
  const winter = dayBounds(DEC9, TZ);
  assert.equal(winter.start, at("2026-12-09T00:00:00+01:00"));
  assert.equal(winter.end, at("2026-12-10T00:00:00+01:00"));
  assert.equal(winter.end - winter.start, 24 * 3600 * 1000);

  const spring = dayBounds({ y: 2026, m: 3, d: 29 }, TZ);
  assert.equal(spring.end - spring.start, 23 * 3600 * 1000);

  const autumn = dayBounds({ y: 2026, m: 10, d: 25 }, TZ);
  assert.equal(autumn.end - autumn.start, 25 * 3600 * 1000);
});

test("clocks use the Home Assistant time zone, not UTC", () => {
  const ms = at("2026-12-09T07:35:00+01:00");
  assert.equal(formatClock(ms, TZ), "07:35");
  assert.equal(formatClock(ms, "UTC"), "06:35");
  assert.equal(formatClock(dayBounds(DEC9, TZ).end, TZ, dayBounds(DEC9, TZ).end), "24:00");
});

test("history becomes home segments; zones and gaps in the state stream do not", () => {
  const day = dayBounds(DEC9, TZ);
  const segments = historyToSegments(
    [
      home("2026-12-08T23:10:00+01:00"),
      home("2026-12-09T07:35:00+01:00", "not_home"),
      home("2026-12-09T09:00:00+01:00", "arbeit"),
      home("2026-12-09T17:50:00+01:00"),
      { state: "unknown", last_changed: "2026-12-09T18:10:00+01:00" },
    ],
    day.start,
    day.end,
  );
  assert.equal(segments.length, 2);
  assert.equal(segments[0].start, at("2026-12-08T23:10:00+01:00"));
  assert.equal(segments[0].end, at("2026-12-09T07:35:00+01:00"));
  assert.equal(segments[0].endIsOpen, false);
  assert.equal(segments[1].start, at("2026-12-09T17:50:00+01:00"));
  assert.equal(segments[1].end, at("2026-12-09T18:10:00+01:00"));
});

test("last_changed wins over a later last_updated, and duplicate times keep the last state", () => {
  const day = dayBounds(DEC9, TZ);
  const segments = historyToSegments(
    [
      {
        s: "home",
        lu: at("2026-12-09T10:05:00+01:00") / 1000,
        lc: at("2026-12-09T10:00:00+01:00") / 1000,
      },
      home("2026-12-09T11:00:00+01:00", "not_home"),
      home("2026-12-09T11:00:00+01:00", "home"),
      home("2026-12-09T12:00:00+01:00", "not_home"),
    ],
    day.start,
    day.end,
  );
  assert.deepEqual(
    segments.map((seg) => [seg.start, seg.end]),
    [[at("2026-12-09T10:00:00+01:00"), at("2026-12-09T12:00:00+01:00")]],
  );
});

test("an open home state runs to the end of the window", () => {
  const day = dayBounds(DEC9, TZ);
  const [seg] = historyToSegments([home("2026-12-09T17:50:00+01:00")], day.start, day.end);
  assert.equal(seg.end, day.end);
  assert.equal(seg.endIsOpen, true);
});

test("not_home, unknown and unavailable alone are not presence", () => {
  const day = dayBounds(DEC9, TZ);
  const segments = historyToSegments(
    [
      home("2026-12-09T08:00:00+01:00", "not_home"),
      home("2026-12-09T09:00:00+01:00", "unavailable"),
      home("2026-12-09T10:00:00+01:00", "unknown"),
    ],
    day.start,
    day.end,
  );
  assert.deepEqual(segments, []);
});

test("gap merging closes short dropouts and keeps real absences", () => {
  const start = at("2026-12-09T07:48:00+01:00");
  const gapStart = at("2026-12-09T09:02:00+01:00");
  const gapEnd = at("2026-12-09T09:14:00+01:00");
  const noon = at("2026-12-09T12:20:00+01:00");
  const back = at("2026-12-09T15:05:00+01:00");
  const leave = at("2026-12-09T16:40:00+01:00");
  const segments = [
    { start, end: gapStart, endIsOpen: false },
    { start: gapEnd, end: noon, endIsOpen: false },
    { start: back, end: leave, endIsOpen: false },
  ];
  const merged = mergeGaps(segments, 15);
  assert.deepEqual(
    merged.map((seg) => [seg.start, seg.end]),
    [
      [start, noon],
      [back, leave],
    ],
  );
  assert.equal(mergeGaps(segments, 0).length, 3);
  const exact = mergeGaps(
    [
      { start: 0, end: 60_000, endIsOpen: false },
      { start: 60_000 + 15 * 60_000, end: 60_000 + 20 * 60_000, endIsOpen: true },
    ],
    15,
  );
  assert.equal(exact.length, 1);
  assert.equal(exact[0].endIsOpen, true);
  const longer = mergeGaps(
    [
      { start: 0, end: 60_000, endIsOpen: false },
      { start: 60_000 + 16 * 60_000, end: 90_000 + 16 * 60_000, endIsOpen: false },
    ],
    15,
  );
  assert.equal(longer.length, 2);
});

test("midnight splits a stay and marks the crossing", () => {
  const day8 = dayBounds({ y: 2026, m: 12, d: 8 }, TZ);
  const day9 = dayBounds(DEC9, TZ);
  const segments = [
    {
      start: at("2026-12-08T22:40:00+01:00"),
      end: at("2026-12-09T01:05:00+01:00"),
      endIsOpen: false,
    },
  ];
  const evening = clipToDay(segments, day8.start, day8.end, at("2026-12-09T18:40:00+01:00"));
  const morning = clipToDay(segments, day9.start, day9.end, at("2026-12-09T18:40:00+01:00"));
  assert.equal(evening.length, 1);
  assert.equal(evening[0].crossesPrev, false);
  assert.equal(evening[0].crossesNext, true);
  assert.equal(evening[0].start, at("2026-12-08T22:40:00+01:00"));
  assert.equal(evening[0].end, day8.end);
  assert.equal(morning[0].crossesPrev, true);
  assert.equal(morning[0].crossesNext, false);
  assert.equal(morning[0].start, day9.start);
  assert.equal(morning[0].end, at("2026-12-09T01:05:00+01:00"));
});

test("a midnight crossing lists only the real Kommen and Gehen", () => {
  const now = at("2026-12-09T18:40:00+01:00");
  const period = buildPeriod({
    entities: [{ entity: "person.leo", name: "Leo" }],
    history: {
      "person.leo": [
        home("2026-12-08T22:40:00+01:00"),
        home("2026-12-09T01:05:00+01:00", "not_home"),
      ],
    },
    seed: [],
    timeZone: TZ,
    startDate: { y: 2026, m: 12, d: 8 },
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  const [evening, morning] = period.people[0].days;
  assert.equal(evening.summary, "ab 22:40");
  assert.equal(morning.summary, "bis 01:05");
  assert.deepEqual(
    evening.events.map((event) => `${event.timeLabel} ${event.label}`),
    ["22:40 Kommen"],
  );
  assert.deepEqual(
    morning.events.map((event) => `${event.timeLabel} ${event.label}`),
    ["01:05 Gehen"],
  );
  assert.equal(evening.segments[0].end, dayBounds({ y: 2026, m: 12, d: 8 }, TZ).end);
  assert.equal(morning.segments[0].start, dayBounds(DEC9, TZ).start);
  const rows = [...evening.events, ...morning.events].map((event) => event.timeLabel);
  assert.equal(rows.includes("24:00"), false);
  assert.equal(rows.includes("00:00"), false);
  assert.equal(evening.events.some((event) => event.label === "seit Vortag"), false);
});

test("today an open stay stops at now instead of claiming the rest of the night", () => {
  const day = dayBounds(DEC9, TZ);
  const now = at("2026-12-09T18:40:00+01:00");
  const [seg] = clipToDay(
    [{ start: at("2026-12-09T17:50:00+01:00"), end: day.end, endIsOpen: true }],
    day.start,
    day.end,
    now,
  );
  assert.equal(seg.end, now);
  assert.equal(seg.ongoing, true);
  assert.equal(seg.crossesNext, false);
});

test("a stay still open from yesterday reads bis jetzt", () => {
  const now = at("2026-12-09T18:40:00+01:00");
  const period = buildPeriod({
    entities: [{ entity: "person.mira", name: "Mira" }],
    history: {
      "person.mira": [home("2026-12-08T21:30:00+01:00")],
    },
    seed: [],
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  assert.equal(period.people[0].summary, "bis jetzt");
  assert.deepEqual(
    period.people[0].days[0].events.map((event) => `${event.timeLabel} ${event.label}`),
    ["jetzt noch da"],
  );
  assert.equal(period.people[0].days[0].segments[0].end, now);
  assert.equal(period.people[0].days[0].segments[0].start, dayBounds(DEC9, TZ).start);
});

function rows(period) {
  return period.people[0].days[0].events.map((event) => `${event.timeLabel} ${event.label}`);
}

test("a stay that is already home at the history start leaves at 06:30 without a Kommen", () => {
  const now = at("2026-12-09T18:40:00+01:00");
  const period = buildPeriod({
    entities: [{ entity: "person.mira", name: "Mira" }],
    history: {
      "person.mira": [
        home("2026-12-09T00:00:00+01:00"),
        home("2026-12-09T06:30:00+01:00", "not_home"),
      ],
    },
    seed: [],
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  assert.equal(period.people[0].summary, "bis 06:30");
  assert.deepEqual(rows(period), ["06:30 Gehen"]);

  const range = buildPeriod({
    entities: [{ entity: "person.mira", name: "Mira" }],
    history: {
      "person.mira": [
        home("2026-12-08T00:00:00+01:00"),
        home("2026-12-08T06:30:00+01:00", "not_home"),
      ],
    },
    seed: [],
    timeZone: TZ,
    startDate: { y: 2026, m: 12, d: 8 },
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  assert.equal(range.people[0].days[0].summary, "bis 06:30");
  assert.deepEqual(
    range.people[0].days[0].events.map((event) => `${event.timeLabel} ${event.label}`),
    ["06:30 Gehen"],
  );
  assert.equal(range.people[0].days[1].present, false);
});

test("a stay that is already home at the history start and still open reads bis jetzt", () => {
  const now = at("2026-12-09T18:40:00+01:00");
  const period = buildPeriod({
    entities: [{ entity: "person.mira", name: "Mira" }],
    history: {
      "person.mira": [home("2026-12-09T00:00:00+01:00")],
    },
    seed: [],
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  assert.equal(period.people[0].summary, "bis jetzt");
  assert.equal(rows(period).some((row) => row.includes("Kommen") || row.startsWith("00:00")), false);
  assert.equal(period.people[0].days[0].segments[0].start, dayBounds(DEC9, TZ).start);
});

test("a stay longer than a day is ganztägig on the middle day, without a Kommen", () => {
  const now = at("2026-12-10T12:00:00+01:00");
  const period = buildPeriod({
    entities: [{ entity: "person.mira", name: "Mira" }],
    history: {
      "person.mira": [
        home("2026-12-09T00:00:00+01:00"),
        home("2026-12-10T09:00:00+01:00", "not_home"),
      ],
    },
    seed: [],
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  assert.equal(period.people[0].summary, "ganztägig");
  assert.deepEqual(period.people[0].days[0].events, []);
  assert.equal(period.people[0].days[0].segments[0].start, dayBounds(DEC9, TZ).start);
  assert.equal(period.people[0].days[0].segments[0].end, dayBounds(DEC9, TZ).end);
});

test("a real arrival after midnight is still Kommen", () => {
  const now = at("2026-12-09T18:40:00+01:00");
  const period = buildPeriod({
    entities: [{ entity: "person.mira", name: "Mira" }],
    history: {
      "person.mira": [
        home("2026-12-09T00:20:00+01:00"),
        home("2026-12-09T08:00:00+01:00", "not_home"),
      ],
    },
    seed: [],
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  assert.equal(period.people[0].summary, "00:20–08:00");
  assert.deepEqual(rows(period), ["00:20 Kommen", "08:00 Gehen"]);

  const queryStart = historyQueryStart(DEC9, TZ);
  const midnight = buildPeriod({
    entities: [{ entity: "person.mira", name: "Mira" }],
    history: {
      "person.mira": [
        { s: "not_home", lu: queryStart / 1000 },
        home("2026-12-09T00:00:00+01:00"),
        home("2026-12-09T06:30:00+01:00", "not_home"),
      ],
    },
    seed: [],
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now,
    gapMinutes: 15,
    historyStart: queryStart,
  });
  assert.equal(midnight.people[0].summary, "00:00–06:30");
  assert.deepEqual(
    midnight.people[0].days[0].events.map((event) => `${event.timeLabel} ${event.label}`),
    ["00:00 Kommen", "06:30 Gehen"],
  );
});

test("unavailable at the history start does not cut a seed stay into a Kommen", () => {
  const now = at("2026-12-09T18:40:00+01:00");
  const period = buildPeriod({
    entities: [{ entity: "person.mira", name: "Mira" }],
    history: {
      "person.mira": [
        home("2026-12-09T00:00:00+01:00", "unavailable"),
        home("2026-12-09T08:00:00+01:00"),
        home("2026-12-09T10:00:00+01:00", "not_home"),
      ],
    },
    seed: [
      { entity: "person.mira", start: "2026-12-08T22:00:00+01:00", end: "2026-12-09T10:00:00+01:00" },
    ],
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  assert.equal(period.people[0].summary, "bis 10:00");
  assert.deepEqual(rows(period), ["10:00 Gehen"]);
});

test("a stay that covers a whole past day is ganztägig on that day only", () => {
  const day = dayBounds({ y: 2026, m: 12, d: 8 }, TZ);
  const now = at("2026-12-09T18:40:00+01:00");
  const people = buildPeriod({
    entities: [{ entity: "person.mira", name: "Mira" }],
    history: {
      "person.mira": [
        home("2026-12-07T22:00:00+01:00"),
        home("2026-12-09T08:00:00+01:00", "not_home"),
      ],
    },
    seed: [],
    timeZone: TZ,
    startDate: { y: 2026, m: 12, d: 8 },
    endDate: { y: 2026, m: 12, d: 8 },
    now,
    gapMinutes: 15,
  });
  assert.equal(people.people[0].summary, "ganztägig");
  assert.deepEqual(people.people[0].days[0].events, []);
  assert.equal(people.people[0].days[0].segments[0].start, day.start);
  assert.equal(people.people[0].days[0].segments[0].end, day.end);
});

test("seed is used only outside live coverage; live not_home wins inside it", () => {
  const day = dayBounds(DEC9, TZ);
  const seed = parseSeed(
    [
      { entity: "person.mira", start: "2026-12-09T08:00:00+01:00", end: "2026-12-09T18:00:00+01:00" },
      { entity: "person.other", start: "2026-12-09T08:00:00+01:00", end: "2026-12-09T12:00:00+01:00" },
      { entity: "person.mira", start: "not-a-date", end: "2026-12-09T12:00:00+01:00" },
    ],
    "person.mira",
  );
  assert.equal(seed.length, 1);

  const noLive = mergeSeedAndLive(seed, [], day.start, day.end);
  assert.deepEqual(noLive.map((seg) => [seg.start, seg.end]), [[at("2026-12-09T08:00:00+01:00"), at("2026-12-09T18:00:00+01:00")]]);

  const wiped = mergeSeedAndLive(seed, [home("2026-12-08T12:00:00+01:00", "not_home")], day.start, day.end);
  assert.deepEqual(wiped, []);

  const partial = mergeSeedAndLive(
    seed,
    [home("2026-12-09T12:00:00+01:00", "not_home"), home("2026-12-09T12:10:00+01:00")],
    day.start,
    day.end,
  );
  assert.equal(partial.length, 2);
  assert.equal(partial[0].start, at("2026-12-09T08:00:00+01:00"));
  assert.equal(partial[0].end, at("2026-12-09T12:00:00+01:00"));
  assert.equal(partial[1].start, at("2026-12-09T12:10:00+01:00"));
  assert.equal(partial[1].endIsOpen, true);
});

test("short gaps merge after seed and live are combined", () => {
  const day = dayBounds(DEC9, TZ);
  const merged = buildPeriod({
    entities: [{ entity: "person.mira", name: "Mira" }],
    history: {
      "person.mira": [
        home("2026-12-09T12:00:00+01:00", "not_home"),
        home("2026-12-09T12:10:00+01:00"),
        home("2026-12-09T13:00:00+01:00", "not_home"),
      ],
    },
    seed: [
      { entity: "person.mira", start: "2026-12-09T08:00:00+01:00", end: "2026-12-09T12:00:00+01:00" },
    ],
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now: at("2026-12-09T20:00:00+01:00"),
    gapMinutes: 15,
  });
  assert.equal(merged.people[0].summary, "08:00–13:00");
});

test("people absent that day are omitted; seed-only presence still counts", () => {
  const now = at("2026-12-09T18:40:00+01:00");
  const period = buildPeriod({
    entities: [
      { entity: "person.mira", name: "Mira" },
      { entity: "person.noa", name: "Noa" },
    ],
    history: {
      "person.noa": [home("2026-12-09T08:00:00+01:00", "arbeit")],
    },
    seed: [
      { entity: "person.mira", start: "2026-12-09T11:00:00+01:00", end: "2026-12-09T12:30:00+01:00" },
    ],
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  assert.deepEqual(period.people.map((person) => person.name), ["Mira"]);
  assert.equal(period.people[0].summary, "11:00–12:30");

  const yesterdayOnly = buildPeriod({
    entities: [{ entity: "person.mira", name: "Mira" }],
    history: {
      "person.mira": [
        home("2026-12-08T10:00:00+01:00"),
        home("2026-12-08T12:00:00+01:00", "not_home"),
      ],
    },
    seed: [],
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  assert.equal(yesterdayOnly.people.length, 0);
});

test("sample day: absent person hidden, Wi-Fi gap closed, midnight has no synthetic row", () => {
  const today = { y: 2026, m: 12, d: 9 };
  const period = buildPeriod({
    entities: [
      { entity: "person.mira", name: "Mira" },
      { entity: "device_tracker.telefon_von_leo", name: "Leo" },
      { entity: "person.noa", name: "Noa" },
    ],
    history: sampleHistory(SAMPLE_NOW),
    seed: [],
    timeZone: TIME_ZONE,
    startDate: today,
    endDate: today,
    now: SAMPLE_NOW,
    gapMinutes: 15,
  });
  assert.deepEqual(period.people.map((person) => person.name), ["Mira", "Leo"]);
  assert.equal(period.people[0].summary, "17:50–jetzt");
  assert.equal(period.people[1].summary, "bis 01:05 · 07:48–12:20 · 15:05–16:40");
  assert.deepEqual(
    period.people[1].days[0].events.map((event) => `${event.timeLabel} ${event.label}`),
    ["01:05 Gehen", "07:48 Kommen", "12:20 Gehen", "15:05 Kommen", "16:40 Gehen"],
  );

  const range = buildPeriod({
    entities: [
      { entity: "person.mira", name: "Mira" },
      { entity: "device_tracker.telefon_von_leo", name: "Leo" },
      { entity: "person.noa", name: "Noa" },
    ],
    history: sampleHistory(SAMPLE_NOW),
    seed: [],
    timeZone: TIME_ZONE,
    startDate: { y: 2026, m: 12, d: 7 },
    endDate: today,
    now: SAMPLE_NOW,
    gapMinutes: 15,
  });
  assert.deepEqual(range.people.map((person) => [person.name, person.summary]), [
    ["Mira", "2 von 3 Tagen"],
    ["Leo", "jeden Tag"],
    ["Noa", "1 von 3 Tagen"],
  ]);
  assert.deepEqual(range.people[0].days.map((day) => day.present), [true, false, true]);
  assert.equal(range.people[2].days[1].summary, "12:00–20:15");
  const leo = range.people[1];
  assert.equal(leo.days[1].summary, "10:00–14:30 · ab 22:40");
  assert.deepEqual(
    leo.days[1].events.map((event) => `${event.timeLabel} ${event.label}`),
    ["10:00 Kommen", "14:30 Gehen", "22:40 Kommen"],
  );
  assert.equal(leo.days[2].summary, "bis 01:05 · 07:48–12:20 · 15:05–16:40");
  assert.equal(
    leo.days.flatMap((day) => day.events).some((event) => (
      event.timeLabel === "00:00" || event.timeLabel === "24:00" || event.label === "seit Vortag"
    )),
    false,
  );
});

function eventText(period) {
  return period.people[0].days[0].events.map((event) => (
    event.kind === "unknown" ? event.label : `${event.timeLabel} ${event.label}`
  ));
}

test("a filled gap inside history keeps one stay and adds no seam events", () => {
  const now = at("2026-12-09T18:40:00+01:00");
  const period = buildPeriod({
    entities: [{ entity: "person.alice", name: "Alice" }],
    history: {
      "person.alice": [
        home("2026-12-09T08:00:00+01:00"),
        home("2026-12-09T10:00:00+01:00", "unavailable"),
        home("2026-12-09T12:00:00+01:00"),
        home("2026-12-09T14:00:00+01:00", "not_home"),
      ],
    },
    seed: [],
    backfill: {
      persons: {
        "person.alice": [
          { start: "2026-12-09T10:05:00+01:00", end: "2026-12-09T11:55:00+01:00" },
        ],
      },
      gaps: [
        { start: "2026-12-09T10:00:00+01:00", end: "2026-12-09T12:00:00+01:00", status: "filled" },
      ],
    },
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  assert.equal(period.people[0].summary, "08:00–14:00");
  assert.deepEqual(eventText(period), ["08:00 Kommen", "14:00 Gehen"]);
  assert.equal(period.people[0].days[0].segments.some((seg) => seg.kind === "unknown"), false);
});

test("an unknown gap is keine daten and has no Kommen or Gehen at its edges", () => {
  const now = at("2026-12-09T18:40:00+01:00");
  const history = {
    "person.alice": [
      home("2026-12-09T01:00:00+01:00"),
      home("2026-12-09T08:00:00+01:00", "not_home"),
    ],
  };
  const gap = {
    persons: {},
    gaps: [
      { start: "2026-12-09T03:10:00+01:00", end: "2026-12-09T05:40:00+01:00", status: "unknown" },
    ],
  };
  const period = buildPeriod({
    entities: [{ entity: "person.alice", name: "Alice" }],
    history,
    seed: [],
    backfill: gap,
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  assert.deepEqual(eventText(period), [
    "01:00 Kommen",
    "keine daten 03:10–05:40",
    "08:00 Gehen",
  ]);
  assert.match(period.people[0].summary, /keine daten 03:10–05:40/);
  assert.equal(period.people[0].days[0].segments.some((seg) => seg.kind === "unknown"), true);

  const fromHistory = buildPeriod({
    entities: [{ entity: "person.alice", name: "Alice" }],
    history: {
      "person.alice": [
        home("2026-12-09T01:00:00+01:00"),
        home("2026-12-09T03:10:00+01:00", "unknown"),
        home("2026-12-09T05:40:00+01:00"),
        home("2026-12-09T08:00:00+01:00", "not_home"),
      ],
    },
    seed: [],
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  assert.deepEqual(eventText(fromHistory), [
    "01:00 Kommen",
    "keine daten 03:10–05:40",
    "08:00 Gehen",
  ]);
});

test("a seed does not fill an unknown stretch after history has started", () => {
  const now = at("2026-12-09T18:40:00+01:00");
  const period = buildPeriod({
    entities: [{ entity: "person.alice", name: "Alice" }],
    history: {
      "person.alice": [
        home("2026-12-09T08:00:00+01:00", "not_home"),
        home("2026-12-09T10:00:00+01:00", "unavailable"),
        home("2026-12-09T12:00:00+01:00", "not_home"),
      ],
    },
    seed: [
      { entity: "person.alice", start: "2026-12-09T00:00:00+01:00", end: "2026-12-09T23:00:00+01:00" },
    ],
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  assert.match(period.people[0].summary, /bis 08:00/);
  assert.match(period.people[0].summary, /keine daten 10:00–12:00/);
  const stays = period.people[0].days[0].segments.filter((seg) => seg.kind !== "unknown");
  const gapStart = at("2026-12-09T10:00:00+01:00");
  const gapEnd = at("2026-12-09T12:00:00+01:00");
  assert.equal(stays.some((seg) => seg.start < gapEnd && seg.end > gapStart), false);
});

test("without backfill a stay is unchanged", () => {
  const now = at("2026-12-09T18:40:00+01:00");
  const period = buildPeriod({
    entities: [{ entity: "person.alice", name: "Alice" }],
    history: {
      "person.alice": [
        home("2026-12-09T08:00:00+01:00"),
        home("2026-12-09T10:00:00+01:00", "not_home"),
      ],
    },
    seed: [],
    timeZone: TZ,
    startDate: DEC9,
    endDate: DEC9,
    now,
    gapMinutes: 15,
  });
  assert.equal(period.people[0].summary, "08:00–10:00");
  assert.deepEqual(eventText(period), ["08:00 Kommen", "10:00 Gehen"]);
  assert.equal(period.people[0].summary.includes("keine daten"), false);
});

test("history query asks only for the visible window", () => {
  const day = dayBounds(DEC9, TZ);
  const query = historyQuery(["person.mira", "device_tracker.telefon_von_leo"], day.start, day.end);
  assert.deepEqual(query, {
    type: "history/history_during_period",
    start_time: "2026-12-08T23:00:00.000Z",
    end_time: "2026-12-09T23:00:00.000Z",
    entity_ids: ["person.mira", "device_tracker.telefon_von_leo"],
    minimal_response: true,
    no_attributes: true,
    significant_changes_only: true,
    include_start_time_state: true,
  });
  assert.equal(query.end_time > query.start_time, true);
  assert.equal(Date.parse(query.end_time) - Date.parse(query.start_time), 24 * 3600 * 1000);
});

test("config defaults and the 31-day cap", () => {
  const config = normalizeConfig({
    entities: ["person.mira", { entity: "device_tracker.telefon_von_leo", name: "Leo" }, { name: "x" }],
  });
  assert.equal(config.title, "Anwesenheit");
  assert.equal(config.gap, 15);
  assert.equal(config.backfill, true);
  assert.equal(normalizeConfig({ entities: ["person.alice"], backfill: false }).backfill, false);
  assert.deepEqual(config.entities, [
    { entity: "person.mira", name: "" },
    { entity: "device_tracker.telefon_von_leo", name: "Leo" },
  ]);
  assert.equal(normalizeConfig({ entities: [], merge_gaps_minutes: 0 }).gap, 0);
  assert.throws(() => normalizeConfig({}), /entities/);

  const today = { y: 2026, m: 12, d: 9 };
  const capped = clampRange({ y: 2026, m: 10, d: 1 }, today, today);
  assert.equal(capped.clamped, true);
  assert.deepEqual(capped.end, today);
  assert.equal(
    (Date.UTC(capped.end.y, capped.end.m - 1, capped.end.d) - Date.UTC(capped.start.y, capped.start.m - 1, capped.start.d)) / 86400000,
    30,
  );
});
