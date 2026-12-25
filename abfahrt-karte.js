/**
 * Abfahrt-Karte für Home Assistant, Version 1.0.0
 * Nutzt den Sensor der Integration "db-infoscreen" (FaserF/ha-db_infoscreen).
 */
const VERSION = "1.0.0";

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const norm = (v) => String(v ?? "").trim().toLowerCase();
const uhr = (ts) => new Date(ts * 1000).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });

/** Uhrzeit "HH:MM" oder Datumstext in Unix-Sekunden umrechnen (nur falls der Zeitstempel fehlt). */
function zeitstempel(wert, jetzt) {
  if (typeof wert === "number") return wert;
  const text = String(wert ?? "");
  const m = text.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return Date.parse(text.replace(" ", "T")) / 1000 || null;
  const d = new Date(jetzt * 1000);
  d.setHours(+m[1], +m[2], 0, 0);
  let ts = d.getTime() / 1000;
  if (ts < jetzt - 6 * 3600) ts += 86400; // nach Mitternacht
  return ts;
}

function restzeit(ts, jetzt) {
  const min = Math.max(0, Math.floor((ts - jetzt) / 60));
  if (min < 1) return "jetzt";
  if (min < 60) return `${min} Min.`;
  return `${Math.floor(min / 60)} Std. ${min % 60} Min.`;
}

/** Halte nach dem eigenen Bahnhof, damit "nach X" nie einen schon passierten Halt trifft. */
function halteDanach(dep, bahnhof) {
  const roh = dep.route_details || dep.route || dep.via || [];
  const namen = (Array.isArray(roh) ? roh : []).map((h) => (typeof h === "string" ? h : h?.name)).filter(Boolean);
  const i = namen.findIndex((n) => norm(n) === norm(bahnhof));
  return i >= 0 ? namen.slice(i + 1) : namen;
}

function lesen(attr, jetzt) {
  return (attr.next_departures || [])
    .map((d) => {
      const verspaetung = parseInt(d.delay, 10) || 0;
      const plan = d.scheduled_timestamp || zeitstempel(d.scheduledDeparture ?? d.sched_dep ?? d.datetime, jetzt);
      const ab = d.departure_timestamp || zeitstempel(d.departure_current, jetzt) || (plan && plan + verspaetung * 60);
      return {
        ziel: d.destination || "Unbekannt",
        zug: d.train || d.line || "",
        gleis: d.platform || "",
        gleisNeu: d.changed_platform === true,
        aus: !!(d.is_cancelled || d.isCancelled || d.cancelled),
        halte: halteDanach(d, attr.station),
        verspaetung,
        ab,
        plan: plan || ab,
      };
    })
    .filter((d) => d.ab && d.ab > jetzt - 30)
    .sort((a, b) => a.ab - b.ab);
}

/** Eine Zeile je Ort: erst die Wunschziele (auch Zwischenhalte), dann alle Endbahnhöfe. */
function gruppieren(zuege, config) {
  const wunsch = (config.ziele || []).filter((z) => norm(z));
  const gruppen = wunsch.map((name) => ({
    name,
    wunsch: true,
    zuege: zuege.filter((z) => [z.ziel, ...z.halte].some((h) => norm(h).includes(norm(name)))),
  }));
  if (!wunsch.length || !config.nur_ziele) {
    const orte = new Map();
    for (const z of zuege) {
      if (wunsch.some((w) => norm(z.ziel).includes(norm(w)))) continue;
      if (!orte.has(z.ziel)) orte.set(z.ziel, { name: z.ziel, zuege: [] });
      orte.get(z.ziel).zuege.push(z);
    }
    gruppen.push(...orte.values());
  }
  return gruppen;
}

