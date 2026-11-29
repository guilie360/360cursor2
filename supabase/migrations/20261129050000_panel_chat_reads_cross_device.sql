-- Per-user read watermarks synced across devices
CREATE TABLE IF NOT EXISTS public.panel_chat_reads (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  thread text NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, thread),
  CONSTRAINT panel_chat_reads_thread_len CHECK (char_length(thread) BETWEEN 1 AND 200)
);

CREATE INDEX IF NOT EXISTS panel_chat_reads_user_updated_idx
  ON public.panel_chat_reads (user_id, updated_at DESC);

ALTER TABLE public.panel_chat_reads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS panel_chat_reads_select_own ON public.panel_chat_reads;
CREATE POLICY panel_chat_reads_select_own ON public.panel_chat_reads
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS panel_chat_reads_insert_own ON public.panel_chat_reads;
CREATE POLICY panel_chat_reads_insert_own ON public.panel_chat_reads
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS panel_chat_reads_update_own ON public.panel_chat_reads;
CREATE POLICY panel_chat_reads_update_own ON public.panel_chat_reads
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

CREATE OR REPLACE FUNCTION public.panel_chat_mark_read(
  p_thread text,
  p_seen_at timestamptz DEFAULT NULL
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_thread text := nullif(trim(coalesce(p_thread, '')), '');
  v_at timestamptz := coalesce(p_seen_at, now());
BEGIN
  IF v_uid IS NULL OR NOT public.is_panel_team_member() THEN
    RAISE EXCEPTION 'Sin permiso de equipo';
  END IF;
  IF v_thread IS NULL OR char_length(v_thread) > 200 THEN
    RAISE EXCEPTION 'Hilo inválido';
  END IF;

  INSERT INTO public.panel_chat_reads (user_id, thread, seen_at, updated_at)
  VALUES (v_uid, v_thread, v_at, now())
  ON CONFLICT (user_id, thread)
  DO UPDATE SET
    seen_at = GREATEST(public.panel_chat_reads.seen_at, EXCLUDED.seen_at),
    updated_at = now();

  RETURN (
    SELECT r.seen_at FROM public.panel_chat_reads r
    WHERE r.user_id = v_uid AND r.thread = v_thread
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_chat_mark_read(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_chat_mark_read(text, timestamptz) TO authenticated;

DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.panel_chat_reads;
  EXCEPTION WHEN duplicate_object THEN
    NULL;
  END;
END $$;
