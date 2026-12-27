/**
 * Abfahrt-Karte für Home Assistant, Version 1.4.0
 * Züge: Sensor der Integration "db-infoscreen" (FaserF/ha-db_infoscreen).
 * Busse und Trams: Fahrplanauskunft des NVV (inoffizieller Zugang, wie ihn auch hafas-client nutzt).
 */
const VERSION = "1.4.0";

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
        echtzeit: true,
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
  if (norm(config.start_ziel) && !wunsch.some((w) => norm(w) === norm(config.start_ziel))) wunsch.unshift(config.start_ziel);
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

/* ---------- NVV ---------- */

const NVV_URL = "https://auskunft.nvv.de/auskunft/bin/app/mgate.exe";
const NVV_BASIS = {
  lang: "de",
  ver: "1.45",
  ext: "NVV.6.0",
  auth: { type: "AID", aid: "Kt8eNOH7qjVeSxNA" },
  client: { type: "IPH", id: "NVV", v: "5000300", name: "NVVMobilPROD_APPSTORE" },
};
const TAFEL_SEKUNDEN = 60;
const FAHRT_SEKUNDEN = 30;
const ZURUECK_SEKUNDEN = 120; // danach steht oben wieder das eingestellte Ziel

async function nvvAnfrage(meth, req) {
  const antwort = await fetch(NVV_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain" }, // JSON als Typ blockiert der NVV per CORS
    body: JSON.stringify({ ...NVV_BASIS, svcReqL: [{ meth, req }] }),
    signal: AbortSignal.timeout(15000),
  });
  if (!antwort.ok) throw new Error(`HTTP ${antwort.status}`);
  const daten = await antwort.json();
  const teil = daten.svcResL?.[0];
  if (!teil || teil.err !== "OK") throw new Error(teil?.errTxt || teil?.err || daten.err || "unbekannte Antwort");
  return teil.res;
}

/** NVV-Zeit "HHMMSS" oder "TTHHMMSS" (TT = Tage nach dem Fahrtdatum) in Unix-Sekunden. */
function nvvZeit(datum, zeit) {
  if (!datum || !zeit) return null;
  const t = zeit.padStart(8, "0");
  const n = (von, bis) => +t.slice(von, bis);
  return new Date(+datum.slice(0, 4), +datum.slice(4, 6) - 1, +datum.slice(6, 8) + n(0, 2), n(2, 4), n(4, 6), n(6, 8)).getTime() / 1000;
}

const linienNr = (name) => norm(name).replace(/^(bus|tram|ast)\s*/, "").replace(/\s+/g, "");
const zwei = (n) => String(n).padStart(2, "0");

/** Kodierte Streckenlinie in [Breite, Länge] umrechnen. */
function linieLesen(text) {
  const punkte = [];
  let i = 0;
  const summe = [0, 0];
  while (i < text.length) {
    for (const k of [0, 1]) {
      let wert = 0, schub = 0, b;
      do {
        b = text.charCodeAt(i++) - 63;
        wert |= (b & 31) << schub;
        schub += 5;
      } while (b >= 32);
      summe[k] += wert & 1 ? ~(wert >> 1) : wert >> 1;
    }
    punkte.push([summe[0] / 1e5, summe[1] / 1e5]);
  }
  return punkte;
}

function fahrtLesen(res, haltId) {
  const { journey: j, common: c } = res;
  const refs = c.polyL?.[j.polyG?.polyXL?.[0]];
  const halte = j.stopL.map((h) => {
    const ort = c.locL[h.locX];
    return {
      name: ort.name,
      id: ort.extId,
      pos: [ort.crd.y / 1e6, ort.crd.x / 1e6],
      an: nvvZeit(j.date, h.aTimeR || h.aTimeS),
      ab: nvvZeit(j.date, h.dTimeR || h.dTimeS),
      punkt: refs?.ppLocRefL?.find((r) => r.locX === h.locX)?.ppIdx,
    };
  });
  return {
    halte,
    linie: refs?.crdEncYX ? linieLesen(refs.crdEncYX) : halte.map((h) => h.pos),
    mitLinie: !!refs?.crdEncYX,
    echtzeit: j.stopL.some((h) => h.dTimeR || h.aTimeR),
    eigener: halte.findIndex((h) => h.id === haltId),
  };
}

