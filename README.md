# Anwesenheit

Karte für Home Assistant: wer an welchem Tag zu Hause war, und von wann bis wann.

Die Karte öffnet auf dem heutigen Tag. Pfeile und das Datum wechseln den Tag. **Zeitraum** fasst mehrere Tage zusammen, je Tag ein schmaler Balken. In der Liste stehen nur Personen und Geräte, die an diesem Tag zu Hause waren. Ein Tipp auf die Zeile öffnet den Verlauf: ein Balken von 0 bis 24 Uhr und die Zeiten von Ankunft und Abgang. Geht ein Aufenthalt über Mitternacht, markiert → den Anfang am Vortag und ← das Ende am Folgetag.

Anwesend heißt: der Zustand ist `home`. `not_home`, Zonennamen, `unknown` und `unavailable` zählen nicht. Kurze Lücken — typisch, wenn ein iPhone im Standby das WLAN verliert — werden geschlossen. Die Uhrzeiten folgen der Zeitzone von Home Assistant.

Abgefragt wird nur der sichtbare Tag, im Zeitraum höchstens 31 Tage, über `history/history_during_period` mit `minimal_response` und `no_attributes`.

<!-- ha-marketplace:exclude-start -->

## Installation

### Marketplace

Der eingebaute Marketplace (ab Home Assistant 2026.11, Nachfolger von HACS) installiert nur **öffentliche** GitHub-Repositories. Die GitHub-Verbindung fordert keinen Zugriff auf private Repositories an und liest nur, was ohne Anmeldung sichtbar ist. ([Marketplace](https://www.home-assistant.io/integrations/marketplace/))

Dieses Repository ist privat. Der Marketplace kann es deshalb nicht installieren, auch nicht über „Per Link hinzufügen“.

Sobald das Repository öffentlich ist:

1. **Einstellungen → Marketplace** öffnen.
2. Oben rechts **Per Link hinzufügen** wählen.
3. `https://github.com/teflox23/ha-anwesenheit-card` eintragen.
4. Die Karte installieren und die Übersicht neu laden.

`ha-anwesenheit-card.js` liegt im Wurzelverzeichnis. `hacs.json` setzt `filename` und `content_in_root`, damit der Marketplace die Datei ohne GitHub-Release aus dem Repository liest.

### Manuell

1. `ha-anwesenheit-card.js` nach `/config/www/ha-anwesenheit-card.js` kopieren.
2. **Einstellungen → Dashboards → ⋮ oben rechts → Ressourcen → Ressource hinzufügen**.
3. URL `/local/ha-anwesenheit-card.js`, Typ **JavaScript-Modul**.
4. Speichern und die Seite neu laden. In der Companion-App die Seite einmal neu laden.

Dashboards, die Ressourcen nur in YAML führen, in `configuration.yaml`:

```yaml
lovelace:
  resources:
    - url: /local/ha-anwesenheit-card.js
      type: module
```

Danach Home Assistant neu starten.

<!-- ha-marketplace:exclude-end -->

## Konfiguration

```yaml
type: custom:anwesenheit-card
title: Anwesenheit
entities:
  - entity: person.mira
    name: Mira
  - entity: device_tracker.telefon_von_leo
    name: Leo
merge_gaps_minutes: 15
seed: []
```

| Schlüssel | Standard | Bedeutung |
| --- | --- | --- |
| `title` | Anwesenheit | Überschrift. |
| `entities` | — | Pflicht. Personen und Geräte, in dieser Reihenfolge. Eine nackte Entitäts-ID ist auch erlaubt. |
| `entities[].entity` | — | Entitäts-ID, meist `person.*` oder `device_tracker.*` (FRITZ!Box Tools). |
| `entities[].name` | Name aus Home Assistant | Anzeigename. |
| `merge_gaps_minutes` | 15 | Lücken bis zu dieser Länge in Minuten zwischen zwei Anwesenheiten schließen. `0` lässt jede Lücke stehen. |
| `seed` | leer | Ältere Anwesenheiten, bevor der Recorder sie hatte. Jeder Eintrag hat `entity`, `start` und `end` als ISO-Zeit mit Offset. Liegen Verlauf und Seed übereinander, gilt der Verlauf — auch `not_home`. |

Beispiel für `seed`, frei erfunden:

```yaml
seed:
  - entity: person.mira
    start: "2024-03-02T18:10:00+01:00"
    end: "2024-03-03T07:45:00+01:00"
```

`demo/index.html` zeigt die Karte mit erfundenen Beispieldaten, ohne Home Assistant. `npm test` prüft die Intervalllogik und den Mock.
