import React, { useEffect, useMemo, useState } from "react";
import { supabase } from "./supabaseClient";
import { C, eingabeStil } from "./theme";
import { Tag, Knopf, karteStil } from "./ui";
import { iso, datumLabel, datumVoll, wochentag, meineStundenZeitraum, istVergangen } from "./lib/datum";
import { std } from "./lib/lohn";
import { speichereLektionStatus, ladeAktuelleLektionen, ladeOffeneEigeneLektionen, ladeKurseOhneAnsatz } from "./lib/lektionen";
import { satzAmDatum } from "./lib/saetze";
import { anlassVergangen, anlassUnbest } from "./lib/anlaesse";
import { protokolliereAbwesenheit } from "./lib/abwesenheiten";

// Felder, die für Vertretungs-Kurse (nicht die eigenen) geladen werden.
// Bewusst OHNE `ansatz` — bei Vertretung zählt immer der persönliche
// Vertretungssatz (Regel 4), der Kurs-Ansatz einer fremden Person geht
// niemand ausser Lohn/Admin etwas an.
const FREMDE_KURS_FELDER = "id,wochentag,zeit,dauer_min,bezeichnung,standort_code,gueltig_von,gueltig_bis,lehrer_id";
const EIGENE_KURS_FELDER = FREMDE_KURS_FELDER + ",ansatz";

// Erscheint, wenn eine Änderung an einem Anlass nichts bewirkt hat -- die
// Datenbank sperrt Anlässe abgeschlossener Monate, ohne einen Fehler zu melden.
const ANLASS_GESPERRT = "Der Monat dieses Anlasses ist bereits abgeschlossen. Bitte melde dich beim Backoffice.";