/** Wo ist das Fahrzeug? Berechnet aus den (Echtzeit-)Zeiten der Halte, kein GPS. */
function fahrzeugOrt(f, jetzt) {
  const h = f.halte;
  if (jetzt < (h[0].ab ?? h[0].an)) return { i: 0, anteil: 0, start: true, pos: h[0].pos };
  let i = 0;
  while (i + 1 < h.length && (h[i + 1].an ?? h[i + 1].ab ?? Infinity) <= jetzt) i++;
  const ab = h[i].ab ?? h[i].an;
  if (i === h.length - 1 || jetzt <= ab) return { i, anteil: 0, pos: h[i].pos };
  const an = h[i + 1].an ?? h[i + 1].ab;
  const anteil = an > ab ? Math.min(1, (jetzt - ab) / (an - ab)) : 0;
  const [a, b] = [h[i].punkt, h[i + 1].punkt];
  const weg = f.mitLinie && a !== undefined && b > a ? f.linie.slice(a, b + 1) : [h[i].pos, h[i + 1].pos];
  const laenge = (p, q) => Math.hypot(q[0] - p[0], (q[1] - p[1]) * Math.cos((p[0] * Math.PI) / 180));
  let rest = anteil * weg.slice(1).reduce((s, p, k) => s + laenge(weg[k], p), 0);
  for (let k = 1; k < weg.length; k++) {
    const l = laenge(weg[k - 1], weg[k]);
    if (rest <= l) {
      const t = l ? rest / l : 0;
      return { i, anteil, pos: [0, 1].map((n) => weg[k - 1][n] + (weg[k][n] - weg[k - 1][n]) * t) };
    }
    rest -= l;
  }
  return { i, anteil, pos: h[i + 1].pos };
}

/** Lädt Abfahrten und Fahrtverlauf, solange die Karte sichtbar ist. */
class NvvQuelle {
  constructor(name, linien, mitHalten, melden) {
    Object.assign(this, { name, linien: linien.map(linienNr).filter(Boolean), mitHalten, melden });
    this.verlauf = new Map(); // Halte je Linie und Richtung
    this.tafelUm = this.fahrtUm = 0;
  }

  async takt(jid) {
    const jetzt = Date.now() / 1000;
    if (!this.laedtTafel && jetzt - this.tafelUm >= TAFEL_SEKUNDEN) {
      this.laedtTafel = true;
      this.tafelUm = jetzt;
      try {
        await this.tafelLaden(jetzt);
        this.fehler = null;
        this.stand = jetzt;
      } catch (e) {
        this.fehler = e.message;
      }
      this.laedtTafel = false;
      this.melden();
    }
    if (jid && !this.laedtFahrt && (jid !== this.fahrtId || jetzt - this.fahrtUm >= FAHRT_SEKUNDEN)) {
      this.laedtFahrt = true;
      if (jid !== this.fahrtId) this.fahrt = null;
      this.fahrtId = jid;
      this.fahrtUm = jetzt;
      try {
        this.fahrt = fahrtLesen(await nvvAnfrage("JourneyDetails", { jid, getPolyline: true }), this.halt.extId);
      } catch (e) {
        console.warn("Abfahrt-Karte: Fahrtverlauf nicht geladen:", e.message);
      }
      this.laedtFahrt = false;
      this.melden();
    }
  }

  async tafelLaden(jetzt) {
    if (!this.halt) {
      const r = await nvvAnfrage("LocMatch", { input: { loc: { type: "S", name: `${this.name}?` }, maxLoc: 1, field: "S" } });
      this.halt = r.match?.locL?.find((l) => l.type === "S");
      if (!this.halt) throw new Error(`Haltestelle „${this.name}“ nicht gefunden`);
    }
    const d = new Date(jetzt * 1000);
    const res = await nvvAnfrage("StationBoard", {
      type: "DEP",
      date: `${d.getFullYear()}${zwei(d.getMonth() + 1)}${zwei(d.getDate())}`,
      time: `${zwei(d.getHours())}${zwei(d.getMinutes())}00`,
      stbLoc: { type: "S", lid: `A=1@L=${this.halt.extId}@` },
      maxJny: 60,
      dur: 1439,
      jnyFltrL: [{ type: "PROD", mode: "INC", value: "2047" }],
    });
    const roh = (res.jnyL || [])
      .map((j) => {
        const h = j.stbStop;
        const name = (res.common.prodL[j.prodX]?.name || "").trim();
        const plan = nvvZeit(j.date, h.dTimeS);
        const echt = nvvZeit(j.date, h.dTimeR);
        return {
          jid: j.jid,
          ziel: j.dirTxt || "Unbekannt",
          zug: name,
          gleis: "",
          gleisNeu: false,
          aus: !!(h.dCncl || j.isCncl),
          halte: [],
          verspaetung: echt ? Math.round((echt - plan) / 60) : 0,
          echtzeit: !!echt,
          ab: echt || plan,
          plan,
        };
      })
      .filter((z) => z.ab && (!this.linien.length || this.linien.includes(linienNr(z.zug))));
    if (this.mitHalten) await this.halteLaden(roh);
    this.zuege = roh;
  }

  /** Zwischenhalte je Linie und Richtung einmal laden, damit Wunschziele unterwegs gefunden werden. */
  async halteLaden(zuege) {
    const schluessel = (z) => `${z.zug}|${z.ziel}`;
    const neu = new Map();
    for (const z of zuege) if (!this.verlauf.has(schluessel(z)) && !neu.has(schluessel(z))) neu.set(schluessel(z), z.jid);
    await Promise.all(
      [...neu].slice(0, 12).map(async ([k, jid]) => {
        try {
          const f = fahrtLesen(await nvvAnfrage("JourneyDetails", { jid, getPolyline: false }), this.halt.extId);
          this.verlauf.set(k, f.halte.slice(f.eigener + 1).map((h) => h.name));
        } catch {
          /* beim nächsten Abruf erneut versuchen */
        }
      }),
    );
    for (const z of zuege) z.halte = this.verlauf.get(schluessel(z)) || [];
  }

