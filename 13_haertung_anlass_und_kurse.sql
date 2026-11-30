-- Härtung Teil 3: Anlass übernehmen und Kurs-Ansätze schützen.
--
-- A) Offene Anlässe übernehmen funktionierte für normale Lehrpersonen NIE:
--    die Leseregel für Anlässe zeigt ihnen die Zeile mit leerem Lehrer nicht,
--    das Update fand deshalb 0 Zeilen und meldete keinen Fehler. Jetzt läuft
--    das Übernehmen über eine Funktion, die nur genau das tut (Lehrer setzen,
--    Status "geplant"), sonst nichts, und nur für sichtbare, offene Anlässe.
--
-- B) Der Kurs-Ansatz (z.B. Jans K-Pop CHF 70, Crew-Kurse 65) war für jedes
--    angemeldete Konto lesbar, die App hat ihn nur ausgeblendet. Neu gibt es
--    eine Ansicht v_kurse OHNE Ansatz für alle. Die Tabelle kurse selbst lesen
--    nur noch Lohn/Admin und die Lehrperson des eigenen Kurses.
--
-- REIHENFOLGE: Teil A und der Anfang von Teil B (Ansicht) sind harmlos und
-- dürfen sofort laufen. Der letzte Abschnitt (Leseregel für kurse einschränken)
-- erst NACH dem Deployment der App-Version, die v_kurse benutzt.

begin;

create or replace function anlass_uebernehmen(p_id text) returns boolean as $$
declare
  ich text := meine_lehrer_id();
  n int;
begin
  if auth.uid() is null or ich is null then raise exception 'Kein aktiver Zugang.'; end if;
  update anlaesse set lehrer_id = ich, status = 'geplant'
   where id = p_id and lehrer_id is null and status <> 'ausgefallen'
     and offen_sichtbar and monat_offen(datum);
  get diagnostics n = row_count;
  return n > 0;
end;
$$ language plpgsql security definer set search_path = public;
revoke execute on function anlass_uebernehmen(text) from public, anon;
grant  execute on function anlass_uebernehmen(text) to authenticated;

-- Wieder freigeben: scheitert für normale Lehrpersonen heute, weil die Datenbank
-- die geänderte Zeile (ohne Lehrer) mit der Leseregel prüft und sie dann nicht
-- mehr sehen darf. Über die Funktion geht es, aber nur für den eigenen,
-- noch nicht bestätigten Anlass.
create or replace function anlass_freigeben(p_id text) returns boolean as $$
declare
  ich text := meine_lehrer_id();
  n int;
begin
  if auth.uid() is null or ich is null then raise exception 'Kein aktiver Zugang.'; end if;
  update anlaesse set lehrer_id = null, status = 'offen'
   where id = p_id and lehrer_id = ich and status = 'geplant' and monat_offen(datum);
  get diagnostics n = row_count;
  return n > 0;
end;
$$ language plpgsql security definer set search_path = public;
revoke execute on function anlass_freigeben(text) from public, anon;
grant  execute on function anlass_freigeben(text) to authenticated;

create or replace view v_kurse as
  select id, wochentag, zeit, dauer_min, bezeichnung, standort_code, lehrer_id, gueltig_von, gueltig_bis
  from kurse where ist_aktive_person();
revoke all on v_kurse from anon;
grant select on v_kurse to authenticated;

commit;

-- ============================================================
-- ERST NACH DEM DEPLOYMENT (App liest fremde Kurse aus v_kurse):
-- ============================================================
-- begin;
-- drop policy if exists lesen on kurse;
-- create policy lesen on kurse for select to authenticated
--   using (darf_lohn() or lehrer_id = meine_lehrer_id());
-- commit;
