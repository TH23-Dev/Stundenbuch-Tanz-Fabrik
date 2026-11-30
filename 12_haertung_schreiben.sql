-- Härtung Teil 2: Veränderungen verhindern, die kein Mensch über die App
-- auslösen würde, die aber ein Angreifer mit gültiger Anmeldung direkt an
-- die Datenbank schicken könnte.
--
-- Hintergrund: Die bisherigen Regeln prüften nur "gehört die Zeile mir oder
-- ist sie offen" und die Monatssperre, aber nicht WAS geändert wird. Dadurch
-- konnte eine normale Lehrperson (per direktem Aufruf, nicht über die App):
--   - sich jede Lektion zuteilen, für die es noch keine Abweichung gibt,
--     und sie als gehalten bestätigen (fremde Lektion = eigener Lohn),
--   - fremde Lektionen aus dem Plan nehmen (Sabotage),
--   - künftige Lektionen bestätigen,
--   - bei einem offenen Anlass oder dem eigenen Anlass die Pauschale ändern,
--   - Abweichungs-Zeilen löschen,
--   - den Änderungs-Vermerk (geaendert_von) fälschen.
-- Wer das Backoffice-Recht (Lohn/Admin bzw. Anlässe) hat, bleibt unberührt.
-- Direkter Datenbankzugriff (SQL-Editor) wird nicht geprüft.

begin;

-- ---------- Lektionen ----------
-- Die bisherige Regel "schreiben" galt für ALLES (auch Lesen). Dadurch durfte
-- jedes angemeldete Konto Zeilen mit leerem Lehrer lesen, obwohl die Leseregel
-- strenger ist. Aufgeteilt in einzeln benannte Schreib-Regeln (gleiche
-- Bedingungen wie bisher), das Lesen regelt allein die Regel "lesen".
drop policy if exists schreiben on lektion_status;
create policy lektion_einfuegen on lektion_status for insert to authenticated
  with check (monat_offen(datum) and (darf_lohn() or ist_lehrer = meine_lehrer_id() or ist_lehrer is null));
create policy lektion_aendern on lektion_status for update to authenticated
  using (monat_offen(datum) and (darf_lohn() or ist_lehrer = meine_lehrer_id() or ist_lehrer is null))
  with check (monat_offen(datum) and (darf_lohn() or ist_lehrer = meine_lehrer_id() or ist_lehrer is null));
create policy lektion_loeschen on lektion_status for delete to authenticated
  using (monat_offen(datum) and (darf_lohn() or ist_lehrer = meine_lehrer_id() or ist_lehrer is null));

create or replace function pruefe_lektion_status() returns trigger as $$
declare
  ich text;
  k kurse%rowtype;
  v lektion_status%rowtype;
  vorher text;
  vorher_status text;
  heute date := (now() at time zone 'Europe/Zurich')::date;
begin
  if auth.uid() is null then return new; end if;  -- SQL-Editor / Service: nicht prüfen

  -- Änderungs-Vermerk kann nicht mehr gefälscht werden
  new.geaendert_von := auth.uid();
  new.geaendert_am := now();

  if darf_lohn() then return new; end if;  -- Backoffice darf (Monatssperre gilt weiter)

  ich := meine_lehrer_id();
  if ich is null then raise exception 'Kein aktiver Zugang.'; end if;

  -- Die Lektion muss es an diesem Datum wirklich geben
  select * into k from kurse where id = new.kurs_id;
  if not found
     or extract(isodow from new.datum)::int <> k.wochentag
     or k.gueltig_von > new.datum
     or (k.gueltig_bis is not null and k.gueltig_bis < new.datum) then
    raise exception 'Diese Lektion gibt es nicht.';
  end if;

  -- Wer hat sie jetzt? (Zeile vorhanden = Abweichung, sonst der Kurs-Lehrer)
  select * into v from lektion_status where kurs_id = new.kurs_id and datum = new.datum;
  if found then
    vorher := v.ist_lehrer;
    vorher_status := v.status;
  else
    vorher := k.lehrer_id;
    vorher_status := 'geplant';
  end if;

  -- Eintragen darf man immer nur sich selbst
  if new.ist_lehrer is not null and new.ist_lehrer <> ich then
    raise exception 'Eine Lektion kann nur dir selbst zugeteilt werden.';
  end if;

  if vorher is null then
    -- offene Lektion: nur übernehmen, nichts anderes
    if vorher_status = 'ausgefallen' then raise exception 'Diese Lektion fällt aus.'; end if;
    if new.ist_lehrer is distinct from ich then
      raise exception 'Eine offene Lektion kann nur übernommen werden.';
    end if;
    if new.datum < heute and k.lehrer_id <> ich then
      raise exception 'Vergangene offene Stunden ordnet das Backoffice zu.';
    end if;
    new.status := 'geplant';
  elsif vorher = ich then
    -- meine Lektion
    if new.ist_lehrer is null then
      new.status := 'geplant';  -- freigeben
    elsif new.status = 'gehalten' and new.datum > heute then
      raise exception 'Zukünftige Stunden können noch nicht bestätigt werden.';
    end if;
  else
    raise exception 'Diese Lektion gehört einer anderen Person.';
  end if;

  return new;
