-- Fix DM SELECT: allow either participant of dm:uuidA|uuidB
DROP POLICY IF EXISTS panel_team_messages_dm_select ON public.panel_team_messages;
CREATE POLICY panel_team_messages_dm_select ON public.panel_team_messages
  FOR SELECT TO authenticated
  USING (
    thread LIKE 'dm:%'
    AND public.is_panel_team_member()
    AND (
      split_part(substring(thread from 4), '|', 1) = (auth.uid())::text
      OR split_part(substring(thread from 4), '|', 2) = (auth.uid())::text
    )
  );

-- Enrich client thread list with last sender for unread UI
DROP FUNCTION IF EXISTS public.panel_client_chat_threads(integer);

CREATE OR REPLACE FUNCTION public.panel_client_chat_threads(p_limit integer DEFAULT 40)
RETURNS TABLE (
  client_id uuid,
  client_name text,
  last_body text,
  last_at timestamptz,
  last_sender_id uuid,
  last_sender_rol text,
  unread_hint integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión';
  END IF;
  IF NOT (public.is_panel_admin() OR EXISTS (
    SELECT 1 FROM public.panel_client_chat_members m WHERE m.user_id = v_uid
  )) THEN
    RAISE EXCEPTION 'Sin permiso para listar chats de clientes';
  END IF;

  RETURN QUERY
  SELECT
    substring(m.thread from 8)::uuid AS client_id,
    COALESCE(
      (
        SELECT COALESCE(NULLIF(trim(p.nombre_visible), ''), NULLIF(trim(p.nombre), ''), 'Cliente')
        FROM public.profiles p
        WHERE p.id = substring(m.thread from 8)::uuid
      ),
      NULLIF(trim(max(m.sender_name) FILTER (WHERE m.sender_rol = 'cliente')), ''),
      'Cliente'
    ) AS client_name,
    latest.body AS last_body,
    latest.created_at AS last_at,
    latest.sender_id AS last_sender_id,
    latest.sender_rol AS last_sender_rol,
    CASE
      WHEN lower(coalesce(latest.sender_rol, '')) = 'cliente'
        AND latest.sender_id IS DISTINCT FROM v_uid
      THEN 1 ELSE 0
    END AS unread_hint
  FROM public.panel_team_messages m
  CROSS JOIN LATERAL (
    SELECT m2.body, m2.created_at, m2.sender_id, m2.sender_rol
    FROM public.panel_team_messages m2
    WHERE m2.thread = m.thread
    ORDER BY m2.created_at DESC
    LIMIT 1
  ) latest
  WHERE m.thread LIKE 'client:%'
    AND (
      public.is_panel_admin()
      OR EXISTS (
        SELECT 1 FROM public.panel_client_chat_members mem
        WHERE mem.user_id = v_uid
          AND mem.client_id = substring(m.thread from 8)::uuid
      )
    )
  GROUP BY m.thread, latest.body, latest.created_at, latest.sender_id, latest.sender_rol, v_uid
  ORDER BY latest.created_at DESC
  LIMIT GREATEST(1, LEAST(coalesce(p_limit, 40), 100));
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_client_chat_threads(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_client_chat_threads(integer) TO authenticated;
