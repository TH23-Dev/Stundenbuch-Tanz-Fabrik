import React, { useEffect, useMemo, useState } from "react";
import { supabase } from "./supabaseClient";
import { C, eingabeStil } from "./theme";
import { Tag, Knopf, Kennzahl, karteStil } from "./ui";
import { iso, wochentag, monatsGrenzenFuer, aktuellerMonat, datumLabel, datumVoll, istVergangen } from "./lib/datum";
import { std, chf } from "./lib/lohn";
import { satzAmDatum } from "./lib/saetze";
import { anlassRelevant, anlassUnbest } from "./lib/anlaesse";
import { speichereLektionStatus } from "./lib/lektionen";

const KURS_FELDER = "id,wochentag,zeit,dauer_min,bezeichnung,standort_code,lehrer_id,ansatz,gueltig_von,gueltig_bis";
const LEHRER_FELDER = "id,vorname,nachname,satz,vertretungssatz,aktiv,r_lehrer";

export default function Backoffice({ session }) {
  const [monat, setMonat] = useState(aktuellerMonat());
  const [laden, setLaden] = useState(true);
  const [ladeFehler, setLadeFehler] = useState("");
  const [aktionFehler, setAktionFehler] = useState("");

  const [orte, setOrte] = useState({});
  const [lehrerListe, setLehrerListe] = useState([]);
  const [kurse, setKurse] = useState([]);
  const [overrides, setOverrides] = useState({});
  const [zusatzListe, setZusatzListe] = useState([]);
  const [anlaesseListe, setAnlaesseListe] = useState([]);
  const [anlassTeilnehmerListe, setAnlassTeilnehmerListe] = useState([]);
  const [abschluss, setAbschluss] = useState(null);
  const [satzHistorie, setSatzHistorie] = useState([]);

  const [neueZusatz, setNeueZusatz] = useState({ lehrerId: "", typ: "Spesen", betrag: "", text: "" });
  const [zeigeUnbestaetigt, setZeigeUnbestaetigt] = useState(false);
  const [vorschauModus, setVorschauModus] = useState(false);
  const [vorschauBis, setVorschauBis] = useState(""); // leer = bis Monatsende

  const { jahr, monatIndex, tageImMonat, von, bis } = useMemo(() => monatsGrenzenFuer(monat), [monat]);
  const monatGesperrt = !!abschluss;

  // Ein Stichtag gilt nur für den Monat, in dem er gewählt wurde.
  useEffect(() => {
    setVorschauBis("");
  }, [monat]);

  useEffect(() => {
    let aktiv = true;

    async function laden() {
      setLaden(true);
      setLadeFehler("");
      setAktionFehler("");

      const [
        { data: orteData, error: e1 },
        { data: lehrerData, error: e2 },
        { data: kurseData, error: e3 },
        { data: statusData, error: e4 },
        { data: zusatzData, error: e5 },
        { data: abschlussData, error: e6 },
        { data: historieData, error: e7 },
        { data: anlaesseData, error: e8 },
      ] = await Promise.all([
        supabase.from("standorte").select("code,name"),
        supabase.from("lehrer").select(LEHRER_FELDER).order("nachname"),
        supabase.from("kurse").select(KURS_FELDER),
        supabase.from("lektion_status").select("kurs_id,datum,ist_lehrer,status,bemerkung").gte("datum", von).lte("datum", bis),
        supabase.from("zusatzpositionen").select("id,lehrer_id,typ,betrag,bemerkung").eq("monat", monat),
        supabase.from("monatsabschluss").select("monat,abgeschlossen_am").eq("monat", monat).maybeSingle(),
        supabase.from("lehrer_saetze").select("lehrer_id,satz,vertretungssatz,gueltig_von"),
        supabase.from("anlaesse").select("id,datum,zeit,titel,standort_code,typ,pauschale,lehrer_id,status").gte("datum", von).lte("datum", bis),
      ]);
      if (!aktiv) return;

      const fehler = e1 || e2 || e3 || e4 || e5 || e6 || e7 || e8;
      if (fehler) {
        setLadeFehler(fehler.message);
        setLaden(false);
        return;
      }
      setSatzHistorie(historieData || []);
      setAnlaesseListe(anlaesseData || []);

      const anlassIds = (anlaesseData || []).map((a) => a.id);
      if (anlassIds.length > 0) {
        const { data: teilnehmerData, error: e9 } = await supabase
          .from("anlass_teilnehmer")
          .select("id,anlass_id,lehrer_id,betrag")
          .in("anlass_id", anlassIds);
        if (!aktiv) return;
        if (e9) {
          setLadeFehler(e9.message);
          setLaden(false);
          return;
        }
        setAnlassTeilnehmerListe(teilnehmerData || []);
      } else {
        setAnlassTeilnehmerListe([]);
      }

      const orteMap = {};
      (orteData || []).forEach((o) => (orteMap[o.code] = o.name));
      const oMap = {};
      (statusData || []).forEach((s) => (oMap[`${s.kurs_id}|${s.datum}`] = s));

      setOrte(orteMap);
      setLehrerListe(lehrerData || []);
      setKurse(kurseData || []);
      setOverrides(oMap);
      setZusatzListe(zusatzData || []);
      setAbschluss(abschlussData || null);
      setNeueZusatz((z) => ({ ...z, lehrerId: z.lehrerId || (lehrerData || []).find((p) => p.r_lehrer)?.id || "" }));
      setLaden(false);
    }

    laden();
    return () => {
      aktiv = false;
    };
  }, [monat, von, bis]);

  const kurseById = useMemo(() => {
    const m = {};
    kurse.forEach((k) => (m[k.id] = k));
    return m;
  }, [kurse]);
  const lehrerById = useMemo(() => {
    const m = {};
    lehrerListe.forEach((p) => (m[p.id] = p));
    return m;
  }, [lehrerListe]);
  const K = (id) => kurseById[id];
  const P = (id) => lehrerById[id];
  const name = (id) => {
    const p = P(id);
    return p ? `${p.vorname} ${p.nachname}` : "—";
  };
  const lehrpersonen = lehrerListe.filter((p) => p.r_lehrer && p.aktiv);

  const lektionen = useMemo(() => {
    const liste = [];
    for (let t = 1; t <= tageImMonat; t++) {
      const d = new Date(jahr, monatIndex, t, 12);
      const datum = iso(d);
      const wt = wochentag(d);
      kurse.forEach((k) => {
        if (k.wochentag !== wt) return;
        if (k.gueltig_von > datum) return;
        if (k.gueltig_bis && k.gueltig_bis < datum) return;
        const key = `${k.id}|${datum}`;
        const o = overrides[key];
        const istLehrer = o ? o.ist_lehrer : k.lehrer_id;
        const status = o?.status || "geplant";
        const bemerkung = o?.bemerkung || "";
        liste.push({ id: key, kursId: k.id, datum, sollLehrer: k.lehrer_id, istLehrer, status, bemerkung });
      });
    }
    return liste.sort((a, b) => a.datum.localeCompare(b.datum) || K(a.kursId).zeit.localeCompare(K(b.kursId).zeit));
  }, [kurse, overrides, jahr, monatIndex, tageImMonat]);

  const vergangen = (l) => istVergangen(l.datum, K(l.kursId).zeit, K(l.kursId).dauer_min);
  const istVertretung = (l) => l.istLehrer && l.istLehrer !== l.sollLehrer;
  // "Unbestätigt" bleibt immer streng: bereits vergangen, aber niemand hat
  // bestätigt -- das soll der Vorschau-Modus unten NIE verschleiern.
  const unbest = (l) => l.status === "geplant" && vergangen(l) && !!l.istLehrer;
  // Regel 6 (korrigiert): nur bestätigte ("gehalten") Lektionen zählen für den Lohn.
  // Ausnahme im Vorschau-Modus: noch nicht stattgefundene, aber geplante
  // Lektionen (status "geplant" und noch NICHT vergangen) werden dann so
  // gerechnet, als fänden sie statt -- für einen Export vor Monatsende.
  // Bereits vergangene, vergessene Bestätigungen ("unbest") zählen dabei
  // bewusst weiterhin NICHT mit, die müssen aktiv nachverfolgt werden.
  // Optional mit Stichtag ("bis und mit"): geplante Lektionen NACH diesem Datum
  // zählen nicht, z.B. Export am 16.12. mit Weihnachtsferien ab 20.12. Bereits
  // bestätigte Lektionen (gehalten) zählen immer, unabhängig vom Stichtag.
  const vorschauZaehlt = (l) =>
    vorschauModus && l.status === "geplant" && !vergangen(l) && (!vorschauBis || l.datum <= vorschauBis);
  const relevant = (l) => (l.status === "gehalten" || vorschauZaehlt(l)) && !!l.istLehrer;
  const stdFn = (l) => std(K(l.kursId).dauer_min);
  const satz = (l) => {
    if (!l.istLehrer) return 0;
    if (istVertretung(l)) return satzAmDatum(satzHistorie, l.istLehrer, l.datum, "vertretungssatz");
    const k = K(l.kursId);
    if (k.ansatz != null) return k.ansatz;
    return satzAmDatum(satzHistorie, l.istLehrer, l.datum, "satz");
  };
  const lohn = (l) => (relevant(l) ? stdFn(l) * satz(l) : 0);

  // Bestätigte Anlässe fliessen automatisch als Zusatzposition ein (Etappe 6) —
  // nicht löschbar hier, das läuft über den Anlass selbst ("Fällt aus").
  // Zusätzlich zugeteilte Lehrpersonen (anlass_teilnehmer) fliessen mit
  // ihrem eigenen Betrag genauso ein, sobald der Anlass bestätigt ist.
  const anlassAlsZusatz = useMemo(() => {
    const relevanteAnlaesse = anlaesseListe.filter(anlassRelevant);
    const haupt = relevanteAnlaesse.map((a) => ({
      id: "anl-" + a.id,
      lehrer_id: a.lehrer_id,
      typ: a.typ,
      betrag: a.pauschale,
      bemerkung: `${a.titel} · ${datumLabel(a.datum)}`,
      auto: true,
    }));
    const anlaesseById = {};
    relevanteAnlaesse.forEach((a) => (anlaesseById[a.id] = a));
    const weitere = anlassTeilnehmerListe
      .filter((t) => anlaesseById[t.anlass_id])
      .map((t) => {
        const a = anlaesseById[t.anlass_id];
        return {
          id: "anlt-" + t.id,
          lehrer_id: t.lehrer_id,
          typ: a.typ,
          betrag: t.betrag,
          bemerkung: `${a.titel} · ${datumLabel(a.datum)}`,
          auto: true,
        };
      });
    return [...haupt, ...weitere];
  }, [anlaesseListe, anlassTeilnehmerListe]);
  const alleZusatz = useMemo(() => [...zusatzListe, ...anlassAlsZusatz], [zusatzListe, anlassAlsZusatz]);

  // Anlässe, die schon stattgefunden haben, aber noch nicht bestätigt sind:
  // sie fliessen NICHT in Abrechnung und Export ein. Bisher fiel das nirgends
  // auf (die Spalte "Unbestätigt" zählte nur Lektionen), ein ganzes Camp fehlte
  // deshalb unbemerkt im Lohnfile. Mit allen Beteiligten (Haupt und Team).
  const unbestaetigteAnlaesse = useMemo(
    () =>
      anlaesseListe
        .filter(anlassUnbest)
        .map((a) => {
          const beteiligte = [
            { rolle: "Haupt", lehrer_id: a.lehrer_id, betrag: Number(a.pauschale) },
            ...anlassTeilnehmerListe
              .filter((t) => t.anlass_id === a.id)
              .map((t) => ({ rolle: "Team", lehrer_id: t.lehrer_id, betrag: Number(t.betrag) })),
          ];
          return { a, beteiligte, summe: beteiligte.reduce((s, b) => s + b.betrag, 0) };
        })
        .sort((x, y) => x.a.datum.localeCompare(y.a.datum)),
    [anlaesseListe, anlassTeilnehmerListe]
  );
  const unbestAnlaesseSumme = unbestaetigteAnlaesse.reduce((s, u) => s + u.summe, 0);

  const auswertung = useMemo(
    () =>
      lehrerListe
        .map((p) => {
          const eig = lektionen.filter((l) => l.istLehrer === p.id && relevant(l));
          const norm = eig.filter((l) => !istVertretung(l));
          const vert = eig.filter(istVertretung);
          const zz = alleZusatz.filter((z) => z.lehrer_id === p.id);
          const sum = (arr) => arr.reduce((s, l) => s + stdFn(l), 0);
          const lohnStd = eig.reduce((s, l) => s + lohn(l), 0);
          const zusatz = zz.reduce((s, z) => s + Number(z.betrag), 0);
          const unbestCount = lektionen.filter((l) => l.istLehrer === p.id && unbest(l)).length;
          return { p, stdNormal: sum(norm), stdVert: sum(vert), lohnStd, zusatz, unbest: unbestCount, total: lohnStd + zusatz };
        })
        // Wer nur unbestätigte Lektionen hat (noch nichts Bezahltes, keine
        // Zusatzposition), muss trotzdem in der Liste erscheinen -- sonst
        // sieht Backoffice diese Person hier gar nicht und "Unbestätigt"
        // weiter oben würde sie auch nicht mitzählen.
        .filter((a) => a.stdNormal + a.stdVert !== 0 || a.zusatz !== 0 || a.unbest !== 0),
    // vorschauModus/vorschauBis müssen hier stehen, sonst bleibt die Tabelle beim
    // Anhaken des Vorschau-Modus oder Ändern des Stichtags unverändert.
    [lehrerListe, lektionen, alleZusatz, vorschauModus, vorschauBis, satzHistorie]
  );

  const totalLohn = auswertung.reduce((s, a) => s + a.total, 0);
  const offeneCount = lektionen.filter((l) => !l.istLehrer && l.status !== "ausgefallen").length;
  const unbestaetigteListe = useMemo(
    () =>
      lektionen
        .filter(unbest)
        .map((l) => ({ ...l, kurs: K(l.kursId) }))
        .sort((a, b) => a.datum.localeCompare(b.datum) || a.kurs.zeit.localeCompare(b.kurs.zeit)),
    [lektionen]
  );
  // Direkt aus der Liste berechnet statt aus auswertung() summiert -- so
  // bleibt die Zahl immer exakt, unabhängig davon, wer sonst noch in der
  // Auswertungstabelle auftaucht.
  const unbestGesamt = unbestaetigteListe.length;

  // Direktes Bearbeiten aus der Unbestätigt-Liste heraus (Ist-Lehrer
  // umverteilen, als Gehalten bestätigen) -- gleiches Vorgehen wie in der
  // Lektionsverwaltung, hier aber gleich in der Kontroll-Ansicht selbst.
  async function lektionAendern(l, changes) {
    const key = l.id;
    const vorher = overrides[key];
    const neu = {
      ist_lehrer: "ist_lehrer" in changes ? changes.ist_lehrer : l.istLehrer,
      status: "status" in changes ? changes.status : l.status,
      bemerkung: "bemerkung" in changes ? changes.bemerkung : l.bemerkung,
    };
    setOverrides((prev) => ({ ...prev, [key]: neu }));
    setAktionFehler("");
    const { error } = await speichereLektionStatus(supabase, {
      kursId: l.kursId,
      datum: l.datum,
      istLehrer: neu.ist_lehrer,
      status: neu.status,
      bemerkung: neu.bemerkung,
      geaendertVon: session.user.id,
    });
    if (error) {
      setOverrides((prev) => ({ ...prev, [key]: vorher }));
      setAktionFehler(`Änderung an ${datumLabel(l.datum)} ${K(l.kursId).bezeichnung} fehlgeschlagen: ${error.message}`);
    }
  }

  async function zusatzHinzufuegen() {
    if (!neueZusatz.betrag || !neueZusatz.lehrerId) return;
    const { data, error } = await supabase
      .from("zusatzpositionen")
      .insert({
        lehrer_id: neueZusatz.lehrerId,
        monat,
        typ: neueZusatz.typ,
        betrag: Number(neueZusatz.betrag),
        bemerkung: neueZusatz.text || null,
      })
      .select()
      .single();
    if (error) {
      setAktionFehler(error.message);
      return;
    }
    setZusatzListe((prev) => [...prev, data]);
    setNeueZusatz((z) => ({ ...z, betrag: "", text: "" }));
  }

  async function zusatzLoeschen(id) {
    const vorher = zusatzListe;
    setZusatzListe((prev) => prev.filter((z) => z.id !== id));
    const { error } = await supabase.from("zusatzpositionen").delete().eq("id", id);
    if (error) {
      setZusatzListe(vorher);
      setAktionFehler(error.message);
    }
  }

  // Bestätigt einen Anlass direkt aus der Warnung oben. In einem
  // abgeschlossenen Monat ändert die Datenbank nichts und meldet keinen Fehler
  // (0 Zeilen), deshalb die Zeilenzahl prüfen statt "gespeichert" vorzutäuschen.
  async function anlassBestaetigen(a) {
    setAktionFehler("");
    const { error, count } = await supabase.from("anlaesse").update({ status: "gehalten" }, { count: "exact" }).eq("id", a.id);
    if (error || count === 0) {
      setAktionFehler(
        error
          ? error.message
          : `Nicht gespeichert: Der Monat von "${a.titel}" ist abgeschlossen und kann nicht mehr geändert werden.`
      );
      return;
    }
    setAnlaesseListe((prev) => prev.map((x) => (x.id === a.id ? { ...x, status: "gehalten" } : x)));
  }

  async function monatAbschliessen() {
    if (!window.confirm(`Monat ${monat} wirklich abschliessen? Danach können keine Lektionen mehr geändert werden.`)) return;
    const { data, error } = await supabase
      .from("monatsabschluss")
      .insert({ monat, abgeschlossen_von: session.user.id })
      .select()
      .single();
    if (error) {
      setAktionFehler(error.message);
      return;
    }
    setAbschluss(data);
  }

  async function exportieren() {
    if (unbestaetigteAnlaesse.length > 0) {
      const liste = unbestaetigteAnlaesse
        .map((u) => `• ${datumLabel(u.a.datum)}  ${u.a.titel}  (CHF ${chf(u.summe)})`)
        .join("\n");
      const ok = window.confirm(
        `Achtung: ${unbestaetigteAnlaesse.length} Anlass/Anlässe sind noch NICHT bestätigt und fehlen deshalb im Export (zusammen CHF ${chf(unbestAnlaesseSumme)}):\n\n${liste}\n\nTrotzdem exportieren?`
      );
      if (!ok) return;
    }
    const XLSX = await import("xlsx");
    const anlassUnbestFuer = (lehrerId) => unbestaetigteAnlaesse.filter((u) => u.beteiligte.some((b) => b.lehrer_id === lehrerId)).length;
    const CHF_FORMAT = '"CHF" #,##0.00';

    // Setzt das CHF-Zahlenformat auf die genannten Spalten einer Sheet (per Header-Name).
    function waehrungsformatSetzen(ws, headers, spaltenNamen, anzahlZeilen) {
      spaltenNamen.forEach((spalte) => {
        const c = headers.indexOf(spalte);
        if (c === -1) return;
        for (let r = 1; r <= anzahlZeilen; r++) {
          const addr = XLSX.utils.encode_cell({ r, c });
          if (ws[addr]) ws[addr].z = CHF_FORMAT;
        }
      });
    }

    const summeTyp = (lehrerId, typ) =>
      anlassAlsZusatz.filter((z) => z.lehrer_id === lehrerId && z.typ === typ).reduce((s, z) => s + Number(z.betrag), 0);
    const summeManuell = (lehrerId) => zusatzListe.filter((z) => z.lehrer_id === lehrerId).reduce((s, z) => s + Number(z.betrag), 0);

    const wb = XLSX.utils.book_new();

    // Blatt für die Lohnbuchhaltung: pro Person eine Zeile je Art (Haupt / Vertretung)
    // und Satz, mit Stunden, Satz und Betrag. So ist ersichtlich, wie viele Stunden
    // zu welchem Satz gerechnet wurden (z.B. 14 Std. à 60 und 4 Std. à 70, dazu
    // Vertretung à 60). Der Satz stammt je Lektion aus satz(l), also inkl.
    // Kurs-Ansatz und datumsgültigem Personensatz. Zusätze und Total stehen nur
    // einmal pro Person (in deren erster Zeile), damit die Summe unten stimmt.
    const satzHeader = [
      "Name",
      "Vorname",
      "Art",
      "Satz (CHF/Std.)",
      "Stunden",
      "Lohn (CHF)",
      "Workshop (CHF)",
      "Camp (CHF)",
      "Auftritt (CHF)",
      "Betreuung (CHF)",
      "Spesen/Abzug (CHF)",
      "Total Person (CHF)",
    ];
    const satzDaten = [];
    auswertung.forEach((a) => {
      const eig = lektionen.filter((l) => l.istLehrer === a.p.id && relevant(l));
      const gruppen = {};
      eig.forEach((l) => {
        const vert = !!istVertretung(l);
        const s = satz(l);
        const key = `${vert ? 1 : 0}|${s}`;
        if (!gruppen[key]) gruppen[key] = { vert, satz: s, std: 0, lohn: 0 };
        gruppen[key].std += stdFn(l);
        gruppen[key].lohn += lohn(l);
      });
      const zeilen = Object.values(gruppen).sort((x, y) => x.vert - y.vert || x.satz - y.satz);
      const extras = {
        "Workshop (CHF)": Number(summeTyp(a.p.id, "Workshop").toFixed(2)),
        "Camp (CHF)": Number(summeTyp(a.p.id, "Camp").toFixed(2)),
        "Auftritt (CHF)": Number(summeTyp(a.p.id, "Auftritt").toFixed(2)),
        "Betreuung (CHF)": Number(summeTyp(a.p.id, "Betreuung").toFixed(2)),
        "Spesen/Abzug (CHF)": Number(summeManuell(a.p.id).toFixed(2)),
      };
      const leer = (v) => (v === 0 ? "" : v);
      if (zeilen.length === 0) zeilen.push({ vert: false, satz: "", std: "", lohn: "", ohne: true });
      zeilen.forEach((z, i) => {
        satzDaten.push({
          Name: a.p.nachname,
          Vorname: a.p.vorname,
          Art: z.ohne ? "" : z.vert ? "Vertretung (STV)" : "Haupt",
          "Satz (CHF/Std.)": z.satz,
          Stunden: z.ohne ? "" : z.std,
          "Lohn (CHF)": z.ohne ? "" : Number(z.lohn.toFixed(2)),
          "Workshop (CHF)": i === 0 ? leer(extras["Workshop (CHF)"]) : "",
          "Camp (CHF)": i === 0 ? leer(extras["Camp (CHF)"]) : "",
          "Auftritt (CHF)": i === 0 ? leer(extras["Auftritt (CHF)"]) : "",
          "Betreuung (CHF)": i === 0 ? leer(extras["Betreuung (CHF)"]) : "",
          "Spesen/Abzug (CHF)": i === 0 ? leer(extras["Spesen/Abzug (CHF)"]) : "",
          "Total Person (CHF)": i === 0 ? Number(a.total.toFixed(2)) : "",
        });
      });
    });
    const wsSatz = XLSX.utils.json_to_sheet(satzDaten, { header: satzHeader });
    waehrungsformatSetzen(
      wsSatz,
      satzHeader,
      ["Satz (CHF/Std.)", "Lohn (CHF)", "Workshop (CHF)", "Camp (CHF)", "Auftritt (CHF)", "Betreuung (CHF)", "Spesen/Abzug (CHF)", "Total Person (CHF)"],
      satzDaten.length
    );
    {
      // Totalzeile mit echter Summenformel, damit die Lohnbuchhaltung nachrechnen kann.
      const totalSpalte = satzHeader.indexOf("Total Person (CHF)");
      const buchstabe = XLSX.utils.encode_col(totalSpalte);
      const zeile = satzDaten.length + 2; // Zeile direkt unter den Daten (1 Kopfzeile + Daten + 1)
      XLSX.utils.sheet_add_aoa(wsSatz, [["Total"]], { origin: { r: zeile - 1, c: totalSpalte - 1 } });
      wsSatz[`${buchstabe}${zeile}`] = {
        t: "n",
        f: `SUM(${buchstabe}2:${buchstabe}${satzDaten.length + 1})`,
        v: Number(satzDaten.reduce((s, r) => s + (Number(r["Total Person (CHF)"]) || 0), 0).toFixed(2)),
        z: CHF_FORMAT,
      };
    }
    wsSatz["!cols"] = [
      { wch: 18 }, { wch: 14 }, { wch: 17 }, { wch: 15 }, { wch: 9 }, { wch: 13 },
      { wch: 14 }, { wch: 11 }, { wch: 13 }, { wch: 15 }, { wch: 18 }, { wch: 18 },
    ];
    XLSX.utils.book_append_sheet(wb, wsSatz, "Lohn je Satz");

    const zusammenfassungHeader = [
      "Name",
      "Vorname",
      "Std.",
      "Lohn (CHF)",
      "Std. Vertretung",
      "Satz Vertretung (CHF)",
      "Workshop (CHF)",
      "Camp (CHF)",
      "Auftritt (CHF)",
      "Betreuung (CHF)",
      "Spesen/Abzug (CHF)",
      "Total (CHF)",
      "Unbestätigt",
    ];
    const zusammenfassungDaten = auswertung.map((a) => ({
      Name: a.p.nachname,
      Vorname: a.p.vorname,
      "Std.": a.stdNormal,
      "Lohn (CHF)": Number(a.lohnStd.toFixed(2)),
      "Std. Vertretung": a.stdVert,
      "Satz Vertretung (CHF)": a.p.vertretungssatz,
      "Workshop (CHF)": Number(summeTyp(a.p.id, "Workshop").toFixed(2)),
      "Camp (CHF)": Number(summeTyp(a.p.id, "Camp").toFixed(2)),
      "Auftritt (CHF)": Number(summeTyp(a.p.id, "Auftritt").toFixed(2)),
      "Betreuung (CHF)": Number(summeTyp(a.p.id, "Betreuung").toFixed(2)),
      "Spesen/Abzug (CHF)": Number(summeManuell(a.p.id).toFixed(2)),
      "Total (CHF)": Number(a.total.toFixed(2)),
      // zählt Lektionen UND noch unbestätigte Anlässe, an denen die Person beteiligt ist
      Unbestätigt: a.unbest + anlassUnbestFuer(a.p.id),
    }));
    const wsZusammenfassung = XLSX.utils.json_to_sheet(zusammenfassungDaten, { header: zusammenfassungHeader });
    waehrungsformatSetzen(
      wsZusammenfassung,
      zusammenfassungHeader,
      ["Lohn (CHF)", "Satz Vertretung (CHF)", "Workshop (CHF)", "Camp (CHF)", "Auftritt (CHF)", "Betreuung (CHF)", "Spesen/Abzug (CHF)", "Total (CHF)"],
      zusammenfassungDaten.length
    );
    XLSX.utils.book_append_sheet(wb, wsZusammenfassung, "Zusammenfassung");

    const lektionenHeader = [
      "Datum",
      "Standort",
      "Zeit",
      "Kurs",
      "Minuten",
      "Lohnstunden",
      "Soll",
      "Ist",
      "Vertretung",
      "Status",
      "Satz (CHF)",
      "Lohn (CHF)",
      "Bemerkung",
    ];
    const lektionenDaten = lektionen.map((l) => {
      const k = K(l.kursId);
      return {
        Datum: datumVoll(l.datum),
        Standort: orte[k.standort_code] || k.standort_code,
        Zeit: k.zeit,
        Kurs: k.bezeichnung,
        Minuten: k.dauer_min,
        Lohnstunden: stdFn(l),
        Soll: name(l.sollLehrer),
        Ist: l.istLehrer ? name(l.istLehrer) : "OFFEN",
        Vertretung: istVertretung(l) ? "ja" : "",
        Status: unbest(l) ? "unbestätigt" : l.status,
        "Satz (CHF)": satz(l),
        "Lohn (CHF)": Number(lohn(l).toFixed(2)),
        Bemerkung: l.bemerkung,
      };
    });
    const wsLektionen = XLSX.utils.json_to_sheet(lektionenDaten, { header: lektionenHeader });
    waehrungsformatSetzen(wsLektionen, lektionenHeader, ["Satz (CHF)", "Lohn (CHF)"], lektionenDaten.length);
    XLSX.utils.book_append_sheet(wb, wsLektionen, "Lektionen");

    const zusatzHeader = ["Name", "Typ", "Betrag (CHF)", "Bemerkung", "Herkunft"];
    const zusatzDaten = alleZusatz.map((z) => ({
      Name: name(z.lehrer_id),
      Typ: z.typ,
      "Betrag (CHF)": Number(z.betrag),
      Bemerkung: z.bemerkung || "",
      Herkunft: z.auto ? "Anlass" : "manuell",
    }));
    const wsZusatz = XLSX.utils.json_to_sheet(zusatzDaten, { header: zusatzHeader });
    waehrungsformatSetzen(wsZusatz, zusatzHeader, ["Betrag (CHF)"], zusatzDaten.length);
    XLSX.utils.book_append_sheet(wb, wsZusatz, "Zusatzpositionen");

    // Damit die Lücke auch im Lohnfile selbst sichtbar ist, nicht nur beim Exportieren:
    if (unbestaetigteAnlaesse.length > 0) {
      const unbestHeader = ["Datum", "Titel", "Typ", "Person", "Rolle", "Betrag (CHF)"];
      const unbestDaten = unbestaetigteAnlaesse.flatMap((u) =>
        u.beteiligte.map((b) => ({
          Datum: datumVoll(u.a.datum),
          Titel: u.a.titel,
          Typ: u.a.typ,
          Person: name(b.lehrer_id),
          Rolle: b.rolle,
          "Betrag (CHF)": b.betrag,
        }))
      );
      const wsUnbest = XLSX.utils.json_to_sheet(unbestDaten, { header: unbestHeader });
      waehrungsformatSetzen(wsUnbest, unbestHeader, ["Betrag (CHF)"], unbestDaten.length);
      XLSX.utils.book_append_sheet(wb, wsUnbest, "NICHT enthalten (Anlässe)");
    }

    // Ein Vorschau-Export muss als solcher erkennbar bleiben (auch für die
    // Lohnbuchhaltung): eigenes Blatt mit Stichtag, und der Stichtag im Dateinamen.
    if (vorschauModus) {
      const bisText = vorschauBis ? datumVoll(vorschauBis) : `${datumVoll(bis)} (Monatsende)`;
      const hinweise = [
        "VORSCHAU-EXPORT, nicht der definitive Monatsabschluss",
        `Geplante, noch nicht stattgefundene Lektionen bis und mit ${bisText} sind eingerechnet, als wären sie gehalten worden.`,
        "Bereits vergangene, nicht bestätigte Lektionen sind NICHT enthalten (siehe Spalte Unbestätigt).",
        "Die Beträge ändern sich, wenn Lektionen nicht stattfinden.",
        `Erstellt am ${datumVoll(iso(new Date()))}`,
      ].map((t) => ({ Hinweis: t }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(hinweise, { header: ["Hinweis"] }), "VORSCHAU-Hinweis");
    }
    const dateiSuffix = vorschauModus ? `_VORSCHAU${vorschauBis ? `_bis_${vorschauBis}` : ""}` : "";
    XLSX.writeFile(wb, `Lehrerabrechnung_${monat}${dateiSuffix}.xlsx`);
  }

  if (laden) return <p style={{ color: C.inkSoft }}>Lade Abrechnung …</p>;
  if (ladeFehler) return <p style={{ color: C.rose, fontSize: 14 }}>Abrechnung konnte nicht geladen werden: {ladeFehler}</p>;

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
        <h2 className="display" style={{ fontSize: 21, margin: 0 }}>
          Abrechnung
        </h2>
        <input type="month" value={monat} onChange={(e) => setMonat(e.target.value)} style={{ ...eingabeStil, width: "auto" }} />
        <div style={{ marginLeft: "auto" }}>
          <Knopf variante="voll" onClick={exportieren}>
            Excel exportieren{vorschauModus ? " (Vorschau)" : ""}
          </Knopf>
        </div>
      </div>

      <label
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          fontSize: 13,
          color: vorschauModus ? C.rose : C.inkSoft,
          marginBottom: 14,
          cursor: "pointer",
        }}
      >
        <input type="checkbox" checked={vorschauModus} onChange={(e) => setVorschauModus(e.target.checked)} />
        Vorschau-Modus: noch nicht stattgefundene, geplante Lektionen dieses Monats so rechnen, als wären sie
        gehalten worden (für einen Export vor Monatsende an die Lohnbuchhaltung — verändert nichts in der
        Datenbank, nur diese Ansicht/den Export). Bereits vergangene, unbestätigte Lektionen bleiben davon
        unberührt.
      </label>
      {vorschauModus && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: -6, marginBottom: 14, fontSize: 13 }}>
          <span style={{ color: C.rose }}>Nur Lektionen bis und mit</span>
          <input
            type="date"
            value={vorschauBis}
            min={von}
            max={bis}
            onChange={(e) => setVorschauBis(e.target.value)}
            style={{ ...eingabeStil, width: "auto" }}
          />
          {vorschauBis ? (
            <>
              <Knopf klein onClick={() => setVorschauBis("")}>
                Stichtag entfernen
              </Knopf>
              <span style={{ color: C.inkSoft }}>Geplante Lektionen nach dem {datumVoll(vorschauBis)} zählen nicht mit.</span>
            </>
          ) : (
            <span style={{ color: C.rose }}>
              Kein Datum gewählt: es zählen alle geplanten Lektionen bis Monatsende ({datumVoll(bis)}).
            </span>
          )}
        </div>
      )}

      {aktionFehler && (
        <p style={{ color: C.rose, fontSize: 13, marginTop: -6, marginBottom: 14 }}>{aktionFehler}</p>
      )}

      <div style={{ display: "flex", gap: 12, marginBottom: 8, flexWrap: "wrap" }}>
        <Kennzahl label="Total Ausgaben" wert={`CHF ${chf(totalLohn)}`} />
        <button
          onClick={() => setZeigeUnbestaetigt((v) => !v)}
          disabled={unbestGesamt === 0}
          style={{ background: "none", border: "none", padding: 0, cursor: unbestGesamt === 0 ? "default" : "pointer", textAlign: "left" }}
        >
          <Kennzahl label={`Unbestätigt${unbestGesamt > 0 ? " · Details ▾" : ""}`} wert={unbestGesamt} warn />
        </button>
        <Kennzahl label="Offene Stunden" wert={offeneCount} warn />
        <Kennzahl label="Lektionen" wert={lektionen.length} />
      </div>

      {unbestaetigteAnlaesse.length > 0 && (
        <div style={{ background: C.surface, border: `1px solid ${C.rose}`, borderRadius: 10, padding: 12, marginBottom: 16 }}>
          <div style={{ color: C.rose, fontWeight: 700, fontSize: 14, marginBottom: 4 }}>
            {unbestaetigteAnlaesse.length === 1 ? "1 unbestätigter Anlass" : `${unbestaetigteAnlaesse.length} unbestätigte Anlässe`} · CHF{" "}
            {chf(unbestAnlaesseSumme)}
          </div>
          <div style={{ fontSize: 12, color: C.inkSoft, marginBottom: 10 }}>
            Diese Anlässe haben stattgefunden, sind aber nicht bestätigt. Sie fehlen deshalb in der Abrechnung und im Excel-Export.
            Mit «Gehalten» bestätigen (Haupt- und Team-Beträge werden dann mitgezählt).
          </div>
          {unbestaetigteAnlaesse.map((u) => (
            <div key={u.a.id} style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "6px 0", borderTop: `1px solid ${C.line}` }}>
              <span className="mono" style={{ fontSize: 12, color: C.inkSoft }}>
                {datumLabel(u.a.datum)}
              </span>
              <strong style={{ fontSize: 13 }}>{u.a.titel}</strong>
              <span style={{ fontSize: 12, color: C.inkSoft, flex: 1, minWidth: 180 }}>
                {u.beteiligte.map((b) => `${name(b.lehrer_id)} ${chf(b.betrag)}`).join(" · ")}
              </span>
              <Knopf klein variante="voll" disabled={monatGesperrt} onClick={() => anlassBestaetigen(u.a)}>
                Gehalten
              </Knopf>
            </div>
          ))}
          {monatGesperrt && (
            <div style={{ fontSize: 12, color: C.rose, marginTop: 8 }}>
              Der Monat ist abgeschlossen, hier lässt sich nichts mehr bestätigen.
            </div>
          )}
        </div>
      )}

      {zeigeUnbestaetigt && unbestaetigteListe.length > 0 && (
        <div style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: 10, overflow: "auto", marginBottom: 16, maxHeight: 340 }}>
          <table>
            <thead>
              <tr>
                <th>Datum</th>
                <th>Kurs</th>
                <th>Standort</th>
                <th>Ursprungslehrer</th>
                <th>Ist-Lehrer</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {unbestaetigteListe.map((l) => (
                <tr key={l.id}>
                  <td className="mono" style={{ color: C.inkSoft, whiteSpace: "nowrap" }}>
                    {datumLabel(l.datum)} {l.kurs.zeit}
                  </td>
                  <td>{l.kurs.bezeichnung}</td>
                  <td style={{ color: C.inkSoft }}>{orte[l.kurs.standort_code] || l.kurs.standort_code}</td>
                  <td style={{ color: C.inkSoft }}>{name(l.sollLehrer)}</td>
                  <td>
                    <select
                      value={l.istLehrer || ""}
                      onChange={(e) => lektionAendern(l, { ist_lehrer: e.target.value || null })}
                      style={{ ...eingabeStil, width: "auto", padding: "3px 5px", fontSize: 12 }}
                      disabled={monatGesperrt}
                    >
                      <option value="">— offen —</option>
                      {lehrpersonen.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.nachname}, {p.vorname}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <Knopf klein variante="voll" disabled={monatGesperrt} onClick={() => lektionAendern(l, { status: "gehalten" })}>
                      Gehalten
                    </Knopf>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ ...karteStil, marginBottom: 24, gap: 8, flexWrap: "wrap" }}>
        {monatGesperrt ? (
          <>
            <Tag text={`Abgeschlossen am ${datumVoll(abschluss.abgeschlossen_am.slice(0, 10))}`} farbe={C.muted} />
            <span style={{ fontSize: 12, color: C.inkSoft }}>Dieser Monat ist gesperrt, es können keine Lektionen mehr geändert werden.</span>
          </>
        ) : (
          <>
            <strong style={{ fontSize: 13 }}>Monat</strong>
            <span style={{ fontSize: 12, color: C.inkSoft }}>Nach Abschluss sind keine Änderungen an Lektionen mehr möglich.</span>
            <Knopf variante="warn" onClick={monatAbschliessen} klein disabled={vorschauModus}>
              Monat abschliessen
            </Knopf>
            {vorschauModus && (
              <span style={{ fontSize: 12, color: C.rose, width: "100%" }}>
                Abschliessen ist gesperrt, solange der Vorschau-Modus aktiv ist — sonst würden ungehaltene
                Lektionen dauerhaft als bezahlt gelten. Häkchen oben entfernen, sobald der Export verschickt ist.
              </span>
            )}
          </>
        )}
      </div>

      <div style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: 10, overflow: "auto", marginBottom: 24 }}>
        <table>
          <thead>
            <tr>
              <th>Lehrer</th>
              <th>Std.</th>
              <th>Lohn Std.</th>
              <th>Std. Vertr.</th>
              <th>Zusatz/Abzug</th>
              <th>Total CHF</th>
              <th>Unbest.</th>
            </tr>
          </thead>
          <tbody>
            {auswertung.map((a) => (
              <tr key={a.p.id}>
                <td style={{ fontWeight: 600 }}>
                  {a.p.nachname}, {a.p.vorname}
                </td>
                <td className="mono">{a.stdNormal.toFixed(1)}</td>
                <td className="mono">{chf(a.lohnStd)}</td>
                <td className="mono">{a.stdVert > 0 ? a.stdVert.toFixed(1) : "–"}</td>
                <td className="mono" style={{ color: a.zusatz < 0 ? C.rose : a.zusatz > 0 ? C.teal : C.muted }}>
                  {a.zusatz ? chf(a.zusatz) : "–"}
                </td>
                <td className="mono" style={{ fontWeight: 600 }}>
                  {chf(a.total)}
                </td>
                <td className="mono" style={{ color: a.unbest ? C.rose : C.muted }}>
                  {a.unbest || "–"}
                </td>
              </tr>
            ))}
            {auswertung.length === 0 && (
              <tr>
                <td colSpan={7} style={{ color: C.muted }}>
                  Keine Aktivität in diesem Monat.
                </td>
              </tr>
            )}
            <tr style={{ background: C.paper }}>
              <td style={{ fontWeight: 700 }}>Total</td>
              <td colSpan={4}></td>
              <td className="mono" style={{ fontWeight: 700 }}>
                {chf(totalLohn)}
              </td>
              <td></td>
            </tr>
          </tbody>
        </table>
      </div>

      <h3 className="display" style={{ fontSize: 18, margin: "0 0 4px" }}>
        Zusatzpositionen
      </h3>
      <p style={{ color: C.inkSoft, fontSize: 13, marginTop: 0, marginBottom: 12 }}>
        Bestätigte Anlässe erscheinen automatisch. Manuell nur Spesen und Abzüge (Abzug = negativer Betrag).
      </p>
      <div style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: 10, overflow: "auto", marginBottom: 10 }}>
        <table>
          <thead>
            <tr>
              <th>Lehrer</th>
              <th>Typ</th>
              <th>Betrag</th>
              <th>Bemerkung</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {alleZusatz.map((z) => (
              <tr key={z.id}>
                <td>{name(z.lehrer_id)}</td>
                <td>
                  {z.typ} {z.auto && <span style={{ fontSize: 11, color: C.brass }}>· aus Anlass</span>}
                </td>
                <td className="mono" style={{ color: z.betrag < 0 ? C.rose : C.ink }}>
                  {chf(z.betrag)}
                </td>
                <td style={{ color: C.inkSoft }}>{z.bemerkung}</td>
                <td>
                  {z.auto ? (
                    <span style={{ fontSize: 12, color: C.muted }}>automatisch</span>
                  ) : (
                    <Knopf klein variante="warn" onClick={() => zusatzLoeschen(z.id)}>
                      Löschen
                    </Knopf>
                  )}
                </td>
              </tr>
            ))}
            {alleZusatz.length === 0 && (
              <tr>
                <td colSpan={5} style={{ color: C.muted }}>
                  Keine Positionen.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div style={{ ...karteStil, gap: 8, flexWrap: "wrap" }}>
        <select value={neueZusatz.lehrerId} onChange={(e) => setNeueZusatz({ ...neueZusatz, lehrerId: e.target.value })} style={{ ...eingabeStil, width: "auto" }}>
          {lehrpersonen.map((p) => (
            <option key={p.id} value={p.id}>
              {p.nachname}, {p.vorname}
            </option>
          ))}
        </select>
        <select value={neueZusatz.typ} onChange={(e) => setNeueZusatz({ ...neueZusatz, typ: e.target.value })} style={{ ...eingabeStil, width: "auto" }}>
          <option>Spesen</option>
          <option>Abzug</option>
        </select>
        <input
          type="number"
          placeholder="Betrag"
          value={neueZusatz.betrag}
          onChange={(e) => setNeueZusatz({ ...neueZusatz, betrag: e.target.value })}
          className="mono"
          style={{ ...eingabeStil, width: 100 }}
        />
        <input
          placeholder="Bemerkung"
          value={neueZusatz.text}
          onChange={(e) => setNeueZusatz({ ...neueZusatz, text: e.target.value })}
          style={{ ...eingabeStil, flex: 1, minWidth: 180 }}
        />
        <Knopf variante="voll" onClick={zusatzHinzufuegen}>
          Hinzufügen
        </Knopf>
      </div>
    </div>
  );
}
