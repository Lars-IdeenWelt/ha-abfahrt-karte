# Abfahrt-Karte für Home Assistant

Ein schmaler Balken zeigt den nächsten Bus oder Zug mit Uhrzeit und Verspätung. Ein Tipp darauf klappt die nächsten Abfahrten auf, ein Tipp auf einen Ort wechselt das Ziel im Balken. Bei Bussen und Trams des NVV siehst du auch, wo das Fahrzeug gerade ist.

<img src="https://raw.githubusercontent.com/Lars-IdeenWelt/ha-abfahrt-karte/main/images/bus.png" alt="Busabfahrten mit Position des Busses auf der Linie und auf der Landkarte" width="700">

Mit Zügen aus db-infoscreen:

<img src="https://raw.githubusercontent.com/Lars-IdeenWelt/ha-abfahrt-karte/main/images/karte.png" alt="Zugabfahrten im hellen und im dunklen Design" width="700">

- Verspätung, geänderte Gleise und Ausfälle auf einen Blick
- Fällt eine Fahrt aus, steht oben die nächste, die fährt
- Festes Ziel oben, darunter alle nächsten Abfahrten
- Fahrplan und Position des Busses zum Aufklappen, auch auf der Landkarte (nur NVV)
- Wunschziele stehen in der Liste oben
- Hinweis, wann du losgehen musst (optional)
- passt sich der Breite an, von der halben Kachel bis zum Tablet
- passt sich dem hellen und dunklen Design an

## Woher die Daten kommen

**Busse und Trams (NVV):** Haltestelle im Editor eintragen, mehr ist nicht nötig. Die Karte fragt die Auskunft des NVV direkt aus dem Browser ab, solange sie sichtbar ist: die Abfahrten etwa jede Minute, die gewählte Fahrt etwa alle 30 Sekunden.

- Es ist keine offizielle Schnittstelle. Der NVV kann sie jederzeit ändern oder sperren.
- Die Position ist aus den Zeiten der Halte berechnet, mit Echtzeitdaten, wenn der NVV sie liefert. Sie ist kein GPS.
- „laut Plan“ heißt, dass für diese Fahrt keine Echtzeitdaten vorliegen.
- Beim Öffnen der Landkarte werden Kartenbilder von CARTO geladen.

**Züge:** Die Integration [db-infoscreen](https://github.com/FaserF/ha-db_infoscreen) von FaserF mit einem Sensor für deinen Abfahrtsbahnhof. Dort Richtung und Zwischenhalte leer lassen und die Anzahl der Abfahrten höher stellen, zum Beispiel auf 20 oder 30.

Für Bus und Zug zwei Karten anlegen.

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

Dashboard bearbeiten → Karte hinzufügen → „Abfahrten“. Alles lässt sich im Editor einstellen:

| Einstellung | YAML | Bedeutung |
|---|---|---|
| NVV-Haltestelle | `haltestelle` | mit Ort, hat Vorrang vor dem Sensor |
| Nur diese Linien | `linien` | leer = alle Linien der Haltestelle |
| Sensor für Züge | `entity` | Abfahrten-Sensor von db-infoscreen |
| Name des Standorts | `standort` | leer = Name der Haltestelle oder des Bahnhofs |
| Wunschziele | `ziele` | stehen oben; auch Zwischenhalte (beim Sensor nur, wenn er sie mitliefert) |
| Nur Wunschziele | `nur_ziele` | blendet alle anderen Orte aus |
| Ziel, das immer oben steht | `start_ziel` | darunter alle Abfahrten nach Uhrzeit; leer = Liste nach Orten |
| Anzahl Einträge | `anzahl` | Standard 5 |
| Fußweg | `fussweg` | Minuten zu Fuß bis zur Haltestelle, 0 = aus |
| Beim Öffnen schon aufgeklappt | `offen` | Standard: zugeklappt |
| Größe | `groesse` | 60 bis 150 Prozent, Standard 100 |
| Farbe | `farbe` | zum Beispiel `#0b5cad` |

```yaml
type: custom:abfahrt-karte
haltestelle: Kassel Königsplatz
linien:
  - "10"
  - "11"
start_ziel: Bahnhof Wilhelmshöhe
fussweg: 5
```

```yaml
type: custom:abfahrt-karte
entity: sensor.dein_bahnhof_departures
ziele:
  - Göttingen
  - Melsungen
fussweg: 10
```

## Stand

Bisher nur im Browser getestet, die Busabfahrten dabei auch mit echten NVV-Daten. Noch nicht in einem echten Home Assistant.
