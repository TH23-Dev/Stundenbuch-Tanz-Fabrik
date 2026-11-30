-- Härtung Teil 1: Zugriff von aussen und Lesen.
--
-- Befunde, die hier behoben werden:
--  1) Die Ansichten v_personen_oeffentlich und v_anlaesse_ohne_betrag waren
--     OHNE Anmeldung lesbar (anon): Namen aller Personen, alle Anlass-Termine.
--  2) Wer sich selbst registriert (Anmeldung per Link ist offen), erhielt als
--     "authenticated" Lesezugriff auf Kurse, Lektionen, Einstellungen usw.,
--     auch ohne je einer Person zugeordnet zu sein.
--  3) verknuepfe_mich() war für anon aufrufbar und passte bei leerer E-Mail.
--
-- Nach dem Einspielen sieht nur noch eine aktive, zugeordnete Person Daten.

begin;

-- "Ist die angemeldete Person eine aktive, zugeordnete Lehrperson?"
create or replace function ist_aktive_person() returns boolean as $$
  select exists (select 1 from lehrer where user_id = auth.uid() and aktiv);
$$ language sql security definer stable set search_path = public;

-- Hilfsfunktionen: nur für angemeldete Benutzer ausführbar, nicht anonym.
revoke execute on function ist_aktive_person()  from public, anon;
revoke execute on function hat_rolle(text)      from public, anon;
revoke execute on function ist_admin()          from public, anon;
revoke execute on function darf_lohn()          from public, anon;
revoke execute on function darf_anlaesse()      from public, anon;
revoke execute on function meine_lehrer_id()    from public, anon;
revoke execute on function monat_offen(date)    from public, anon;
grant  execute on function ist_aktive_person()  to authenticated;

-- Lesen nur für aktive, zugeordnete Personen (statt "alle Angemeldeten").
drop policy if exists lesen on standorte;
create policy lesen on standorte for select to authenticated using (ist_aktive_person());
drop policy if exists lesen on lektion_status;
create policy lesen on lektion_status for select to authenticated using (ist_aktive_person());
drop policy if exists lesen on einstellungen;
create policy lesen on einstellungen for select to authenticated using (ist_aktive_person());
drop policy if exists lesen on monatsabschluss;
create policy lesen on monatsabschluss for select to authenticated using (ist_aktive_person());

-- Die beiden Ansichten laufen mit Eigentümer-Rechten (umgehen RLS). Darum
-- hier die Prüfung direkt in die Ansicht, und kein Zugriff für anon.
create or replace view v_personen_oeffentlich as
  select id, vorname, nachname, r_lehrer, aktiv from lehrer where ist_aktive_person();
create or replace view v_anlaesse_ohne_betrag as
  select id, datum, zeit, titel, standort_code, typ, lehrer_id, status, offen_sichtbar
  from anlaesse where ist_aktive_person();
revoke all on v_personen_oeffentlich from anon;
revoke all on v_anlaesse_ohne_betrag from anon;
grant select on v_personen_oeffentlich to authenticated;
grant select on v_anlaesse_ohne_betrag to authenticated;

-- Selbst-Verknüpfung: nur mit gültiger Anmeldung, und nie über eine leere Adresse.
create or replace function verknuepfe_mich() returns void as $$
begin
  if auth.uid() is null then return; end if;
  update lehrer
  set user_id = auth.uid()
  where email is not null and trim(email) <> ''
    and lower(trim(email)) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
    and user_id is distinct from auth.uid();
end;
$$ language plpgsql security definer set search_path = public;
revoke execute on function verknuepfe_mich() from public, anon;
grant  execute on function verknuepfe_mich() to authenticated;

commit;
