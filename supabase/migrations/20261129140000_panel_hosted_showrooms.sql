-- Hosted ViewRoom showrooms at 360preventa.com/{slug}

CREATE TABLE IF NOT EXISTS public.panel_hosted_showrooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  title text NOT NULL,
  slug text NOT NULL,
  embed_url text NOT NULL,
  kind text NOT NULL DEFAULT 'showroom' CHECK (kind IN ('showroom', 'demo')),
  published boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT panel_hosted_showrooms_slug_format CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  CONSTRAINT panel_hosted_showrooms_slug_len CHECK (char_length(slug) BETWEEN 2 AND 64),
  CONSTRAINT panel_hosted_showrooms_title_len CHECK (char_length(trim(title)) BETWEEN 1 AND 160),
  CONSTRAINT panel_hosted_showrooms_url_len CHECK (char_length(embed_url) BETWEEN 8 AND 2000)
);

CREATE UNIQUE INDEX IF NOT EXISTS panel_hosted_showrooms_slug_uidx
  ON public.panel_hosted_showrooms (lower(slug));

CREATE INDEX IF NOT EXISTS panel_hosted_showrooms_published_idx
  ON public.panel_hosted_showrooms (published, updated_at DESC);

ALTER TABLE public.panel_hosted_showrooms ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS panel_hosted_showrooms_admin_all ON public.panel_hosted_showrooms;
CREATE POLICY panel_hosted_showrooms_admin_all ON public.panel_hosted_showrooms
  FOR ALL TO authenticated
  USING (public.is_panel_admin())
  WITH CHECK (public.is_panel_admin());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.panel_hosted_showrooms TO authenticated;

CREATE OR REPLACE FUNCTION public.panel_hosted_showroom_reserved_slug(p_slug text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $function$
  SELECT lower(trim(coalesce(p_slug, ''))) = ANY (ARRAY[
    'admin','admin2','auth','boxies','landing','login','miperfil','pagos',
    'cotizar','cotizador','panel_gestion','quotation','css','js','supabase',
    'assets','images','privacidad','condiciones','wp-content','api','hosted',
    'showrooms','s','vr','index','www'
  ]);
$function$;

REVOKE ALL ON FUNCTION public.panel_hosted_showroom_reserved_slug(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_hosted_showroom_reserved_slug(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.panel_hosted_showroom_by_slug(p_slug text)
RETURNS TABLE (
  id uuid,
  title text,
  slug text,
  embed_url text,
  kind text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_slug text := lower(trim(coalesce(p_slug, '')));
BEGIN
  IF v_slug = '' OR public.panel_hosted_showroom_reserved_slug(v_slug) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT h.id, h.title, h.slug, h.embed_url, h.kind
  FROM public.panel_hosted_showrooms h
  WHERE h.published = true
    AND lower(h.slug) = v_slug
  LIMIT 1;
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_hosted_showroom_by_slug(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_hosted_showroom_by_slug(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.panel_hosted_showroom_slug_available(
  p_slug text,
  p_exclude_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_slug text := lower(trim(coalesce(p_slug, '')));
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_panel_admin() THEN
    RAISE EXCEPTION 'Solo admin';
  END IF;

  IF v_slug = '' OR v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' OR char_length(v_slug) < 2 OR char_length(v_slug) > 64 THEN
    RETURN jsonb_build_object('available', false, 'reason', 'invalid');
  END IF;

  IF public.panel_hosted_showroom_reserved_slug(v_slug) THEN
    RETURN jsonb_build_object('available', false, 'reason', 'reserved');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.panel_hosted_showrooms h
    WHERE lower(h.slug) = v_slug
      AND (p_exclude_id IS NULL OR h.id IS DISTINCT FROM p_exclude_id)
  ) THEN
    RETURN jsonb_build_object('available', false, 'reason', 'hosted');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.proyectos p
    WHERE lower(p.slug) = v_slug
  ) THEN
    RETURN jsonb_build_object('available', false, 'reason', 'boxies');
  END IF;

  RETURN jsonb_build_object('available', true, 'reason', 'ok');
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_hosted_showroom_slug_available(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_hosted_showroom_slug_available(text, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.panel_hosted_showrooms_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.updated_at := now();
  NEW.slug := lower(trim(NEW.slug));
  NEW.title := trim(NEW.title);
  NEW.embed_url := trim(NEW.embed_url);
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS panel_hosted_showrooms_touch ON public.panel_hosted_showrooms;
CREATE TRIGGER panel_hosted_showrooms_touch
  BEFORE INSERT OR UPDATE ON public.panel_hosted_showrooms
  FOR EACH ROW
  EXECUTE FUNCTION public.panel_hosted_showrooms_touch_updated_at();
