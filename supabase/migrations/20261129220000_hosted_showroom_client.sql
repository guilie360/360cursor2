-- Assign a Mi perfil client to a hosted showroom

ALTER TABLE public.panel_hosted_showrooms
  ADD COLUMN IF NOT EXISTS client_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS panel_hosted_showrooms_client_idx
  ON public.panel_hosted_showrooms (client_id)
  WHERE client_id IS NOT NULL;

-- Clients can read their own assigned published showrooms in Mi perfil
DROP POLICY IF EXISTS panel_hosted_showrooms_client_select ON public.panel_hosted_showrooms;
CREATE POLICY panel_hosted_showrooms_client_select ON public.panel_hosted_showrooms
  FOR SELECT TO authenticated
  USING (
    client_id IS NOT NULL
    AND client_id = (SELECT auth.uid())
    AND published = true
  );

-- Admin helper: list portal clients for the showroom picker
CREATE OR REPLACE FUNCTION public.panel_hosted_showroom_client_options()
RETURNS TABLE (
  id uuid,
  email text,
  name text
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
    lower(coalesce(u.email, ''))::text AS email,
    coalesce(
      nullif(trim(p.nombre_visible), ''),
      nullif(trim(p.nombre), ''),
      split_part(coalesce(u.email, ''), '@', 1),
      'Cliente'
    )::text AS name
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE lower(coalesce(p.rol, '')) = 'cliente'
  ORDER BY 3 ASC, 2 ASC;
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_hosted_showroom_client_options() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_hosted_showroom_client_options() TO authenticated;