end;
-- security definer: die Prüfung muss den Kurs und die bisherige Abweichung
-- sehen können, auch wenn die Lehrperson fremde Kurse nicht lesen darf.
$$ language plpgsql security definer set search_path = public;

drop trigger if exists lektion_status_pruefen on lektion_status;
create trigger lektion_status_pruefen
  before insert or update on lektion_status
  for each row execute function pruefe_lektion_status();

create or replace function verbiete_loeschen_lektion() returns trigger as $$
begin
  if auth.uid() is not null and not darf_lohn() then
    raise exception 'Lektionen können nicht gelöscht werden.';
  end if;
  return old;
end;
$$ language plpgsql set search_path = public;

drop trigger if exists lektion_status_nicht_loeschen on lektion_status;
create trigger lektion_status_nicht_loeschen
  before delete on lektion_status
  for each row execute function verbiete_loeschen_lektion();

-- ---------- Anlässe ----------
create or replace function pruefe_anlass() returns trigger as $$
declare
  ich text;
  heute date := (now() at time zone 'Europe/Zurich')::date;
begin
  if auth.uid() is null then return new; end if;
  if darf_anlaesse() then return new; end if;  -- Verwalter/Admin dürfen alles

  ich := meine_lehrer_id();
  if ich is null then raise exception 'Kein aktiver Zugang.'; end if;

  -- Termin, Titel, Typ, Ort, Betrag und Sichtbarkeit ändert nur das Backoffice
  if new.datum is distinct from old.datum or new.zeit is distinct from old.zeit
     or new.titel is distinct from old.titel or new.typ is distinct from old.typ
     or new.standort_code is distinct from old.standort_code
     or new.pauschale is distinct from old.pauschale
     or new.offen_sichtbar is distinct from old.offen_sichtbar then
    raise exception 'Nur das Backoffice ändert Anlass-Daten und Beträge.';
  end if;

  if old.lehrer_id is null then
    -- offener Anlass: nur übernehmen
    if old.status = 'ausgefallen' then raise exception 'Dieser Anlass fällt aus.'; end if;
    if new.lehrer_id is distinct from ich then raise exception 'Ein offener Anlass kann nur übernommen werden.'; end if;
    new.status := 'geplant';
  elsif old.lehrer_id = ich then
    if new.lehrer_id is null then
      new.status := 'offen';  -- wieder freigeben
    elsif new.lehrer_id = ich then
      if new.status = 'ausgefallen' then raise exception 'Absagen kann nur das Backoffice.'; end if;
      if new.status = 'gehalten' and new.datum > heute then
        raise exception 'Ein künftiger Anlass kann noch nicht bestätigt werden.';
      end if;
    else
      raise exception 'Ein Anlass kann nicht an andere übertragen werden.';
    end if;
  else
    raise exception 'Dieser Anlass gehört einer anderen Person.';
  end if;

  return new;
end;
$$ language plpgsql set search_path = public;

drop trigger if exists anlaesse_pruefen on anlaesse;
create trigger anlaesse_pruefen
  before update on anlaesse
  for each row execute function pruefe_anlass();

commit;
