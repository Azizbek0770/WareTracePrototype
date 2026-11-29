-- WARETRACE Supabase PostgreSQL Schema & Realtime Publication Reference
-- Note: `python manage.py migrate` creates these exact tables automatically in Supabase PostgreSQL.
-- Run the Realtime Publication section below in Supabase SQL Editor if you also subscribe directly via Supabase Realtime.

-- Enable Supabase Realtime replication on live operational tables (idempotent-safe via DO block)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.system_events; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.robot_missions; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.audit_findings; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.expected_inventory; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.handling_units; EXCEPTION WHEN duplicate_object THEN NULL; END;
  END IF;
END $$;
