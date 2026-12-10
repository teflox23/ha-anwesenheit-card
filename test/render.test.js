import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { withBrowser } from "../demo/browser.js";

const OUT = "/opt/cursor/artifacts";

const TEXT = `document.querySelector("anwesenheit-card").shadowRoot.textContent`;
const CARD = `document.querySelector("anwesenheit-card").shadowRoot.querySelector("ha-card")`;

async function settle(page) {
  const deadline = Date.now() + 4000;
  let text = "";
  while (Date.now() < deadline) {
    text = await page.evaluate(TEXT);
    if (!text.includes("Laden")) return text;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  return text;
}

test("card renders day, timeline and range against a mocked hass", { timeout: 120000 }, async () => {
  await mkdir(OUT, { recursive: true });
  await withBrowser(async (page) => {
    const shots = [];
    const capture = async (name, theme, width, steps = []) => {
      await page.open(theme, width);
      let text = await settle(page);
      for (const step of steps) {
        await page.evaluate(step);
        text = await settle(page);
      }
      const metrics = await page.evaluate(`(() => {
        const card = ${CARD};
        const style = getComputedStyle(card);
        return {
          scroll: card.scrollWidth - card.clientWidth,
          bg: style.backgroundColor,
          tracks: card.querySelectorAll(".track").length,
          segs: card.querySelectorAll(".seg").length,
          nextDisabled: card.querySelector('[data-action="next"]').disabled,
          fillsStart: [...card.querySelectorAll(".seg")].some((el) => parseFloat(el.style.left) < 0.1),
          fillsEnd: [...card.querySelectorAll(".seg")].some((el) => parseFloat(el.style.left) + parseFloat(el.style.width) > 99.9),
          queries: window.__anwesenheit.queries.map((q) => ({
            type: q.type,
            start: q.start_time || q.start,
            end: q.end_time || q.end,
            ids: q.entity_ids,
            minimal_response: q.minimal_response,
            no_attributes: q.no_attributes,
            significant_changes_only: q.significant_changes_only,
            include_start_time_state: q.include_start_time_state,
          })),
        };
      })()`);
      shots.push({ name, text, metrics });
      await page.screenshot(`${OUT}/anwesenheit_${name}.png`);
    };

    const expandLeo = `(() => {
      const root = document.querySelector("anwesenheit-card").shadowRoot;
      const button = [...root.querySelectorAll(".person")].find((el) => el.textContent.includes("Leo"));
      button.click();
    })()`;
    const goPrev = `(() => {
      document.querySelector("anwesenheit-card").shadowRoot.querySelector('[data-action="prev"]').click();
    })()`;
    const showRange = `(() => {
      const root = document.querySelector("anwesenheit-card").shadowRoot;
      root.querySelector('[data-action="range"]').click();
      const start = root.querySelector('[data-field="start"]');
      start.value = "2026-12-07";
      start.dispatchEvent(new Event("change", { bubbles: true }));
    })()`;

    await capture("day_mobile_light", "light", 390);
    await capture("timeline_mobile_light", "light", 390, [expandLeo]);
    await capture("timeline_prev_mobile_light", "light", 390, [goPrev, expandLeo]);
    await capture("range_mobile_light", "light", 390, [showRange]);
    await capture("day_desktop_light", "light", 1280);
    await capture("timeline_desktop_light", "light", 1280, [expandLeo]);
    await capture("range_desktop_light", "light", 1280, [showRange]);
    await capture("day_mobile_dark", "dark", 390);
    await capture("timeline_mobile_dark", "dark", 390, [expandLeo]);
    await capture("timeline_prev_mobile_dark", "dark", 390, [goPrev, expandLeo]);
    await capture("range_mobile_dark", "dark", 390, [showRange]);
    await capture("timeline_desktop_dark", "dark", 1280, [expandLeo]);

    const day = shots.find((shot) => shot.name === "day_mobile_light");
    assert.match(day.text, /Mira/);
    assert.match(day.text, /Leo/);
    assert.doesNotMatch(day.text, /Noa/);
    assert.match(day.text, /17:50–jetzt/);
    assert.match(day.text, /bis 01:05/);
    assert.doesNotMatch(day.text, /→/);
    assert.doesNotMatch(day.text, /seit Vortag/);
    assert.match(day.text, /07:48–12:20/);
    assert.doesNotMatch(day.text, /09:02/);
    assert.equal(day.metrics.scroll <= 1, true);
    assert.equal(day.metrics.nextDisabled, true);
    assert.equal(shots.find((shot) => shot.name === "range_mobile_light").metrics.nextDisabled, true);
    const query = day.metrics.queries.find((item) => item.type === "history/history_during_period");
    const backfill = day.metrics.queries.find((item) => item.type === "anwesenheit_nachtrag/intervals");
    assert.equal(query.type, "history/history_during_period");
    assert.equal(backfill.start, query.start);
    assert.equal(backfill.end, query.end);
    assert.doesNotMatch(day.text, /keine daten/);
    assert.equal(query.minimal_response, true);
    assert.equal(query.no_attributes, true);
    assert.equal(query.significant_changes_only, true);
    assert.equal(query.include_start_time_state, true);
    assert.deepEqual(query.ids, ["person.mira", "device_tracker.telefon_von_leo", "person.noa"]);
    assert.equal(Date.parse(query.end) - Date.parse(query.start), 3 * 24 * 60 * 60 * 1000);

    const timeline = shots.find((shot) => shot.name === "timeline_mobile_light");
    assert.match(timeline.text, /Kommen/);
    assert.match(timeline.text, /Gehen/);
    assert.match(timeline.text, /01:05Gehen/);
    assert.doesNotMatch(timeline.text, /seit Vortag/);
    assert.doesNotMatch(timeline.text, /Ankunft/);
    assert.doesNotMatch(timeline.text, /Abgang/);
    assert.doesNotMatch(timeline.text, /24:00/);
    assert.doesNotMatch(timeline.text, /00:00/);
    assert.equal(timeline.metrics.fillsStart, true);
    assert.equal(timeline.metrics.segs >= 3, true);
    assert.match(day.text, /Mittwoch/);

    const prev = shots.find((shot) => shot.name === "timeline_prev_mobile_light");
    assert.match(prev.text, /Dienstag/);
    assert.match(prev.text, /ab 22:40/);
    assert.match(prev.text, /22:40Kommen/);
    assert.match(prev.text, /Gehen/);
    assert.doesNotMatch(prev.text, /Mira/);
    assert.doesNotMatch(prev.text, /24:00/);
    assert.doesNotMatch(prev.text, /seit Vortag/);
    assert.doesNotMatch(prev.text, /bis Folgetag/);
    assert.doesNotMatch(prev.text, /Ankunft/);
    assert.doesNotMatch(prev.text, /Abgang/);
    assert.equal(prev.metrics.fillsEnd, true);

    const range = shots.find((shot) => shot.name === "range_mobile_light");
    assert.match(range.text, /Noa/);
    assert.match(range.text, /Mira/);
    assert.match(range.text, /7\.–9\./);
    const rangeQuery = [...range.metrics.queries].reverse().find((item) => item.type === "history/history_during_period");
    const rangeHours = (Date.parse(rangeQuery.end) - Date.parse(rangeQuery.start)) / 3600000;
    assert.equal(rangeHours, 24 * 5);
    assert.equal(range.metrics.tracks, 9);

    const dark = shots.find((shot) => shot.name === "day_mobile_dark");
    assert.match(dark.text, /bis 01:05/);
    assert.doesNotMatch(dark.text, /seit Vortag/);
    const darkTimeline = shots.find((shot) => shot.name === "timeline_mobile_dark");
    assert.match(darkTimeline.text, /01:05Gehen/);
    assert.doesNotMatch(darkTimeline.text, /24:00/);
    const darkPrev = shots.find((shot) => shot.name === "timeline_prev_mobile_dark");
    assert.match(darkPrev.text, /22:40Kommen/);
    assert.equal(darkPrev.metrics.fillsEnd, true);
    assert.match(dark.metrics.bg, /28,\s*28,\s*28|1c1c1c/i);
    const light = day.metrics.bg;
    assert.match(light, /255,\s*255,\s*255/);
    for (const shot of shots) assert.equal(shot.metrics.scroll <= 1, true, shot.name);
  });
});