  aktuell(jetzt) {
    return (this.zuege || []).filter((z) => z.ab > jetzt - 30).sort((a, b) => a.ab - b.ab);
  }
}

/* ---------- Landkarte ---------- */

function landkarte(f, ort, breite) {
  const hoehe = 190;
  const ich = f.halte[f.eigener] || f.halte[f.halte.length - 1];
  const px = ([lat, lon], z) => {
    const g = 256 * 2 ** z;
    const s = Math.sin((lat * Math.PI) / 180);
    return [((lon + 180) / 360) * g, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * g];
  };
  let z = 16;
  for (; z > 8; z--) {
    const [a, b] = [px(ort.pos, z), px(ich.pos, z)];
    if (Math.abs(a[0] - b[0]) < breite - 90 && Math.abs(a[1] - b[1]) < hoehe - 90) break;
  }
  const [a, b] = [px(ort.pos, z), px(ich.pos, z)];
  const x0 = Math.round((a[0] + b[0]) / 2 - breite / 2);
  const y0 = Math.round((a[1] + b[1]) / 2 - hoehe / 2);
  const kacheln = [];
  for (let x = Math.floor(x0 / 256); x * 256 < x0 + breite; x++)
    for (let y = Math.floor(y0 / 256); y * 256 < y0 + hoehe; y++)
      kacheln.push(
        `<img alt="" src="https://basemaps.cartocdn.com/rastertiles/voyager/${z}/${x}/${y}.png" style="left:${x * 256 - x0}px;top:${y * 256 - y0}px">`,
      );
  const p = (pos) => px(pos, z).map((v, i) => (v - (i ? y0 : x0)).toFixed(1));
  const [bx, by] = p(ort.pos);
  const [ix, iy] = p(ich.pos);
  return `<div class="karte" role="img" aria-label="Landkarte mit Fahrzeug und Haltestelle ${esc(ich.name)}">${kacheln.join("")}
    <svg width="${breite}" height="${hoehe}"><polyline points="${f.linie.map((q) => p(q).join(",")).join(" ")}"></polyline>
    <circle class="ich" cx="${ix}" cy="${iy}" r="8"></circle></svg>
    <span class="wagen" style="left:${bx}px;top:${by}px"><ha-icon icon="mdi:bus"></ha-icon></span>
    <small>© OpenStreetMap, © CARTO</small></div>`;
}