const STIL = `
:host { display: block; --akzent: var(--abfahrt-farbe, #0b5cad); }
ha-card { display: block; overflow: hidden; color: var(--primary-text-color); font-variant-numeric: tabular-nums; }
.kopf { background: var(--akzent); color: #fff; padding: 18px 20px 20px; }
.titel { display: flex; align-items: flex-start; gap: 10px; font-size: 17px; font-weight: 600; line-height: 1.3; }
.titel div { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.titel small { display: block; font-size: 14px; font-weight: 400; }
.titel .linie { background: #fff; color: #15181c; }
.gross { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 4px 16px; margin-top: 14px; }
.zeit { font-size: 64px; line-height: 1; font-weight: 800; letter-spacing: -2px; }
.rest { font-size: 25px; font-weight: 700; }
.info { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin-top: 12px; font-size: 15px; }
.hinweis { margin-top: 10px; font-size: 15px; font-weight: 600; }
.linie { flex: none; background: var(--akzent); color: #fff; font-weight: 700; font-size: 13px; padding: 2px 7px; border-radius: 5px; white-space: nowrap; }
.marke { display: inline-block; font-weight: 700; font-size: 14px; padding: 2px 8px; border-radius: 6px; white-space: nowrap; }
.ok { background: #d9f2e1; color: #115c2e; }
.spaet { background: #ffe48a; color: #3a2c00; }
.aus { background: #b3221b; color: #fff; }
button { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 12px; width: 100%; padding: 12px 20px; cursor: pointer; border-top: 1px solid var(--divider-color); }
button:hover, button[aria-pressed="true"] { background: var(--secondary-background-color); }
button:focus-visible { outline: 3px solid var(--akzent); outline-offset: -3px; }
.ort { flex: 1; min-width: 0; }
.ort b { display: block; font-size: 17px; overflow-wrap: anywhere; }
.unter { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin-top: 4px; font-size: 14px; color: var(--secondary-text-color); }
.rechts { text-align: right; flex: none; }
.rechts b { display: block; font-size: 18px; margin-bottom: 3px; white-space: nowrap; }
.danach { display: flex; flex-wrap: wrap; gap: 8px; padding: 0 20px 14px; background: var(--secondary-background-color); font-size: 14px; }
.danach span { background: var(--card-background-color); border-radius: 8px; padding: 6px 10px; }
.leer { padding: 20px; line-height: 1.5; }
`;

const marke = (z) =>
  z.aus
    ? '<span class="marke aus">Fällt aus</span>'
    : z.verspaetung > 0
      ? `<span class="marke spaet">+${z.verspaetung} Min.</span>`
      : '<span class="marke ok">pünktlich</span>';

