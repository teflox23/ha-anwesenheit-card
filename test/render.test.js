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

test("card renders day, timeline and range against a mocked hass", { timeout: 90000 }, async () => {
  await mkdir(OUT, { recursive: true });
  await withBrowser(async (page) => {
    const shots = [];
    const capture = async (name, theme, width, prepare) => {
      await page.open(theme, width);
      if (prepare) await page.evaluate(prepare);
      const text = await settle(page);
      const metrics = await page.evaluate(`(() => {
        const card = ${CARD};
        const style = getComputedStyle(card);
        return {
          scroll: card.scrollWidth - card.clientWidth,
          bg: style.backgroundColor,
          tracks: card.querySelectorAll(".track").length,
          segs: card.querySelectorAll(".seg").length,
          nextDisabled: card.querySelector('[data-action="next"]').disabled,
          queries: window.__anwesenheit.queries.map((q) => ({
            type: q.type,
            start: q.start_time,
            end: q.end_time,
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
    const showRange = `(() => {
      const root = document.querySelector("anwesenheit-card").shadowRoot;
      root.querySelector('[data-action="range"]').click();
      const start = root.querySelector('[data-field="start"]');
      start.value = "2026-12-07";
      start.dispatchEvent(new Event("change", { bubbles: true }));
    })()`;

    await capture("day_mobile_light", "light", 390);
    await capture("timeline_mobile_light", "light", 390, expandLeo);
    await capture("range_mobile_light", "light", 390, showRange);
    await capture("day_desktop_light", "light", 1280);
    await capture("timeline_desktop_light", "light", 1280, expandLeo);
    await capture("range_desktop_light", "light", 1280, showRange);
    await capture("day_mobile_dark", "dark", 390);
    await capture("timeline_mobile_dark", "dark", 390, expandLeo);
    await capture("range_mobile_dark", "dark", 390, showRange);
    await capture("timeline_desktop_dark", "dark", 1280, expandLeo);

    const day = shots.find((shot) => shot.name === "day_mobile_light");
    assert.match(day.text, /Mira/);
    assert.match(day.text, /Leo/);
    assert.doesNotMatch(day.text, /Noa/);
    assert.match(day.text, /17:50–jetzt/);
    assert.match(day.text, /→–01:05/);
    assert.match(day.text, /07:48–12:20/);
    assert.doesNotMatch(day.text, /09:02/);
    assert.equal(day.metrics.scroll <= 1, true);
    assert.equal(day.metrics.nextDisabled, true);
    assert.equal(shots.find((shot) => shot.name === "range_mobile_light").metrics.nextDisabled, true);
    const query = day.metrics.queries.at(-1);
    assert.equal(query.type, "history/history_during_period");
    assert.equal(query.minimal_response, true);
    assert.equal(query.no_attributes, true);
    assert.equal(query.significant_changes_only, true);
    assert.equal(query.include_start_time_state, true);
    assert.deepEqual(query.ids, ["person.mira", "device_tracker.telefon_von_leo", "person.noa"]);
    assert.equal(Date.parse(query.end) - Date.parse(query.start), 24 * 60 * 60 * 1000);

    const timeline = shots.find((shot) => shot.name === "timeline_mobile_light");
    assert.match(timeline.text, /seit Vortag/);
    assert.match(timeline.text, /Ankunft/);
    assert.match(timeline.text, /Abgang/);
    assert.match(timeline.text, /01:05/);
    assert.equal(timeline.metrics.segs >= 3, true);
    assert.match(day.text, /Mittwoch/);

    const range = shots.find((shot) => shot.name === "range_mobile_light");
    assert.match(range.text, /Noa/);
    assert.match(range.text, /Mira/);
    assert.match(range.text, /7\.–9\./);
    const rangeQuery = range.metrics.queries.at(-1);
    const rangeHours = (Date.parse(rangeQuery.end) - Date.parse(rangeQuery.start)) / 3600000;
    assert.equal(rangeHours, 24 * 3);
    assert.equal(range.metrics.tracks, 9);

    const dark = shots.find((shot) => shot.name === "day_mobile_dark");
    assert.match(dark.metrics.bg, /28,\s*28,\s*28|1c1c1c/i);
    const light = day.metrics.bg;
    assert.match(light, /255,\s*255,\s*255/);
    for (const shot of shots) assert.equal(shot.metrics.scroll <= 1, true, shot.name);
  });
});