export default function MeineStunden({ profil, session }) {
  const [laden, setLaden] = useState(true);
  const [ladeFehler, setLadeFehler] = useState("");
  const [orte, setOrte] = useState({});
  const [kurseById, setKurseById] = useState({});
  const [overrides, setOverrides] = useState({});
  const [satzHistorie, setSatzHistorie] = useState([]);
  const [speichernFehler, setSpeichernFehler] = useState({});
  const [meineAnlaesse, setMeineAnlaesse] = useState([]);
  const [anlassFehler, setAnlassFehler] = useState({});
  const [lehrerNamen, setLehrerNamen] = useState({});
  const [abgegeben, setAbgegeben] = useState([]);

  const [absVon, setAbsVon] = useState("");
  const [absBis, setAbsBis] = useState("");
  const [absMeldung, setAbsMeldung] = useState("");
  const [absFehler, setAbsFehler] = useState("");
  const [absLaeuft, setAbsLaeuft] = useState(false);
  const [abwesenheitenHistorie, setAbwesenheitenHistorie] = useState([]);

  const { jahr, monatIndex, von, bis, erweitert } = useMemo(() => meineStundenZeitraum(), []);

  useEffect(() => {
    let aktiv = true;

    async function laden() {
      setLaden(true);
      setLadeFehler("");

      const [
        { data: orteData, error: orteErr },
        { data: meineKurse, error: kurseErr },
        { data: historieData, error: histErr },
        { data: anlaesseData, error: anlassErr },
        { data: abwesenheitData, error: abwErr },
        { data: personenData, error: personenErr },
      ] = await Promise.all([
        supabase.from("standorte").select("code,name"),
        supabase.from("kurse").select(EIGENE_KURS_FELDER).eq("lehrer_id", profil.id),
        supabase.from("lehrer_saetze").select("lehrer_id,satz,vertretungssatz,gueltig_von").eq("lehrer_id", profil.id),
        // Kein Datumsfilter: Anlässe sind nicht an den Kalendermonat gebunden
        // (anders als Lektionen) — auch vergangene, noch unbestätigte
        // Anlässe sollen hier zum Bestätigen erscheinen.
        supabase.from("anlaesse").select("id,datum,zeit,titel,standort_code,typ,pauschale,lehrer_id,status").eq("lehrer_id", profil.id),
        supabase.from("abwesenheiten").select("id,von,bis,anzahl_stunden,erfasst_am").eq("lehrer_id", profil.id).order("erfasst_am", { ascending: false }).limit(20),
        // Namen aller Personen (ohne Sätze/Löhne) -- damit sichtbar ist, wer
        // eine freigegebene eigene Lektion übernommen hat.
        supabase.from("v_personen_oeffentlich").select("id,vorname,nachname"),
      ]);
      if (!aktiv) return;
      if (orteErr || kurseErr || histErr || anlassErr || abwErr || personenErr) {
        setLadeFehler((orteErr || kurseErr || histErr || anlassErr || abwErr || personenErr).message);
        setLaden(false);
        return;
      }
      setSatzHistorie(historieData || []);
      const namenMap = {};
      (personenData || []).forEach((p) => (namenMap[p.id] = `${p.vorname} ${p.nachname}`));
      setLehrerNamen(namenMap);
      // Anlässe, bei denen ich nicht Hauptperson, sondern im Team bin
      // (anlass_teilnehmer, eigener Betrag). Nur zur Anzeige -- bestätigen
      // können nur Hauptperson/Backoffice. Der Anlass selbst kommt über die
      // View ohne Pauschale (die Basistabelle darf ich als Teammitglied nicht
      // lesen). Fehlertolerant: eine Zusatz-Anzeige soll "Meine Stunden" nie
      // lahmlegen.
      let teamAnlaesse = [];
      const { data: teamZeilen, error: teamErr } = await supabase
        .from("anlass_teilnehmer")
        .select("anlass_id,betrag")
        .eq("lehrer_id", profil.id);
      if (!teamErr && teamZeilen && teamZeilen.length > 0) {
        const { data: teamAnlassData, error: teamAnlassErr } = await supabase
          .from("v_anlaesse_ohne_betrag")
          .select("id,datum,zeit,titel,standort_code,typ,lehrer_id,status")
          .in("id", teamZeilen.map((t) => t.anlass_id));
        if (!teamAnlassErr) {
          const betragById = {};
          teamZeilen.forEach((t) => (betragById[t.anlass_id] = t.betrag));
          teamAnlaesse = (teamAnlassData || [])
            .filter((a) => a.lehrer_id !== profil.id)
            .map((a) => ({ ...a, pauschale: betragById[a.id], istTeam: true }));
        }
      }
      if (!aktiv) return;
      setMeineAnlaesse(
        [...(anlaesseData || []), ...teamAnlaesse].sort((a, b) => a.datum.localeCompare(b.datum) || a.zeit.localeCompare(b.zeit))
      );
      setAbwesenheitenHistorie(abwesenheitData || []);

      const meineIds = meineKurse.map((k) => k.id);
      const [{ data: statusEigene, error: se1 }, { data: statusVertretung, error: se2 }, { data: statusAbgegeben, error: se3 }] = await Promise.all([
        supabase
          .from("lektion_status")
          .select("kurs_id,datum,ist_lehrer,status,bemerkung")
          .in("kurs_id", meineIds.length ? meineIds : ["__keine__"])
          .gte("datum", von)
          .lte("datum", bis),
        supabase
          .from("lektion_status")
          .select("kurs_id,datum,ist_lehrer,status,bemerkung")
          .eq("ist_lehrer", profil.id)
          .gte("datum", von)
          .lte("datum", bis),
        // Lektionen, die ich zuletzt abgegeben habe (Spalte abgegeben_von, siehe
        // 09_abgegeben_von.sql). Bewusst fehlertolerant: nur eine Zusatz-Anzeige,
        // soll "Meine Stunden" nie lahmlegen -- z.B. solange die Spalte noch fehlt.
        supabase
          .from("lektion_status")
          .select("kurs_id,datum,ist_lehrer,status")
          .eq("abgegeben_von", profil.id)
          .gte("datum", von)
          .lte("datum", bis),
      ]);
      if (!aktiv) return;
      if (se1 || se2) {
        setLadeFehler((se1 || se2).message);
        setLaden(false);
        return;
      }
      const abgegebeneRows = se3 ? [] : (statusAbgegeben || []).filter((s) => s.ist_lehrer !== profil.id);
      setAbgegeben(abgegebeneRows);

      const fremdeIds = [
        ...new Set(
          [...(statusVertretung || []), ...abgegebeneRows].map((s) => s.kurs_id).filter((id) => !meineIds.includes(id))
        ),
      ];
      let fremdeKurse = [];
      if (fremdeIds.length) {
        const { data, error } = await ladeKurseOhneAnsatz(supabase, FREMDE_KURS_FELDER, fremdeIds);
        if (!aktiv) return;
        if (error) {
          setLadeFehler(error.message);
          setLaden(false);
          return;
        }
        fremdeKurse = data;
      }

      const kMap = {};
      [...meineKurse, ...fremdeKurse].forEach((k) => (kMap[k.id] = k));

      const oMap = {};
      [...(statusEigene || []), ...(statusVertretung || [])].forEach((s) => {
        oMap[`${s.kurs_id}|${s.datum}`] = s;
      });

      const orteMap = {};
      (orteData || []).forEach((o) => (orteMap[o.code] = o.name));

      setKurseById(kMap);
      setOverrides(oMap);
      setOrte(orteMap);
      setLaden(false);
    }

    laden();
    return () => {
      aktiv = false;
    };
  }, [profil.id, von, bis]);

  const K = (id) => kurseById[id];

  const lektionen = useMemo(() => {
    const liste = [];
    const kurse = Object.values(kurseById);
    // Über den echten Datumsbereich iterieren statt über "Tage im Monat" --
    // von/bis kann in der letzten Woche des Monats auch schon den ganzen
    // Folgemonat mit umfassen (meineStundenZeitraum).
    for (let d = new Date(von + "T12:00"); d <= new Date(bis + "T12:00"); d.setDate(d.getDate() + 1)) {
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
    return liste
      .filter((l) => l.istLehrer === profil.id || l.sollLehrer === profil.id)
      .sort((a, b) => a.datum.localeCompare(b.datum) || K(a.kursId).zeit.localeCompare(K(b.kursId).zeit));
  }, [kurseById, overrides, profil.id, von, bis]);

  // Für die Lehrperson klar getrennt statt alles in einer Liste vermischt
  // (Feedback): eigene Kurse zuerst, dann Vertretungen für andere. Eine
  // Lektion ist in genau einer der beiden Gruppen, "lektionen" oben enthält
  // ohnehin nur, wo istLehrer oder sollLehrer die eigene Person ist.
  // Anlässe: nicht an den Kalendermonat gebunden geladen (siehe oben), hier
  // aber aufräumen -- Anlässe aus früheren Monaten bleiben nur sichtbar,
  // solange sie noch unbestätigt sind (damit man sie noch bestätigen kann).
  // Bestätigte/ausgefallene aus Vormonaten verschwinden; laufende und
  // künftige Anlässe bleiben wie bisher alle sichtbar.
  const sichtbareAnlaesse = useMemo(
    () => meineAnlaesse.filter((a) => a.datum >= von || anlassUnbest(a)),
    [meineAnlaesse, von]
  );
  // Stunden, die ich als Vertretung hatte und die nicht mehr bei mir sind
  // (zurückgegeben, neu zugeteilt): ich sehe, ob sie noch offen sind oder wer
  // sie übernommen hat. Eigene Kurse gehören nicht hierher -- dort zeigt
  // "Eigene Stunden" das schon ("Übernommen von ..."). Ausgefallene entfallen.
  const abgegebeneListe = useMemo(
    () =>
      abgegeben
        .filter((s) => kurseById[s.kurs_id] && kurseById[s.kurs_id].lehrer_id !== profil.id && s.status !== "ausgefallen")
        .sort((a, b) => a.datum.localeCompare(b.datum) || kurseById[a.kurs_id].zeit.localeCompare(kurseById[b.kurs_id].zeit)),
    [abgegeben, kurseById, profil.id]
  );
  const eigeneListe = useMemo(() => lektionen.filter((l) => l.sollLehrer === profil.id), [lektionen, profil.id]);
  const vertretungenListe = useMemo(() => lektionen.filter((l) => l.sollLehrer !== profil.id), [lektionen, profil.id]);

  const vergangen = (l) => istVergangen(l.datum, K(l.kursId).zeit, K(l.kursId).dauer_min);
  const istVertretung = (l) => l.istLehrer && l.istLehrer !== l.sollLehrer;
  const unbest = (l) => l.status === "geplant" && vergangen(l) && l.istLehrer;
  // Eigener Kurs, aber aktuell von einer anderen Person übernommen -- rein
  // informativ (wer, wegen Musik/Absprache), keine Aktionen und kein
  // Lohnbetrag: die Lektion und ihr Lohn gehören jetzt der übernehmenden Person.
  const uebernommenVonAnderer = (l) => l.sollLehrer === profil.id && l.istLehrer && l.istLehrer !== profil.id;
  const namePerson = (id) => lehrerNamen[id] || "—";
  const satz = (l) => {
    if (!l.istLehrer || l.istLehrer !== profil.id) return 0;
    if (istVertretung(l)) return satzAmDatum(satzHistorie, profil.id, l.datum, "vertretungssatz");
    const k = K(l.kursId);
    return k.ansatz != null ? k.ansatz : satzAmDatum(satzHistorie, profil.id, l.datum, "satz");
  };

  async function aendern(l, changes) {
    const key = l.id;
    const vorher = overrides[key];
    const neu = {
      ist_lehrer: "ist_lehrer" in changes ? changes.ist_lehrer : l.istLehrer,
      status: "status" in changes ? changes.status : l.status,
      bemerkung: "bemerkung" in changes ? changes.bemerkung : l.bemerkung,
    };
    setOverrides((prev) => ({ ...prev, [key]: neu }));
    setSpeichernFehler((prev) => ({ ...prev, [key]: null }));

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
      setSpeichernFehler((prev) => ({ ...prev, [key]: error.message }));
    }
  }

  async function anlassAendern(a, changes) {
    setAnlassFehler((prev) => ({ ...prev, [a.id]: null }));
    setMeineAnlaesse((prev) => prev.map((x) => (x.id === a.id ? { ...x, ...changes } : x)));
    // count: Liegt der Anlass in einem abgeschlossenen Monat, ändert die
    // Datenbank nichts, meldet aber keinen Fehler (0 Zeilen). Ohne Zählung
    // sähe es bestätigt aus und wäre nach dem Neuladen wieder offen.
    const { error, count } = await supabase.from("anlaesse").update(changes, { count: "exact" }).eq("id", a.id);
    if (error || count === 0) {
      setMeineAnlaesse((prev) => prev.map((x) => (x.id === a.id ? a : x)));
      setAnlassFehler((prev) => ({ ...prev, [a.id]: error ? error.message : ANLASS_GESPERRT }));
    }
  }

  // Gibt einen zugewiesenen Anlass wieder frei (erscheint danach unter
  // "Offene Stunden / Anlässe" zum Eintragen für alle). Anders als
  // anlassAendern: die Liste hier zeigt nur "meine" Anlässe, ein
  // freigegebener gehört nicht mehr dazu und muss verschwinden statt nur
  // seinen Status zu aktualisieren.
  async function anlassFreigeben(a) {
    setAnlassFehler((prev) => ({ ...prev, [a.id]: null }));
    setMeineAnlaesse((prev) => prev.filter((x) => x.id !== a.id));
    // Über die Funktion anlass_freigeben (siehe 13_haertung_*.sql): das direkte
    // Update scheiterte für normale Lehrpersonen (die geänderte Zeile ohne Lehrer
    // ist für sie nicht mehr lesbar, die Datenbank lehnte sie ab).
    let { data: ok, error } = await supabase.rpc("anlass_freigeben", { p_id: a.id });
    if (error && /PGRST202|could not find the function/i.test(`${error.code} ${error.message}`)) {
      const alt = await supabase.from("anlaesse").update({ lehrer_id: null, status: "offen" }, { count: "exact" }).eq("id", a.id);
      error = alt.error;
      ok = !alt.error && alt.count > 0;
    }
    if (error || ok === false) {
      setMeineAnlaesse((prev) => [...prev, a].sort((x, y) => x.datum.localeCompare(y.datum) || x.zeit.localeCompare(y.zeit)));
      setAnlassFehler((prev) => ({ ...prev, [a.id]: error ? error.message : ANLASS_GESPERRT }));
    }
  }

  async function absenzMelden() {
    if (!absVon || !absBis) return;
    setAbsFehler("");
    setAbsMeldung("");
    setAbsLaeuft(true);
    try {
      const betroffene = await ladeAktuelleLektionen(supabase, profil.id, absVon, absBis);
      if (betroffene.length === 0) {
        setAbsMeldung("Keine Stunden im gewählten Zeitraum gefunden.");
        setAbsLaeuft(false);
        return;
      }
      setOverrides((prev) => {
        const next = { ...prev };
        betroffene.forEach((l) => {
          if (l.datum >= von && l.datum <= bis) next[`${l.kursId}|${l.datum}`] = { ist_lehrer: null, status: "geplant", bemerkung: "" };
        });
        return next;
      });
      const ergebnisse = await Promise.all(
        betroffene.map((l) =>
          speichereLektionStatus(supabase, { kursId: l.kursId, datum: l.datum, istLehrer: null, status: "geplant", bemerkung: "", geaendertVon: session.user.id })
        )
      );
      const fehlgeschlagen = ergebnisse.filter((r) => r.error).length;
      const erfolgreich = betroffene.length - fehlgeschlagen;
      setAbsMeldung(
        fehlgeschlagen
          ? `${erfolgreich} von ${betroffene.length} Stunde(n) freigegeben, ${fehlgeschlagen} fehlgeschlagen.`
          : `${betroffene.length} Stunde(n) freigegeben. Sie erscheinen jetzt unter «Offene Stunden / Anlässe».`
      );
      if (erfolgreich > 0) {
        const { data: protokoll, error: protokollErr } = await protokolliereAbwesenheit(supabase, {
          lehrerId: profil.id,
          von: absVon,
          bis: absBis,
          anzahlStunden: erfolgreich,
          erfasstVon: session.user.id,
        }).select().single();
        if (!protokollErr && protokoll) setAbwesenheitenHistorie((prev) => [protokoll, ...prev]);
      }
      setAbsVon("");
      setAbsBis("");
    } catch (e) {
      setAbsFehler(e.message || String(e));
    }
    setAbsLaeuft(false);
  }

  // Gibt {betroffeneCount, fehlgeschlagen} zurück, damit Aufrufer (Historie-
  // Zeile, Bearbeiten) erkennen können, ob wirklich etwas zurückgeholt wurde
  // -- vorher war das nicht ersichtlich: die Historie-Zeile blieb unverändert
  // stehen und die Meldung erschien nur oben im Formular, ausserhalb des
  // aufgeklappten Verlaufs, wo man sie leicht übersieht.
  async function stundenZurueckholen(zVon, zBis, { formZuruecksetzen } = {}) {
    setAbsFehler("");
    setAbsMeldung("");
    setAbsLaeuft(true);
    let ergebnis = { betroffeneCount: 0, fehlgeschlagen: 0 };
    try {
      const betroffene = await ladeOffeneEigeneLektionen(supabase, profil.id, zVon, zBis);
      if (betroffene.length === 0) {
        setAbsMeldung("Keine offenen eigenen Stunden im gewählten Zeitraum gefunden — vermutlich bereits von jemand anderem übernommen.");
        setAbsLaeuft(false);
        return ergebnis;
      }
      setOverrides((prev) => {
        const next = { ...prev };
        betroffene.forEach((l) => {
          if (l.datum >= von && l.datum <= bis) next[`${l.kurs_id}|${l.datum}`] = { ist_lehrer: profil.id, status: "geplant", bemerkung: "" };
        });
        return next;
      });
      const ergebnisse = await Promise.all(
        betroffene.map((l) =>
          speichereLektionStatus(supabase, { kursId: l.kurs_id, datum: l.datum, istLehrer: profil.id, status: "geplant", bemerkung: "", geaendertVon: session.user.id })
        )
      );
      const fehlgeschlagen = ergebnisse.filter((r) => r.error).length;
      ergebnis = { betroffeneCount: betroffene.length, fehlgeschlagen };
      setAbsMeldung(
        fehlgeschlagen
          ? `${betroffene.length - fehlgeschlagen} von ${betroffene.length} Stunde(n) zurückgeholt, ${fehlgeschlagen} fehlgeschlagen.`
          : `${betroffene.length} Stunde(n) zurückgeholt.`
      );
      if (formZuruecksetzen) {
        setAbsVon("");
        setAbsBis("");
      }
    } catch (e) {
      setAbsFehler(e.message || String(e));
    }
    setAbsLaeuft(false);
    return ergebnis;
  }

  function absenzRueckgaengig() {
    if (!absVon || !absBis) return;
    stundenZurueckholen(absVon, absBis, { formZuruecksetzen: true });
  }

  // Holt die Stunden einer Historie-Zeile zurück und entfernt die Zeile bei
  // vollem Erfolg aus der Liste -- das ist die sichtbare Bestätigung, dass
  // etwas passiert ist. Bleibt stehen, wenn nichts (mehr) offen war oder ein
  // Teil fehlschlug, mit erklärender Meldung oben im Formular.
  async function abwesenheitAusHistorieEntfernen(a) {
    const { betroffeneCount, fehlgeschlagen } = await stundenZurueckholen(a.von, a.bis);
    if (betroffeneCount > 0 && fehlgeschlagen === 0) {
      setAbwesenheitenHistorie((prev) => prev.filter((x) => x.id !== a.id));
    }
  }

  // Macht eine Abwesenheit rückgängig und füllt das Formular direkt mit
  // ihrem Zeitraum vor, damit man nur noch das korrigieren muss, was falsch
  // war, statt sich Von/Bis selbst merken zu müssen.
  async function absenzBearbeiten(a) {
    await abwesenheitAusHistorieEntfernen(a);
    setAbsVon(a.von);
    setAbsBis(a.bis);
  }

  // Für einen falsch eingegebenen Eintrag (z.B. falsches Datum): holt zuerst
  // best-effort noch offene eigene Stunden zurück, löscht den
  // Protokolleintrag danach aber in jedem Fall -- anders als "Rückgängig"
  // bleibt er nicht stehen, nur weil nichts (mehr) zum Zurückholen da war.
  async function abwesenheitLoeschen(a) {
    if (!window.confirm(`Abwesenheit ${datumVoll(a.von)} – ${datumVoll(a.bis)} wirklich löschen?`)) return;
    await stundenZurueckholen(a.von, a.bis);
    setAbsFehler("");
    const vorher = abwesenheitenHistorie;
    setAbwesenheitenHistorie((prev) => prev.filter((x) => x.id !== a.id));
    const { error } = await supabase.from("abwesenheiten").delete().eq("id", a.id);
    if (error) {
      setAbwesenheitenHistorie(vorher);
      setAbsFehler(`Löschen fehlgeschlagen: ${error.message}`);
    }
  }

  function renderLektion(l) {
    const k = K(l.kursId);
    return (
      <div key={l.id} style={{ flexDirection: "column", alignItems: "stretch", ...karteStil, width: "100%", minWidth: 0 }}>
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <div
            style={{
              width: 4,
              borderRadius: 2,
              alignSelf: "stretch",
              minHeight: 32,
              flexShrink: 0,
              background:
                l.status === "ausgefallen"
                  ? C.line
                  : !l.istLehrer || unbest(l)
                  ? C.rose
                  : l.status === "gehalten"
                  ? istVertretung(l)
                    ? C.brass
                    : C.teal
                  : C.muted,
            }}
          />
          <div style={{ flex: 1, minWidth: 0, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span className="mono" style={{ fontSize: 13, color: C.inkSoft }}>
              {datumLabel(l.datum)} · {k.zeit}
            </span>
            <strong style={{ fontSize: 14 }}>{k.bezeichnung}</strong>
            <span style={{ fontSize: 12, color: C.inkSoft }}>
              {orte[k.standort_code] || k.standort_code} · {k.dauer_min}′
              {!uebernommenVonAnderer(l) && <> · CHF {satz(l)}.–</>}
            </span>
            {istVertretung(l) && l.istLehrer === profil.id && <Tag text={`Vertretung für ${namePerson(l.sollLehrer)}`} farbe={C.brass} />}
            {uebernommenVonAnderer(l) && <Tag text={`Übernommen von ${namePerson(l.istLehrer)}`} farbe={C.brass} />}
            {l.status === "gehalten" && <Tag text="Gehalten" farbe={C.teal} />}
            {l.status === "ausgefallen" && <Tag text={l.bemerkung || "Fällt aus"} farbe={C.muted} />}
            {unbest(l) && <Tag text="Noch offen" farbe={C.rose} />}
            {!l.istLehrer && l.status !== "ausgefallen" && <Tag text="Ausgetragen · Vertretung gesucht" farbe={C.rose} />}
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            {l.status === "geplant" && vergangen(l) && l.istLehrer === profil.id && (
              <Knopf klein variante="voll" onClick={() => aendern(l, { status: "gehalten" })}>
                Gehalten
              </Knopf>
            )}
            {!l.istLehrer && (
              <Knopf klein onClick={() => aendern(l, { ist_lehrer: profil.id })}>
                Doch übernehmen
              </Knopf>
            )}
            {l.istLehrer === profil.id && l.status !== "ausgefallen" && !vergangen(l) && (
              <Knopf klein variante="warn" onClick={() => aendern(l, { ist_lehrer: null })}>
                Kann nicht
              </Knopf>
            )}
            {l.istLehrer === profil.id && l.status !== "ausgefallen" && vergangen(l) && (
              <Knopf klein variante="warn" onClick={() => aendern(l, { ist_lehrer: null, status: "geplant" })}>
                Doch nicht gegeben
              </Knopf>
            )}
            {l.istLehrer === profil.id && l.status !== "ausgefallen" && !vergangen(l) && (
              <Knopf klein variante="warn" onClick={() => aendern(l, { status: "ausgefallen", bemerkung: "Ausfall" })}>
                Fällt aus
              </Knopf>
            )}
            {l.istLehrer === profil.id && l.status === "ausgefallen" && (
              <Knopf klein onClick={() => aendern(l, { status: "geplant", bemerkung: "" })}>
                Reaktivieren
              </Knopf>
            )}
          </div>
        </div>
        {speichernFehler[l.id] && (
          <p style={{ color: C.rose, fontSize: 12, margin: "6px 0 0 16px" }}>
            Konnte nicht gespeichert werden: {speichernFehler[l.id]}
          </p>
        )}
      </div>
    );
  }

  if (laden) return <p style={{ color: C.inkSoft }}>Lade Stunden …</p>;
  if (ladeFehler) return <p style={{ color: C.rose, fontSize: 14 }}>Stunden konnten nicht geladen werden: {ladeFehler}</p>;

  return (
    <div>
      <h2 className="display" style={{ fontSize: 21, margin: "0 0 14px" }}>
        Meine Stunden ·{" "}
        {erweitert
          ? `${new Date(jahr, monatIndex, 1).toLocaleDateString("de-CH", { month: "long" })} – ${new Date(jahr, monatIndex + 1, 1).toLocaleDateString("de-CH", { month: "long", year: "numeric" })}`
          : new Date(jahr, monatIndex, 1).toLocaleDateString("de-CH", { month: "long", year: "numeric" })}
      </h2>
      {erweitert && (
        <p style={{ color: C.inkSoft, fontSize: 12, marginTop: -10, marginBottom: 14 }}>
          Es ist bereits die letzte Woche des Monats — der Folgemonat wird schon mit angezeigt, damit du bei Bedarf
          frühzeitig "Kann nicht" oder "Fällt aus" nutzen kannst.
        </p>
      )}

      <div style={{ ...karteStil, gap: 8, flexWrap: "wrap", marginBottom: 16, background: "#FBFAFD" }}>
        <strong style={{ fontSize: 13 }}>Abwesenheit melden</strong>
        <span style={{ fontSize: 12, color: C.inkSoft }}>von</span>
        <input type="date" value={absVon} onChange={(e) => setAbsVon(e.target.value)} style={{ ...eingabeStil, width: "auto" }} />
        <span style={{ fontSize: 12, color: C.inkSoft }}>bis</span>
        <input type="date" value={absBis} onChange={(e) => setAbsBis(e.target.value)} style={{ ...eingabeStil, width: "auto" }} />
        <Knopf variante="warn" onClick={absenzMelden} disabled={absLaeuft || !absVon || !absBis}>
          Stunden freigeben
        </Knopf>
        <Knopf onClick={absenzRueckgaengig} disabled={absLaeuft || !absVon || !absBis}>
          Rückgängig
        </Knopf>
        <span style={{ fontSize: 12, color: C.inkSoft }}>
          Alle deine künftigen Stunden im Zeitraum werden für Vertretungen freigegeben. Nach "Bearbeiten" hier den
          Zeitraum korrigieren und nochmals auf "Stunden freigeben" klicken, um die Korrektur zu speichern.
        </span>
        {absMeldung && <span style={{ fontSize: 12, color: C.teal, width: "100%" }}>{absMeldung}</span>}
        {absFehler && <span style={{ fontSize: 12, color: C.rose, width: "100%" }}>{absFehler}</span>}

        {abwesenheitenHistorie.length > 0 && (
          <details style={{ width: "100%", marginTop: 4 }}>
            <summary style={{ fontSize: 12, color: C.inkSoft, cursor: "pointer" }}>Bisher erfasste Abwesenheiten ({abwesenheitenHistorie.length})</summary>
            <table style={{ marginTop: 6 }}>
              <thead>
                <tr>
                  <th>Zeitraum</th>
                  <th>Stunden</th>
                  <th>Erfasst am</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {abwesenheitenHistorie.map((a) => (
                  <tr key={a.id}>
                    <td className="mono">
                      {datumVoll(a.von)} – {datumVoll(a.bis)}
                    </td>
                    <td className="mono">{a.anzahl_stunden}</td>
                    <td className="mono" style={{ color: C.inkSoft }}>
                      {datumVoll(a.erfasst_am.slice(0, 10))}
                    </td>
                    <td style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <Knopf klein disabled={absLaeuft} onClick={() => absenzBearbeiten(a)}>
                        Bearbeiten
                      </Knopf>
                      <Knopf klein disabled={absLaeuft} onClick={() => abwesenheitAusHistorieEntfernen(a)}>
                        Rückgängig
                      </Knopf>
                      <Knopf klein variante="warn" disabled={absLaeuft} onClick={() => abwesenheitLoeschen(a)}>
                        Löschen
                      </Knopf>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
      </div>

      {lektionen.length === 0 && (
        <div style={{ ...karteStil, justifyContent: "center", color: C.inkSoft, padding: 26 }}>
          Keine Stunden in diesem Monat.
        </div>
      )}

      {eigeneListe.length > 0 && (
        <>
          <h3 className="display" style={{ fontSize: 18, margin: "0 0 14px" }}>
            Eigene Stunden
          </h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>{eigeneListe.map(renderLektion)}</div>
        </>
      )}

      {vertretungenListe.length > 0 && (
        <>
          <h3 className="display" style={{ fontSize: 18, margin: "24px 0 14px" }}>
            Vertretungen
          </h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>{vertretungenListe.map(renderLektion)}</div>
        </>
      )}

      {abgegebeneListe.length > 0 && (
        <>
          <h3 className="display" style={{ fontSize: 18, margin: "24px 0 4px" }}>
            Nicht mehr bei dir
          </h3>
          <p style={{ color: C.inkSoft, fontSize: 12, margin: "0 0 14px" }}>
            Vertretungs-Stunden, die du abgegeben hast oder die neu vergeben wurden — hier siehst du, ob sie noch
            offen sind oder wer sie übernommen hat.
          </p>
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            {abgegebeneListe.map((s) => {
              const k = K(s.kurs_id);
              return (
                <div key={`${s.kurs_id}|${s.datum}`} style={{ flexDirection: "column", alignItems: "stretch", ...karteStil, width: "100%", minWidth: 0 }}>
                  <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                    <div style={{ width: 4, borderRadius: 2, alignSelf: "stretch", minHeight: 32, flexShrink: 0, background: s.ist_lehrer ? C.line : C.rose }} />
                    <div style={{ flex: 1, minWidth: 0, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <span className="mono" style={{ fontSize: 13, color: C.inkSoft }}>
                        {datumLabel(s.datum)} · {k.zeit}
                      </span>
                      <strong style={{ fontSize: 14 }}>{k.bezeichnung}</strong>
                      <span style={{ fontSize: 12, color: C.inkSoft }}>
                        {orte[k.standort_code] || k.standort_code} · {k.dauer_min}′
                      </span>
                      {s.ist_lehrer ? (
                        <Tag text={`Übernommen von ${namePerson(s.ist_lehrer)}`} farbe={C.brass} />
                      ) : (
                        <Tag text="Noch offen · Vertretung gesucht" farbe={C.rose} />
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {sichtbareAnlaesse.length > 0 && (
        <>
          <h3 className="display" style={{ fontSize: 18, margin: "24px 0 14px" }}>
            Meine Anlässe
          </h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            {sichtbareAnlaesse.map((a) => (
              <div key={a.id} style={{ flexDirection: "column", alignItems: "stretch", ...karteStil, width: "100%", minWidth: 0 }}>
                <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                  <div
                    style={{
                      width: 4,
                      borderRadius: 2,
                      alignSelf: "stretch",
                      minHeight: 32,
                      flexShrink: 0,
                      background: a.status === "gehalten" ? C.teal : anlassUnbest(a) ? C.rose : C.brass,
                    }}
                  />
                  <div style={{ flex: 1, minWidth: 0, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <span className="mono" style={{ fontSize: 13, color: C.inkSoft }}>
                      {datumLabel(a.datum)} · {a.zeit}
                    </span>
                    <strong style={{ fontSize: 14 }}>{a.titel}</strong>
                    <Tag text={a.typ} farbe={C.brass} />
                    <span style={{ fontSize: 12, color: C.inkSoft }}>
                      {orte[a.standort_code] || a.standort_code} · {a.istTeam ? "Dein Betrag" : "Pauschale"} CHF {a.pauschale}.–
                    </span>
                    {a.istTeam && <Tag text="Im Team" farbe={C.brass} />}
                    {a.status === "gehalten" && <Tag text="Bestätigt" farbe={C.teal} />}
                    {a.status === "ausgefallen" && <Tag text="Fällt aus" farbe={C.muted} />}
                    {anlassUnbest(a) && <Tag text={a.istTeam ? "Wartet auf Bestätigung" : "Noch offen"} farbe={C.rose} />}
                  </div>
                  {/* Team-Mitglieder sehen den Anlass und ihren Betrag, bestätigen oder
                      freigeben können nur Hauptperson und Backoffice. */}
                  {!a.istTeam && (
                    <div style={{ display: "flex", gap: 6 }}>
                      {a.status === "geplant" && anlassVergangen(a) && (
                        <Knopf klein variante="voll" onClick={() => anlassAendern(a, { status: "gehalten" })}>
                          Gehalten
                        </Knopf>
                      )}
                      {a.status !== "ausgefallen" && !anlassVergangen(a) && (
                        <Knopf klein variante="warn" onClick={() => anlassFreigeben(a)}>
                          Wieder freigeben
                        </Knopf>
                      )}
                    </div>
                  )}
                </div>
                {anlassFehler[a.id] && (
                  <p style={{ color: C.rose, fontSize: 12, margin: "6px 0 0 16px" }}>
                    Konnte nicht gespeichert werden: {anlassFehler[a.id]}
                  </p>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