const STIL = `
:host { display: block; --akzent: var(--abfahrt-farbe, #0b5cad); }
ha-card { display: block; overflow: hidden; color: var(--primary-text-color); font-variant-numeric: tabular-nums; }
.groesse { zoom: var(--abfahrt-groesse, 1); }
.rahmen { container-type: inline-size; }
button.balken { min-height: 60px; padding: 8px 16px; background: var(--akzent); color: #fff; border: 0; font-size: 13px; line-height: 1.3; }
button.balken:hover { background: var(--akzent); }
button.balken:focus-visible { outline-color: #ffd43b; }
.wohin { flex: 1; min-width: 0; }
.wohin b { display: block; font-size: 16px; overflow-wrap: anywhere; }
.zeit { flex: none; font-size: 28px; line-height: 1.1; font-weight: 800; letter-spacing: -0.5px; }
.rest, .los, .balken .marke { flex: none; white-space: nowrap; }
.wohin small { display: block; font-size: 13px; }
.balken .lang { display: none; }
.pfeil { flex: none; --mdc-icon-size: 22px; transition: transform 0.25s; }
[aria-expanded="true"] > .pfeil { transform: rotate(180deg); }
.inhalt { display: grid; grid-template-rows: 0fr; visibility: hidden; transition: grid-template-rows 0.28s ease, visibility 0.28s; }
.inhalt.auf { grid-template-rows: 1fr; visibility: visible; }
.inhalt:not(.auf) .inhalt { visibility: hidden; }
.inhalt > div { min-height: 0; min-width: 0; overflow: hidden; }
@media (prefers-reduced-motion: reduce) { .inhalt, .pfeil { transition: none; } }
@container (min-width: 600px) {
  .balken .lang { display: inline; }
  .balken small.lang { display: block; }
  .balken .kurztext { display: none; }
  .balken .rest { display: inline; font-size: 16px; font-weight: 700; }
  .balken .los { font-size: 14px; font-weight: 600; }
}
@container (max-width: 260px) {
  button.balken { flex-wrap: wrap; gap: 2px 8px; padding: 10px 14px; }
  .balken .symbol { --mdc-icon-size: 20px; }
  .balken .wohin b { font-size: 15px; }
  .balken .wohin small { display: none; }
  .balken .zeit { order: 1; flex: 1 0 100%; }
  .balken .rest { order: 2; display: inline; flex: 1; }
  .balken .marke { order: 3; }
  .abfahrt .in { display: none; }
  button.abfahrt { flex-wrap: wrap; gap: 2px 8px; }
}
.info { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; padding: 10px 16px 6px; font-size: 14px; }
.hinweis { font-weight: 600; }
.linie { flex: none; background: var(--akzent); color: #fff; font-weight: 700; font-size: 13px; padding: 2px 7px; border-radius: 5px; white-space: nowrap; }
.marke { display: inline-block; font-weight: 700; font-size: 13px; padding: 1px 7px; border-radius: 5px; white-space: nowrap; }
.ok { background: #d9f2e1; color: #115c2e; }
.spaet { background: #ffe48a; color: #3a2c00; }
.aus { background: #b3221b; color: #fff; }
button { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 10px; width: 100%; min-height: 44px; padding: 7px 16px; cursor: pointer; border-top: 1px solid var(--divider-color); }
button:hover, button[aria-pressed="true"] { background: var(--secondary-background-color); }
button:focus-visible { outline: 3px solid var(--akzent); outline-offset: -3px; }
.klappe { font-size: 14px; --mdc-icon-size: 20px; font-weight: 600; }
.klappe .kurz { flex: none; font-size: 14px; font-weight: 400; color: var(--secondary-text-color); }
.zurueck { font-size: 14px; --mdc-icon-size: 20px; font-weight: 600; }
.abfahrt .ziel { flex: 1; min-width: 0; font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }
.abfahrt .in { flex: none; font-size: 13px; color: var(--secondary-text-color); }
.abfahrt .um { flex: none; font-size: 15px; font-weight: 700; }
.abfahrt .linie { min-width: 50px; box-sizing: border-box; text-align: center; }
.ueber { padding: 9px 16px 5px; border-top: 1px solid var(--divider-color); font-size: 13px; font-weight: 600; color: var(--secondary-text-color); }
.ort { flex: 1; min-width: 0; }
.ort b { display: block; font-size: 15px; overflow-wrap: anywhere; }
.unter { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin-top: 2px; font-size: 13px; color: var(--secondary-text-color); }
.rechts { text-align: right; flex: none; }
.rechts b { display: block; font-size: 15px; margin-bottom: 2px; white-space: nowrap; }
.danach { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 16px 10px; background: var(--secondary-background-color); font-size: 14px; }
.danach span { background: var(--card-background-color); border-radius: 8px; padding: 6px 10px; }
.plan { background: #e3e7ec; color: #2c333b; }
.stand { padding: 10px 20px; font-size: 14px; }
.fahrt { padding: 4px 16px 12px; }
.fahrt p { margin: 0; font-size: 15px; font-weight: 700; line-height: 1.35; }
.fahrt p + p, .fahrt .quelle { margin-top: 2px; font-size: 13px; font-weight: 400; color: var(--secondary-text-color); }
.fahrt ol { list-style: none; margin: 10px 0 0; padding: 0; }
.fahrt li { position: relative; display: flex; gap: 12px; padding: 0 0 7px 34px; font-size: 14px; line-height: 1.3; }
.fahrt li span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.fahrt li::before { content: ""; position: absolute; left: 11px; top: 8px; bottom: -8px; width: 4px; background: var(--akzent); }
.fahrt li:last-child { padding-bottom: 0; font-weight: 700; }
.fahrt li:last-child::before { display: none; }
.fahrt li::after { content: ""; position: absolute; left: 7px; top: 4px; width: 8px; height: 8px; border: 2px solid var(--akzent); border-radius: 50%; background: var(--card-background-color); }
.fahrt li:last-child::after { background: var(--akzent); }
.fahrt li.luecke { color: var(--secondary-text-color); font-size: 14px; }
.fahrt li.luecke::after { display: none; }
.wagen { position: absolute; z-index: 1; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; background: #ffd43b; color: #2b2100; --mdc-icon-size: 18px; transform: translate(-50%, -50%); box-shadow: 0 1px 4px #0006; }
.fahrt li > .wagen { flex: none; left: 13px; }
button.knopf { display: inline-flex; justify-content: center; width: auto; min-height: 44px; margin-top: 10px; padding: 6px 14px; border: 1px solid var(--divider-color); border-radius: 8px; font-size: 14px; font-weight: 600; }
.karte { position: relative; height: 190px; overflow: hidden; background: #dfe5ea; }
.karte img { position: absolute; width: 256px; height: 256px; }
.karte svg { position: absolute; inset: 0; }
.karte polyline { fill: none; stroke: var(--akzent); stroke-width: 5; stroke-linejoin: round; opacity: 0.8; }
.karte .ich { fill: #fff; stroke: var(--akzent); stroke-width: 5; }
.karte small { position: absolute; right: 0; bottom: 0; padding: 1px 6px; background: #ffffffd9; color: #333; font-size: 11px; }
.leer { padding: 20px; line-height: 1.5; }
`;

const marke = (z) =>
  z.aus
    ? '<span class="marke aus">Fällt aus</span>'
    : !z.echtzeit
      ? '<span class="marke plan">laut Plan</span>'
      : z.verspaetung > 0
        ? `<span class="marke spaet">+${z.verspaetung} Min.</span>`
        : z.verspaetung < 0
          ? `<span class="marke spaet">${-z.verspaetung} Min. früher</span>`
          : '<span class="marke ok">pünktlich</span>';
