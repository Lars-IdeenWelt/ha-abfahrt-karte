# Abfahrt-Karte für Home Assistant

Zeigt oben den nächsten Zug mit Uhrzeit, Verspätung und Gleis, darunter alle Orte mit ihrem jeweils nächsten Zug. Ein Tipp auf einen Ort wechselt das Ziel oben.

<img src="https://raw.githubusercontent.com/Lars-IdeenWelt/ha-abfahrt-karte/main/images/karte.png" alt="Abfahrt-Karte im hellen und im dunklen Design, oben der nächste Zug, darunter die Liste der Orte" width="700">

- Verspätung, geänderte Gleise und Ausfälle auf einen Blick
- Fällt ein Zug aus, steht oben der nächste, der fährt
- Wunschziele stehen in der Liste oben
- Hinweis, wann du losgehen musst (optional)
- passt sich dem hellen und dunklen Design an

## Voraussetzung

Die Integration [db-infoscreen](https://github.com/FaserF/ha-db_infoscreen) von FaserF mit einem Sensor für deinen Abfahrtsbahnhof. Dort beachten:

- **Richtung und Zwischenhalte** leer lassen, sonst fehlen Orte in der Liste.
- **Anzahl der Abfahrten** höher stellen, zum Beispiel auf 20 oder 30. Die Karte zeigt nur, was der Sensor liefert.

## Installieren mit HACS

[![In HACS öffnen](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=Lars-IdeenWelt&repository=ha-abfahrt-karte&category=plugin)

Oder von Hand:

1. HACS öffnen → ⋮ → „Benutzerdefinierte Repositories“.
2. `https://github.com/Lars-IdeenWelt/ha-abfahrt-karte` eintragen, Typ „Dashboard“, hinzufügen.
3. „Abfahrt-Karte“ öffnen, herunterladen und den Browser neu laden.

Wer die Karte vorher von Hand installiert hat, löscht unter Einstellungen → Dashboards → ⋮ → Ressourcen den alten Eintrag `/local/abfahrt-karte.js` und die Datei in `/config/www/`.

## Installieren ohne HACS

1. `abfahrt-karte.js` nach `/config/www/` legen.
2. Einstellungen → Dashboards → ⋮ → Ressourcen → Hinzufügen: URL `/local/abfahrt-karte.js`, Typ „JavaScript-Modul“.
3. Browser neu laden.

## Einrichten

Dashboard bearbeiten → Karte hinzufügen → „Abfahrt-Karte“. Alles lässt sich im Editor einstellen:

| Einstellung | YAML | Bedeutung |
|---|---|---|
| Sensor | `entity` | Abfahrten-Sensor von db-infoscreen |
| Name des Standorts | `standort` | leer = Bahnhof aus dem Sensor |
| Wunschziele | `ziele` | stehen oben; auch Zwischenhalte, wenn der Sensor sie mitliefert |
| Nur Wunschziele | `nur_ziele` | blendet alle anderen Orte aus |
| Ziel beim Öffnen | `start_ziel` | leer = allgemein nächster Zug |
| Anzahl Orte | `anzahl` | Standard 8 |
| Fußweg | `fussweg` | Minuten bis zum Bahnhof, 0 = aus |
| Farbe | `farbe` | zum Beispiel `#0b5cad` |

```yaml
type: custom:abfahrt-karte
entity: sensor.dein_bahnhof_departures
ziele:
  - Göttingen
  - Melsungen
fussweg: 10
```

## Stand

Bisher nur im Browser mit Beispieldaten getestet, noch nicht in einem echten Home Assistant.
