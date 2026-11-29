-- Chat attachments (Bunny) for client:* and dm:* threads

CREATE OR REPLACE FUNCTION public.panel_chat_thread_can_access(p_thread text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  t text := nullif(trim(coalesce(p_thread, '')), '');
  a text;
  b text;
BEGIN
  IF v_uid IS NULL OR t IS NULL THEN
    RETURN false;
  END IF;

  IF t LIKE 'client:%' THEN
    IF public.is_panel_cliente() AND t = ('client:' || v_uid::text) THEN
      RETURN true;
    END IF;
    BEGIN
      RETURN public.panel_client_chat_can_access(substring(t from 8)::uuid);
    EXCEPTION WHEN OTHERS THEN
      RETURN false;
    END;
  END IF;

  IF t LIKE 'dm:%' THEN
    IF NOT public.is_panel_team_member() THEN
      RETURN false;
    END IF;
    a := split_part(substring(t from 4), '|', 1);
    b := split_part(substring(t from 4), '|', 2);
    RETURN a = v_uid::text OR b = v_uid::text;
  END IF;

  RETURN false;
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_chat_thread_can_access(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_chat_thread_can_access(text) TO authenticated;

CREATE TABLE IF NOT EXISTS public.panel_chat_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  thread text NOT NULL,
  uploader_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  uploader_rol text NOT NULL DEFAULT 'usuario',
  file_name text NOT NULL,
  mime text NOT NULL,
  bytes integer NOT NULL CHECK (bytes > 0),
  storage_path text NOT NULL,
  public_url text NOT NULL,
  message_id uuid REFERENCES public.panel_team_messages(id) ON DELETE SET NULL,
  deleted_at timestamptz,
  CONSTRAINT panel_chat_attachments_thread_ok CHECK (
    thread LIKE 'client:%' OR thread LIKE 'dm:%'
  ),
  CONSTRAINT panel_chat_attachments_path_len CHECK (char_length(storage_path) BETWEEN 8 AND 400)
);

CREATE INDEX IF NOT EXISTS panel_chat_attachments_thread_idx
  ON public.panel_chat_attachments (thread, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS panel_chat_attachments_uploader_idx
  ON public.panel_chat_attachments (uploader_id, created_at DESC);

ALTER TABLE public.panel_chat_attachments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS panel_chat_attachments_select ON public.panel_chat_attachments;
CREATE POLICY panel_chat_attachments_select ON public.panel_chat_attachments
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND public.panel_chat_thread_can_access(thread)
  );

DROP POLICY IF EXISTS panel_chat_attachments_admin_select_all ON public.panel_chat_attachments;
CREATE POLICY panel_chat_attachments_admin_select_all ON public.panel_chat_attachments
  FOR SELECT TO authenticated
  USING (public.is_panel_admin());

GRANT SELECT ON public.panel_chat_attachments TO authenticated;

GRANT EXECUTE ON FUNCTION public.panel_client_chat_request_admin_alert(uuid, uuid, text, text) TO service_role;
