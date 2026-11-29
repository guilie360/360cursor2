-- Chat cliente: inbox privado (admin/miembros) — sin spam en hilo Equipo.

-- 1) Membresías del hilo cliente
CREATE TABLE IF NOT EXISTS public.panel_client_chat_members (
  client_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  invited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, user_id)
);

CREATE INDEX IF NOT EXISTS panel_client_chat_members_user_idx
  ON public.panel_client_chat_members (user_id);

ALTER TABLE public.panel_client_chat_members ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS panel_client_chat_members_select ON public.panel_client_chat_members;
CREATE POLICY panel_client_chat_members_select ON public.panel_client_chat_members
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR public.is_panel_admin()
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.panel_client_chat_members TO service_role;
GRANT SELECT ON public.panel_client_chat_members TO authenticated;

-- Throttle push (además de email)
ALTER TABLE public.panel_client_chat_email_throttle
  ADD COLUMN IF NOT EXISTS last_push_at timestamptz;

-- 2) Helpers de acceso
CREATE OR REPLACE FUNCTION public.panel_client_chat_can_access(p_client_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR p_client_id IS NULL THEN
    RETURN false;
  END IF;
  IF public.is_panel_admin() THEN
    RETURN true;
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM public.panel_client_chat_members m
    WHERE m.client_id = p_client_id
      AND m.user_id = auth.uid()
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_client_chat_can_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_client_chat_can_access(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.panel_client_chat_ensure_owners(p_client_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF p_client_id IS NULL THEN
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.panel_client_chat_members m
    WHERE m.client_id = p_client_id AND m.role = 'owner'
  ) THEN
    RETURN;
  END IF;

  INSERT INTO public.panel_client_chat_members (client_id, user_id, role, invited_by)
  SELECT p_client_id, p.id, 'owner', NULL
  FROM public.profiles p
  WHERE lower(coalesce(p.rol, '')) IN ('admin', 'super_admin')
  ON CONFLICT (client_id, user_id) DO UPDATE
    SET role = 'owner';
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_client_chat_ensure_owners(uuid) FROM PUBLIC;

-- 3) Invitar / listar miembros / listar equipo invitable
CREATE OR REPLACE FUNCTION public.panel_client_chat_invite(p_client_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  var_rol text;
BEGIN
  IF v_uid IS NULL OR p_client_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'Datos incompletos';
  END IF;
  IF NOT public.is_panel_admin() THEN
    RAISE EXCEPTION 'Solo admin puede invitar';
  END IF;

  SELECT lower(coalesce(rol, '')) INTO var_rol
  FROM public.profiles WHERE id = p_user_id;
  IF var_rol IS NULL OR var_rol = 'cliente' THEN
    RAISE EXCEPTION 'Solo se puede invitar a miembros del equipo';
  END IF;

  PERFORM public.panel_client_chat_ensure_owners(p_client_id);

  INSERT INTO public.panel_client_chat_members (client_id, user_id, role, invited_by)
  VALUES (p_client_id, p_user_id, 'member', v_uid)
  ON CONFLICT (client_id, user_id) DO NOTHING;

  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_client_chat_invite(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_client_chat_invite(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.panel_client_chat_members_list(p_client_id uuid)
RETURNS TABLE (
  user_id uuid,
  nombre text,
  rol text,
  member_role text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT public.panel_client_chat_can_access(p_client_id) THEN
    RAISE EXCEPTION 'Sin permiso';
  END IF;

  RETURN QUERY
  SELECT
    m.user_id,
    COALESCE(NULLIF(trim(p.nombre_visible), ''), NULLIF(trim(p.nombre), ''), 'Equipo')::text,
    lower(coalesce(p.rol, 'usuario'))::text,
    m.role::text
  FROM public.panel_client_chat_members m
  LEFT JOIN public.profiles p ON p.id = m.user_id
  WHERE m.client_id = p_client_id
  ORDER BY CASE WHEN m.role = 'owner' THEN 0 ELSE 1 END, 2;
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_client_chat_members_list(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_client_chat_members_list(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.panel_client_chat_team_directory()
RETURNS TABLE (
  user_id uuid,
  nombre text,
  rol text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_panel_admin() THEN
    RAISE EXCEPTION 'Solo admin';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    COALESCE(NULLIF(trim(p.nombre_visible), ''), NULLIF(trim(p.nombre), ''), 'Equipo')::text,
    lower(coalesce(p.rol, 'usuario'))::text
  FROM public.profiles p
  WHERE lower(coalesce(p.rol, '')) NOT IN ('cliente', '')
    AND p.id <> auth.uid()
  ORDER BY 2
  LIMIT 80;
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_client_chat_team_directory() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_client_chat_team_directory() TO authenticated;

-- 4) Threads: admin u miembro invitado
CREATE OR REPLACE FUNCTION public.panel_client_chat_threads(p_limit integer DEFAULT 40)
RETURNS TABLE (
  client_id uuid,
  client_name text,
  last_body text,
  last_at timestamptz,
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
    (
      SELECT m2.body
      FROM public.panel_team_messages m2
      WHERE m2.thread = m.thread
      ORDER BY m2.created_at DESC
      LIMIT 1
    ) AS last_body,
    max(m.created_at) AS last_at,
    0 AS unread_hint
  FROM public.panel_team_messages m
  WHERE m.thread LIKE 'client:%'
    AND (
      public.is_panel_admin()
      OR EXISTS (
        SELECT 1 FROM public.panel_client_chat_members mem
        WHERE mem.user_id = v_uid
          AND mem.client_id = substring(m.thread from 8)::uuid
      )
    )
  GROUP BY m.thread
  ORDER BY max(m.created_at) DESC
  LIMIT GREATEST(1, LEAST(coalesce(p_limit, 40), 100));
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_client_chat_threads(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_client_chat_threads(integer) TO authenticated;

-- 5) Post: sin insert en team; owners al primer mensaje; acceso member
CREATE OR REPLACE FUNCTION public.panel_client_chat_post(
  p_body text,
  p_client_id uuid DEFAULT NULL,
  p_kind text DEFAULT 'text',
  p_meta jsonb DEFAULT '{}'::jsonb,
  p_notify_admin boolean DEFAULT false
)
RETURNS public.panel_team_messages
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_name text;
  v_rol text;
  v_thread text;
  v_target uuid;
  v_row public.panel_team_messages;
  v_body text := coalesce(nullif(trim(p_body), ''), '');
  v_do_notify boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión';
  END IF;

  SELECT COALESCE(NULLIF(trim(p.nombre_visible), ''), NULLIF(trim(p.nombre), ''), 'Usuario'),
         lower(COALESCE(p.rol, 'usuario'))
    INTO v_name, v_rol
  FROM public.profiles p WHERE p.id = v_uid;

  IF v_rol = 'cliente' THEN
    v_target := v_uid;
    v_thread := 'client:' || v_uid::text;
    v_do_notify := true;
  ELSIF public.is_panel_admin() OR public.panel_client_chat_can_access(p_client_id) THEN
    IF p_client_id IS NULL THEN
      RAISE EXCEPTION 'Indica el cliente';
    END IF;
    v_target := p_client_id;
    v_thread := 'client:' || p_client_id::text;
    v_do_notify := false;
  ELSE
    RAISE EXCEPTION 'Sin permiso para este chat';
  END IF;

  IF v_body = '' AND coalesce(p_kind, 'text') = 'text' THEN
    RAISE EXCEPTION 'Escribe un mensaje';
  END IF;

  INSERT INTO public.panel_team_messages (sender_id, sender_name, sender_rol, thread, kind, body, meta)
  VALUES (
    v_uid,
    COALESCE(v_name, 'Usuario'),
    COALESCE(v_rol, 'usuario'),
    v_thread,
    COALESCE(NULLIF(trim(p_kind), ''), 'text'),
    v_body,
    COALESCE(p_meta, '{}'::jsonb) || jsonb_build_object('client_id', v_target::text)
  )
  RETURNING * INTO v_row;

  -- Asignar owners admin la primera vez (sin publicar en Equipo)
  PERFORM public.panel_client_chat_ensure_owners(v_target);

  IF v_do_notify THEN
    PERFORM public.panel_client_chat_request_admin_alert(
      v_row.id,
      v_uid,
      COALESCE(v_name, 'Cliente'),
      v_body
    );
  END IF;

  RETURN v_row;
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_client_chat_post(text, uuid, text, jsonb, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_client_chat_post(text, uuid, text, jsonb, boolean) TO authenticated;

-- 6) RLS: miembros invitados pueden leer hilos client:*
DROP POLICY IF EXISTS panel_team_messages_admin_client_select ON public.panel_team_messages;
CREATE POLICY panel_team_messages_admin_client_select ON public.panel_team_messages
  FOR SELECT TO authenticated
  USING (
    thread LIKE 'client:%'
    AND public.panel_client_chat_can_access(substring(thread from 8)::uuid)
  );

-- 7) Limpiar spam histórico en Equipo
DELETE FROM public.panel_team_messages
WHERE thread = 'team' AND kind = 'client_chat';