class AbfahrtKarte extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._wahl = null;
    this.shadowRoot.addEventListener("click", (e) => {
      const knopf = e.target.closest("button[data-ort]");
      if (!knopf) return;
      this._wahl = this._wahl === knopf.dataset.ort ? null : knopf.dataset.ort;
      this._zeichnen();
    });
  }

  setConfig(config) {
    if (!config) throw new Error("Konfiguration fehlt");
    this._config = { ...config, ziele: [].concat(config.ziele || []) };
    this._wahl = config.start_ziel || null;
    this._zeichnen();
  }

  set hass(hass) {
    const neu = hass.states[this._config?.entity];
    const geaendert = !this._hass || neu !== this._stand;
    this._hass = hass;
    this._stand = neu;
    if (geaendert) this._zeichnen();
  }

  connectedCallback() {
    this._uhr = setInterval(() => this._zeichnen(), 10000);
    this._zeichnen();
  }

  disconnectedCallback() {
    clearInterval(this._uhr);
  }

  getCardSize() {
    return 4 + (this._config?.anzahl || 8);
  }

  _leer(text) {
    return `<div class="leer">${esc(text)}</div>`;
  }

  _zeichnen() {
    if (!this._config || !this._hass) return;
    const c = this._config;
    let inhalt;
    if (!c.entity) inhalt = this._leer("Bitte im Editor den Sensor von db-infoscreen auswählen.");
    else if (!this._stand) inhalt = this._leer(`Sensor ${c.entity} wurde nicht gefunden.`);
    else if (!Array.isArray(this._stand.attributes.next_departures))
      inhalt = this._leer(`${c.entity} enthält keine Abfahrten. Bitte den Abfahrten-Sensor von db-infoscreen wählen.`);
    else inhalt = this._inhalt(c, this._stand.attributes);

    const html = `<style>${STIL}</style><ha-card>${inhalt}</ha-card>`;
    if (html === this._html) return;
    this._html = html;
    const fokus = this.shadowRoot.activeElement?.dataset?.ort;
    this.shadowRoot.innerHTML = html;
    if (fokus !== undefined)
      [...this.shadowRoot.querySelectorAll("button")].find((b) => b.dataset.ort === fokus)?.focus();
    if (/^#[0-9a-f]{3,8}$/i.test(c.farbe || "")) this.style.setProperty("--abfahrt-farbe", c.farbe);
    else this.style.removeProperty("--abfahrt-farbe");
  }

  _inhalt(c, attr) {
    const jetzt = Date.now() / 1000;
    const alle = lesen(attr, jetzt);
    const gruppen = gruppieren(alle, c);
    const gewaehlt = this._wahl && (gruppen.find((g) => norm(g.name) === norm(this._wahl)) || { name: this._wahl, zuege: [] });
    const auswahl = gewaehlt ? gewaehlt.zuege : gruppen.flatMap((g) => g.zuege).sort((a, b) => a.ab - b.ab);
    const standort = c.standort || attr.station || "";
    // Endbahnhof und Wunschziel getrennt nach Zeit sortieren, damit Wunschziele oben bleiben
    const erste = (g) => (g.zuege.find((z) => !z.aus) || g.zuege[0])?.ab ?? Infinity;
    const zeilen = [...gruppen]
      .sort((a, b) => (b.wunsch ? 1 : 0) - (a.wunsch ? 1 : 0) || erste(a) - erste(b))
      .slice(0, c.anzahl || 8);
    return this._kopf(c, auswahl, gewaehlt, standort, jetzt) + zeilen.map((g) => this._zeile(g, gewaehlt, jetzt)).join("");
  }

  _kopf(c, zuege, gewaehlt, standort, jetzt) {
    const z = zuege.find((x) => !x.aus) || zuege[0];
    const ort = gewaehlt?.name || z?.ziel;
    const titel = `<div>${ort ? `Nächster Zug nach ${esc(ort)}` : "Nächste Züge"}<small>ab ${esc(standort)}${
      z && norm(z.ziel) !== norm(ort) ? `, Zug Richtung ${esc(z.ziel)}` : ""
    }</small></div>`;
    if (!z) return `<div class="kopf"><div class="titel">${titel}</div><div class="hinweis">Zurzeit keine Abfahrt gemeldet</div></div>`;

    const ausfall = z.aus ? null : zuege.find((x) => x.aus && x.ab < z.ab);
    const hinweise = [];
    if (ausfall) hinweise.push(`${esc(ausfall.zug)} um ${uhr(ausfall.plan)} fällt aus`);
    if (c.fussweg > 0 && !z.aus) {
      const los = Math.floor((z.ab - jetzt) / 60) - c.fussweg;
      hinweise.push(los > 0 ? `In ${los} Min. losgehen` : los === 0 ? "Jetzt losgehen" : "Zu Fuß kaum noch zu schaffen");
    }
    const rest = restzeit(z.ab, jetzt);
    return `<div class="kopf">
      <div class="titel"><ha-icon icon="mdi:train"></ha-icon>${titel}<span class="linie">${esc(z.zug)}</span></div>
      <div class="gross"><span class="zeit">${z.aus ? `<s>${uhr(z.plan)}</s>` : uhr(z.ab)}</span>${
        z.aus ? "" : `<span class="rest">${rest === "jetzt" ? rest : `in ${rest}`}</span>`
      }</div>
      <div class="info">${marke(z)}${z.verspaetung > 0 && !z.aus ? `<span>geplant <s>${uhr(z.plan)}</s></span>` : ""}${
        z.gleis ? `<b>Gleis ${esc(z.gleis)}${z.gleisNeu ? " (geändert)" : ""}</b>` : ""
      }</div>
      ${hinweise.map((h) => `<div class="hinweis">${h}</div>`).join("")}
    </div>`;
  }

  _zeile(g, gewaehlt, jetzt) {
    const aktiv = !!gewaehlt && norm(g.name) === norm(gewaehlt.name);
    const z = g.zuege[0];
    const knopf = (unter, rechts) =>
      `<button type="button" data-ort="${esc(g.name)}" aria-pressed="${aktiv}"><span class="ort"><b>${esc(g.name)}</b><span class="unter">${unter}</span></span><span class="rechts">${rechts}</span></button>`;
    if (!z) return knopf("Zurzeit keine Abfahrt gemeldet", "");
    const danach = g.zuege.slice(1, 4);
    const ersatz = z.aus && danach.find((x) => !x.aus);
    const unter = `<span class="linie">${esc(z.zug)}</span><span>${uhr(z.aus ? z.plan : z.ab)}${z.gleis ? `, Gleis ${esc(z.gleis)}` : ""}${
      ersatz ? `, nächster ${uhr(ersatz.ab)}` : ""
    }</span>`;
    const rechts = `<b>${z.aus ? `<s>${uhr(z.plan)}</s>` : restzeit(z.ab, jetzt)}</b>${marke(z)}`;
    const mehr =
      aktiv && danach.length
        ? `<div class="danach">${danach
            .map((x) => `<span><b>${uhr(x.ab)}</b> ${esc(x.zug)}, ${x.aus ? "fällt aus" : x.verspaetung > 0 ? `+${x.verspaetung} Min.` : "pünktlich"}</span>`)
            .join("")}</div>`
        : "";
    return knopf(unter, rechts) + mehr;
  }

  static getStubConfig(hass) {
    const id = Object.keys(hass.states).find((e) => e.startsWith("sensor.") && Array.isArray(hass.states[e].attributes.next_departures));
    return { entity: id || "" };
  }

  static getConfigForm() {
    const namen = {
      entity: "Sensor (db-infoscreen)",
      standort: "Name des Standorts",
      ziele: "Wunschziele (stehen oben)",
      nur_ziele: "Nur Wunschziele anzeigen",
      start_ziel: "Ziel beim Öffnen",
      anzahl: "Anzahl Orte in der Liste",
      fussweg: "Fußweg zum Bahnhof",
      farbe: "Farbe als Hex-Wert",
    };
    const hilfen = {
      standort: "Leer lassen, um den Bahnhof aus dem Sensor zu nehmen.",
      ziele: "Auch Zwischenhalte möglich, wenn der Sensor die Halte mitliefert.",
      start_ziel: "Leer lassen für den allgemein nächsten Zug.",
      fussweg: "0 blendet den Hinweis zum Losgehen aus.",
      farbe: "Zum Beispiel #0b5cad",
    };
    return {
      schema: [
        { name: "entity", required: true, selector: { entity: { filter: { domain: "sensor", integration: "db_infoscreen" } } } },
        { name: "standort", selector: { text: {} } },
        { name: "ziele", selector: { text: { multiple: true } } },
        { name: "nur_ziele", selector: { boolean: {} } },
        { name: "start_ziel", selector: { text: {} } },
        { name: "anzahl", default: 8, selector: { number: { min: 1, max: 30, mode: "box" } } },
        { name: "fussweg", selector: { number: { min: 0, max: 90, mode: "box", unit_of_measurement: "Min." } } },
        { name: "farbe", selector: { text: {} } },
      ],
      computeLabel: (s) => namen[s.name] || s.name,
      computeHelper: (s) => hilfen[s.name],
    };
  }
}

if (!customElements.get("abfahrt-karte")) customElements.define("abfahrt-karte", AbfahrtKarte);
window.customCards = window.customCards || [];
if (!window.customCards.some((k) => k.type === "abfahrt-karte"))
  window.customCards.push({
    type: "abfahrt-karte",
    name: "Abfahrt-Karte",
    description: "Nächste Züge mit Uhrzeit, Verspätung und Gleis. Ort antippen, um das Ziel zu wechseln.",
    preview: true,
  });
console.info(`Abfahrt-Karte ${VERSION}`);
