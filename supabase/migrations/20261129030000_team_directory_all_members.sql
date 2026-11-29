-- Directorio de equipo visible para cualquier miembro (chats privados).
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
  IF auth.uid() IS NULL OR NOT public.is_panel_team_member() THEN
    RAISE EXCEPTION 'Sin permiso';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    COALESCE(NULLIF(trim(p.nombre_visible), ''), NULLIF(trim(p.nombre), ''), 'Equipo')::text,
    lower(coalesce(p.rol, 'usuario'))::text
  FROM public.profiles p
  WHERE lower(coalesce(p.rol, '')) IN ('hunter', 'admin', 'super_admin', 'asesor')
    AND p.id <> auth.uid()
  ORDER BY 2
  LIMIT 80;
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_client_chat_team_directory() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_client_chat_team_directory() TO authenticated;
