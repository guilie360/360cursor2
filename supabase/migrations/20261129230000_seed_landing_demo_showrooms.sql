-- Landing demos (apartamento / estudio / coliving) as editable hosted showrooms

DROP FUNCTION IF EXISTS public.panel_hosted_showroom_by_slug(text);

CREATE FUNCTION public.panel_hosted_showroom_by_slug(p_slug text)
RETURNS TABLE (
  id uuid,
  title text,
  slug text,
  embed_url text,
  kind text,
  published boolean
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
  SELECT h.id, h.title, h.slug, h.embed_url, h.kind, h.published
  FROM public.panel_hosted_showrooms h
  WHERE lower(h.slug) = v_slug
    AND (
      h.published = true
      OR lower(coalesce(h.kind, '')) = 'demo'
    )
  LIMIT 1;
END;
$function$;

REVOKE ALL ON FUNCTION public.panel_hosted_showroom_by_slug(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_hosted_showroom_by_slug(text) TO anon, authenticated;

INSERT INTO public.panel_hosted_showrooms (title, slug, embed_url, kind, published)
SELECT v.title, v.slug, v.embed_url, v.kind, v.published
FROM (
  VALUES
    ('Apartamento', 'apartamento', 'https://pending.invalid/apartamento', 'demo', false),
    ('Estudio', 'estudio', 'https://pending.invalid/estudio', 'demo', false),
    ('Coliving', 'coliving', 'https://pending.invalid/coliving', 'demo', false)
) AS v(title, slug, embed_url, kind, published)
WHERE NOT EXISTS (
  SELECT 1 FROM public.panel_hosted_showrooms h WHERE lower(h.slug) = lower(v.slug)
);
