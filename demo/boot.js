/**
 * Renders the card against a mocked hass. The clock is frozen so the
 * sample day (9 Dec 2026, 18:40 Berlin) stays put. Real dashboards use Date.now().
 */
import { SAMPLE_CONFIG, SAMPLE_NOW, TIME_ZONE, historyDuringPeriod, sampleHistory } from "./fixture.js";
import "../ha-anwesenheit-card.js";

Date.now = () => SAMPLE_NOW;

class HaCard extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        :host {
          display: block;
          background: var(--ha-card-background, var(--card-background-color, #fff));
          color: var(--primary-text-color);
          border-radius: var(--ha-card-border-radius, 12px);
          border: var(--ha-card-border-width, 1px) solid var(--ha-card-border-color, transparent);
          box-shadow: var(--ha-card-box-shadow, none);
          overflow: hidden;
        }
      </style>
      <slot></slot>`;
  }
}

if (!customElements.get("ha-card")) customElements.define("ha-card", HaCard);

const history = sampleHistory(SAMPLE_NOW, TIME_ZONE);
const queries = [];

const hass = {
  config: { time_zone: TIME_ZONE },
  states: {
    "person.mira": { state: "home", last_changed: "2026-12-09T16:50:00.000Z", attributes: { friendly_name: "Mira Example" } },
    "device_tracker.telefon_von_leo": { state: "not_home", last_changed: "2026-12-09T15:40:00.000Z", attributes: { friendly_name: "Leo Example" } },
    "person.noa": { state: "arbeit", last_changed: "2026-12-09T07:00:00.000Z", attributes: { friendly_name: "Noa Example" } },
  },
  callWS(message) {
    queries.push(message);
    if (message?.type === "anwesenheit_nachtrag/intervals") {
      const error = new Error("Unknown command.");
      error.code = "unknown_command";
      return Promise.reject(error);
    }
    if (message?.type !== "history/history_during_period") {
      return Promise.reject(new Error("unbekannt"));
    }
    const start = Date.parse(message.start_time);
    const end = Date.parse(message.end_time);
    return Promise.resolve(historyDuringPeriod(history, start, end));
  },
};

const card = document.querySelector("anwesenheit-card");
card.setConfig(SAMPLE_CONFIG);
card.hass = hass;

window.__anwesenheit = { card, hass, queries, history };
