-- Put the four tables that represent a USER-VISIBLE change into the realtime
-- publication, so a second phone learns about them without waiting for a poll.
--
-- ⚠️ THE PUBLICATION EXISTED AND WAS EMPTY, WHICH IS THE WORST OF THE THREE
-- STATES. A postgres_changes subscription on a table no publication carries is
-- a live, healthy-looking websocket that can never fire - it does not error, it
-- does not warn, it simply never delivers, and the client reports itself
-- SUBSCRIBED throughout. Writing the subscriptions first and discovering this
-- afterwards is the shape of a whole afternoon.
--
-- ⚠️ ONLY FOUR TABLES, DELIBERATELY. samples and waveforms are excluded: one is
-- minute-by-minute telemetry and the other is 32 KB a row, so publishing either
-- means streaming the bulkiest data in the system to every connected phone in
-- order to tell it something it will re-read anyway. These four are the ones a
-- person can SEE change - a vehicle renamed, a battery's specs edited, a crank
-- recorded, an alert raised or dismissed - and each one is a cue to re-pull,
-- not the payload itself.

do $$
declare t text;
begin
  foreach t in array array['vehicles', 'batteries', 'crank_events', 'alerts'] loop
    -- add table is not idempotent and raises if the table is already a member.
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