const markeText = (z) => marke(z).replace(/<[^>]+>/g, "").replace("Fällt", "fällt");

/** Passende Bezeichnung und Symbol zur Linie. */
function art(z) {
  const n = norm(z?.zug);
  if (/^tram/.test(n)) return ["Nächste Tram", "mdi:tram"];
  if (/^(bus|ast|n?\d)/.test(n)) return ["Nächster Bus", "mdi:bus"];
  return ["Nächster Zug", "mdi:train"];
}

class AbfahrtKarte extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._wahl = null;
    this._offen = {};
    this.shadowRoot.addEventListener("click", (e) => {
      const klappe = e.target.closest("[data-klappe]")?.dataset.klappe;
      if (klappe) {
        this._umklappen(klappe, e.target.closest("[data-klappe]"));
        return;
      }
      if (e.target.closest("[data-karte]")) {
        this._karteAuf = !this._karteAuf;
        this._zeichnen();
        return;
      }
      const knopf = e.target.closest("button[data-ort]");
      if (!knopf) return;
      const start = this._config.start_ziel || null;
      this._wahl = norm(this._wahl) === norm(knopf.dataset.ort) ? start : knopf.dataset.ort;
      this._wahlUm = Date.now();
      this._zeichnen();
      this._laden();
    });
  }

  /** Erst am vorhandenen Element umschalten, damit es weich gleitet, dann neu zeichnen. */
  _umklappen(id, knopf) {
    const auf = (this._offen[id] = !this._offen[id]);
    knopf.setAttribute("aria-expanded", auf);
    knopf.nextElementSibling?.classList.toggle("auf", auf);
    if (id === "alles" && !auf) this._wahl = this._config.start_ziel || null;
    clearTimeout(this._nachher);
    this._nachher = setTimeout(() => {
      this._html = null;
      this._zeichnen();
      this._laden();
    }, 320);
    if (auf) {
      this._kopfJid = this._naechsteJid;
      this._laden();
    }
  }

  setConfig(config) {
    if (!config) throw new Error("Konfiguration fehlt");
    if (this._config?.offen !== config.offen || !this._config) this._offen.alles = !!config.offen;
    this._config = { ...config, ziele: [].concat(config.ziele || []), linien: [].concat(config.linien || []).map(String) };
    const c = this._config;
    const mitHalten = c.ziele.some(norm) || !!norm(c.start_ziel);
    const schluessel = norm(c.haltestelle) && JSON.stringify([norm(c.haltestelle), c.linien, mitHalten]);
    if (schluessel !== this._nvvSchluessel) {
      this._nvvSchluessel = schluessel;
      this._nvv = null;
      clearTimeout(this._warten);
      if (schluessel) {
        const quelle = new NvvQuelle(c.haltestelle, c.linien, mitHalten, () => {
          if (this._nvv !== quelle) return;
          this._zeichnen();
          this._laden();
        });
        this._nvv = quelle;
        this._warten = setTimeout(() => this._laden(), 700); // im Editor nicht bei jedem Buchstaben abfragen
      }
    }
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
    clearInterval(this._uhr);
    this._uhr = setInterval(() => {
      this._zeichnen();
      this._laden();
    }, 10000);
    this._zeichnen();
  }

  _laden() {
    if (!this._nvv || !this.isConnected || document.visibilityState === "hidden") return;
    this._nvv.takt(this._kopfJid);
  }

  disconnectedCallback() {
    clearInterval(this._uhr);
  }

  getCardSize() {
    return this._offen.alles ? 3 + (this._config?.anzahl || 5) : 1;
  }

  /** Abschnitte-Ansicht: darf halb so breit werden, die Höhe folgt dem Inhalt. */
  getGridOptions() {
    return { columns: 12, min_columns: 4, rows: "auto" };
  }

  _groesse() {
    return Math.min(150, Math.max(60, +this._config.groesse || 100)) / 100;
  }

  _leer(text) {
    return `<div class="leer">${esc(text)}</div>`;
  }

  _zeichnen() {
    if (!this._config || !this._hass) return;
    const c = this._config;
    let inhalt;
    this._kopfJid = null;
    if (c.start_ziel && this._wahl !== c.start_ziel && Date.now() - this._wahlUm > ZURUECK_SEKUNDEN * 1000) this._wahl = c.start_ziel;
    if (this._nvv) inhalt = this._nvvInhalt(c);
    else if (!c.entity) inhalt = this._leer("Bitte im Editor eine NVV-Haltestelle eintragen oder den Sensor von db-infoscreen auswählen.");
    else if (!this._stand) inhalt = this._leer(`Sensor ${c.entity} wurde nicht gefunden.`);
    else if (!Array.isArray(this._stand.attributes.next_departures))
      inhalt = this._leer(`${c.entity} enthält keine Abfahrten. Bitte den Abfahrten-Sensor von db-infoscreen wählen.`);
    else inhalt = this._inhalt(c, lesen(this._stand.attributes, Date.now() / 1000), this._stand.attributes.station);

    const html = `<style>${STIL}</style><ha-card><div class="groesse">${inhalt}</div></ha-card>`;
    if (html === this._html) return;
    this._html = html;
    const fokus = this.shadowRoot.activeElement?.dataset?.key;
    this.shadowRoot.innerHTML = html;
    if (fokus !== undefined)
      [...this.shadowRoot.querySelectorAll("button")].find((b) => b.dataset.key === fokus)?.focus();
    this.style.setProperty("--abfahrt-groesse", this._groesse());
    if (/^#[0-9a-f]{3,8}$/i.test(c.farbe || "")) this.style.setProperty("--abfahrt-farbe", c.farbe);
    else this.style.removeProperty("--abfahrt-farbe");
  }

  _nvvInhalt(c) {
    const n = this._nvv;
    if (!n.zuege) return this._leer(n.fehler ? `NVV: ${n.fehler}` : "Abfahrten werden geladen …");
    const alt = n.fehler ? `<div class="stand">NVV nicht erreichbar, Stand ${uhr(n.stand)}</div>` : "";
    return this._inhalt(c, n.aktuell(Date.now() / 1000), n.halt.name) + alt;
  }

  /** Wo ist der Bus? Halte bis zur eigenen Haltestelle, auf Wunsch mit Landkarte. */
  _fahrt(z, jetzt) {
    if (!z?.jid || z.aus) return "";
    const f = this._nvv?.fahrtId === z.jid && this._nvv.fahrt;
    if (!f || f.eigener < 0) return "";
    const ort = fahrzeugOrt(f, jetzt);
    const ziel = f.eigener;
    const noch = ziel - ort.i;
    const wer = /^tram/i.test(z.zug) ? "Die Tram" : /^(bus|ast)/i.test(z.zug) ? "Der Bus" : "Das Fahrzeug";
    const n = (i) => esc(f.halte[i].name);
    let text;
    if (ort.start) text = `${wer} startet um ${uhr(f.halte[0].ab)} an ${n(0)}`;
    else if (noch <= 0) text = `${wer} ist an deiner Haltestelle`;
    else if (ort.anteil > 0) text = `${wer} ist zwischen ${n(ort.i)} und ${n(ort.i + 1)}`;
    else text = `${wer} ist an ${n(ort.i)}`;
    const halte = noch > 0 ? `<p>Noch ${noch} ${noch === 1 ? "Halt" : "Halte"} bis zu dir</p>` : "";
    let liste = "";
    if (noch > 0) {
      const ids = Array.from({ length: noch + 1 }, (_, k) => ort.i + k);
      const kurz = ids.length > 7 ? [...ids.slice(0, 2), null, ...ids.slice(-3)] : ids;
      const wagen = (oben) => `<span class="wagen" style="top:${oben}px"><ha-icon icon="${art(z)[1]}"></ha-icon></span>`;
      liste = `<ol>${kurz
        .map((i) =>
          i === null
            ? `<li class="luecke"><span>${ids.length - 5} weitere Halte</span></li>`
            : `<li>${i === ort.i ? wagen(9 + Math.round(ort.anteil * 22)) : ""}<span>${n(i)}</span>${uhr(f.halte[i].ab ?? f.halte[i].an)}</li>`,
        )
        .join("")}</ol>`;
    }
    const breite = Math.max(260, Math.round((this.clientWidth || 400) / this._groesse()));
    return `<div class="fahrt"><p>${text}</p>${halte}${liste}
      <button type="button" class="knopf" data-karte data-key="karte" aria-expanded="${!!this._karteAuf}">${this._karteAuf ? "Landkarte schließen" : "Auf der Landkarte zeigen"}</button>
      <div class="quelle">${f.echtzeit ? "Berechnet aus Echtzeitdaten des NVV, kein GPS" : "Berechnet nach Fahrplan, zurzeit keine Echtzeitdaten"}</div></div>${
        this._karteAuf ? landkarte(f, ort, breite) : ""
      }`;
  }

  _inhalt(c, alle, bahnhof) {
    const jetzt = Date.now() / 1000;
    const gruppen = gruppieren(alle, c);
    const gewaehlt = this._wahl && (gruppen.find((g) => norm(g.name) === norm(this._wahl)) || {
        name: this._wahl,
        zuege: alle.filter((z) => norm(z.ziel) === norm(this._wahl)),
      });
    const auswahl = gewaehlt ? gewaehlt.zuege : [...new Set(gruppen.flatMap((g) => g.zuege))].sort((a, b) => a.ab - b.ab);
    const standort = c.standort || bahnhof || "";
    const kopfZug = auswahl.find((z) => !z.aus) || auswahl[0];
    this._naechsteJid = kopfZug?.jid || null;
    this._kopfJid = this._offen.alles ? this._naechsteJid : null; // zugeklappt keine Fahrtdetails abfragen
    if (c.start_ziel) return this._mitZiel(c, alle, gruppen, gewaehlt, auswahl, kopfZug, standort, jetzt);
    // Endbahnhof und Wunschziel getrennt nach Zeit sortieren, damit Wunschziele oben bleiben
    const erste = (g) => (g.zuege.find((z) => !z.aus) || g.zuege[0])?.ab ?? Infinity;
    const zeilen = [...gruppen]
      .sort((a, b) => (b.wunsch ? 1 : 0) - (a.wunsch ? 1 : 0) || erste(a) - erste(b))
      .slice(0, c.anzahl || 5);
    return this._huelle(
      this._kopf(c, auswahl, gewaehlt, standort, jetzt),
      this._fahrtKlappe(kopfZug, jetzt) + zeilen.map((g) => this._zeile(g, gewaehlt, jetzt)).join(""),
    );
  }

  /** Festes Ziel oben, Fahrplan zum Aufklappen, darunter alle Abfahrten nach Uhrzeit. */
  _mitZiel(c, alle, gruppen, gewaehlt, auswahl, kopfZug, standort, jetzt) {
    const zurueck =
      norm(gewaehlt.name) !== norm(c.start_ziel)
        ? `<button type="button" class="zurueck" data-ort="${esc(c.start_ziel)}" data-key="zurueck"><ha-icon icon="mdi:arrow-left"></ha-icon>Zurück zu ${esc(c.start_ziel)}</button>`
        : "";
    const erlaubt = c.nur_ziele ? new Set(gruppen.flatMap((g) => g.zuege)) : null;
    const naechste = alle.filter((z) => !erlaubt || erlaubt.has(z)).slice(0, c.anzahl || 5);
    const zeilen = naechste
      .map((z) => {
        const aktiv = !!zurueck && norm(z.ziel) === norm(gewaehlt.name);
        return `<button type="button" data-ort="${esc(z.ziel)}" data-key="${esc(`${z.zug}|${z.ziel}|${z.plan}`)}" class="abfahrt" aria-pressed="${aktiv}"><span class="linie">${esc(z.zug)}</span><span class="ziel">${esc(z.ziel)}</span><span class="in">${z.gleis ? `Gl. ${esc(z.gleis)}` : z.aus ? "" : restzeit(z.ab, jetzt)}</span>${z.aus || (z.echtzeit && z.verspaetung) ? marke(z) : ""}<span class="um">${z.aus ? `<s>${uhr(z.plan)}</s>` : uhr(z.ab)}</span></button>`;
      })
      .join("");
    return this._huelle(
      this._kopf(c, auswahl, gewaehlt, standort, jetzt),
      `${zurueck}${this._fahrtKlappe(kopfZug, jetzt)}<div class="ueber">Nächste Abfahrten ab ${esc(standort)}</div>${zeilen || this._leer("Zurzeit keine Abfahrt gemeldet")}`,
    );
  }

  _huelle({ balken, info }, rest) {
    const auf = !!this._offen.alles;
    return `<div class="rahmen"><button type="button" class="balken" data-klappe="alles" data-key="balken" aria-expanded="${auf}">${balken}<ha-icon class="pfeil" icon="mdi:chevron-down"></ha-icon></button><div class="inhalt${auf ? " auf" : ""}"><div>${info}${rest}</div></div></div>`;
  }

  _klappe(id, titel, kurz, inhalt) {
    const auf = !!this._offen[id];
    return `<button type="button" class="klappe" data-klappe="${id}" data-key="klappe-${id}" aria-expanded="${auf}"><span class="ort">${esc(titel)}</span><span class="kurz">${esc(kurz)}</span><ha-icon class="pfeil" icon="mdi:chevron-down"></ha-icon></button><div class="inhalt${auf ? " auf" : ""}"><div>${inhalt}</div></div>`;
  }

  _fahrtKlappe(z, jetzt) {
    const inhalt = this._fahrt(z, jetzt);
    if (!inhalt) return "";
    const f = this._nvv.fahrt;
    const ort = fahrzeugOrt(f, jetzt);
    const noch = f.eigener - ort.i;
    const kurz = ort.start ? `startet ${uhr(f.halte[0].ab)}` : noch > 0 ? `noch ${noch} ${noch === 1 ? "Halt" : "Halte"}` : "ist da";
    return this._klappe("fahrt", "Fahrplan und Standort", kurz, inhalt);
  }

  _kopf(c, zuege, gewaehlt, standort, jetzt) {
    const z = zuege.find((x) => !x.aus) || zuege[0];
    const ort = gewaehlt?.name || z?.ziel;
    const [naechster, symbol] = art(z || { zug: this._nvv ? "Bus" : "" });
    const icon = `<ha-icon class="symbol" icon="${symbol}"></ha-icon>`;
    if (!z)
      return {
        balken: `${icon}<span class="wohin"><b>${esc(ort || "Nächste Abfahrten")}</b><span>Zurzeit keine Abfahrt gemeldet</span></span>`,
        info: "",
      };
    const richtung = norm(z.ziel) !== norm(ort) ? `, Richtung ${esc(z.ziel)}` : "";
    const rest = z.aus ? "" : restzeit(z.ab, jetzt);
    const inRest = !rest || rest === "jetzt" ? rest : `in ${rest}`;
    const gleis = z.gleis ? `Gleis ${esc(z.gleis)}${z.gleisNeu ? " (geändert)" : ""}` : "";
    let los = "";
    if (c.fussweg > 0 && !z.aus) {
      const min = Math.floor((z.ab - jetzt) / 60) - c.fussweg;
      los = min > 0 ? `In ${min} Min. losgehen` : min === 0 ? "Jetzt losgehen" : "Zu Fuß kaum noch zu schaffen";
    }
    const ausfall = z.aus ? null : zuege.find((x) => x.aus && x.ab < z.ab);
    const kurz = [esc(z.zug), inRest, gleis].filter(Boolean).join(", ");
    return {
      balken: `${icon}<span class="wohin"><b><span class="lang">${naechster} nach </span>${esc(ort)}</b><small class="kurztext">${kurz}</small><small class="lang">${esc(z.zug)} ab ${esc(standort)}${richtung}${gleis && `, ${gleis}`}</small>${
        ausfall ? `<span class="marke aus">${uhr(ausfall.plan)} fällt aus</span>` : ""
      }</span>${los ? `<span class="los lang">${los}</span>` : ""}${marke(z)}${inRest ? `<span class="rest lang">${inRest}</span>` : ""}<span class="zeit">${z.aus ? `<s>${uhr(z.plan)}</s>` : uhr(z.ab)}</span>`,
      info: `<div class="info"><span>ab ${esc(standort)}${richtung}</span>${z.verspaetung !== 0 && !z.aus ? `<span>geplant <s>${uhr(z.plan)}</s></span>` : ""}${
        los ? `<span class="hinweis">${los}</span>` : ""
      }</div>`,
    };
  }

  _zeile(g, gewaehlt, jetzt) {
    const aktiv = !!gewaehlt && norm(g.name) === norm(gewaehlt.name);
    const z = g.zuege[0];
    const knopf = (unter, rechts) =>
      `<button type="button" data-ort="${esc(g.name)}" data-key="ort-${esc(g.name)}" aria-pressed="${aktiv}"><span class="ort"><b>${esc(g.name)}</b><span class="unter">${unter}</span></span><span class="rechts">${rechts}</span></button>`;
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
            .map((x) => `<span><b>${uhr(x.ab)}</b> ${esc(x.zug)}, ${markeText(x)}</span>`)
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
      haltestelle: "NVV-Haltestelle (Bus und Tram)",
      linien: "Nur diese Linien",
      entity: "Sensor für Züge (db-infoscreen)",
      standort: "Name des Standorts",
      ziele: "Wunschziele (stehen oben)",
      nur_ziele: "Nur Wunschziele anzeigen",
      start_ziel: "Ziel, das immer oben steht",
      anzahl: "Anzahl Einträge in der Liste",
      fussweg: "Fußweg",
      offen: "Beim Öffnen schon aufgeklappt",
      groesse: "Größe",
      farbe: "Farbe als Hex-Wert",
    };
    const hilfen = {
      haltestelle: "Mit Ort eingeben, zum Beispiel Kassel Königsplatz. Hat Vorrang vor dem Sensor.",
      linien: "Nur für die NVV-Haltestelle, zum Beispiel 10. Leer lassen für alle.",
      entity: "Nur nötig, wenn keine NVV-Haltestelle eingetragen ist.",
      standort: "Leer lassen für den Namen der Haltestelle oder des Bahnhofs.",
      ziele: "Auch Zwischenhalte möglich, wenn der Sensor die Halte mitliefert.",
      start_ziel: "Darunter folgen dann alle Abfahrten nach Uhrzeit. Leer lassen für die Liste nach Orten.",
      fussweg: "0 blendet den Hinweis zum Losgehen aus.",
      farbe: "Zum Beispiel #0b5cad",
    };
    return {
      schema: [
        { name: "haltestelle", selector: { text: {} } },
        { name: "linien", selector: { text: { multiple: true } } },
        { name: "entity", selector: { entity: { filter: { domain: "sensor", integration: "db_infoscreen" } } } },
        { name: "standort", selector: { text: {} } },
        { name: "ziele", selector: { text: { multiple: true } } },
        { name: "nur_ziele", selector: { boolean: {} } },
        { name: "start_ziel", selector: { text: {} } },
        { name: "anzahl", default: 5, selector: { number: { min: 1, max: 30, mode: "box" } } },
        { name: "fussweg", selector: { number: { min: 0, max: 90, mode: "box", unit_of_measurement: "Min." } } },
        { name: "offen", selector: { boolean: {} } },
        { name: "groesse", default: 100, selector: { number: { min: 60, max: 150, step: 5, mode: "slider", unit_of_measurement: "%" } } },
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
    name: "Abfahrten",
    description: "Nächste Busse und Züge mit Uhrzeit und Verspätung. Ort antippen, um das Ziel zu wechseln.",
    preview: true,
  });
console.info(`Abfahrt-Karte ${VERSION}`);
