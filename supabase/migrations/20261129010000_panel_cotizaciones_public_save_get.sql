-- Público: guardar cotización y recuperar por id (deep link PDF → pagar)
-- SECURITY DEFINER: anon no tiene SELECT; insert().select() fallaría.

CREATE OR REPLACE FUNCTION public.panel_cotizaciones_public_save(p jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  new_id uuid;
  v_name text := trim(coalesce(p->>'customer_name', ''));
  v_email text := lower(trim(coalesce(p->>'customer_email', '')));
  v_total int := coalesce((p->>'total_cents')::int, 0);
BEGIN
  IF char_length(v_name) < 2 THEN
    RAISE EXCEPTION 'Nombre obligatorio';
  END IF;
  IF char_length(v_email) < 5 OR position('@' in v_email) = 0 THEN
    RAISE EXCEPTION 'Email inválido';
  END IF;
  IF v_total < 100 THEN
    RAISE EXCEPTION 'Total inválido';
  END IF;

  INSERT INTO public.panel_cotizaciones (
    customer_name,
    customer_email,
    customer_phone,
    customer_country,
    company_name,
    vat_id,
    proyecto_label,
    total_cents,
    currency,
    quote_snapshot,
    source,
    is_test
  ) VALUES (
    left(v_name, 200),
    left(v_email, 320),
    nullif(left(trim(coalesce(p->>'customer_phone', '')), 40), ''),
    nullif(left(trim(coalesce(p->>'customer_country', '')), 8), ''),
    nullif(left(trim(coalesce(p->>'company_name', '')), 200), ''),
    nullif(left(trim(coalesce(p->>'vat_id', '')), 40), ''),
    left(trim(coalesce(nullif(p->>'proyecto_label', ''), 'Showroom 360Preventa')), 200),
    v_total,
    coalesce(nullif(p->>'currency', ''), 'eur'),
    coalesce(p->'quote_snapshot', '{}'::jsonb),
    left(trim(coalesce(nullif(p->>'source', ''), 'cotizador')), 40),
    coalesce((p->>'is_test')::boolean, false)
  )
  RETURNING id INTO new_id;

  RETURN new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.panel_cotizaciones_public_save(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_cotizaciones_public_save(jsonb) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.panel_cotizaciones_public_get(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  r public.panel_cotizaciones%ROWTYPE;
BEGIN
  IF p_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO r FROM public.panel_cotizaciones WHERE id = p_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'id', r.id,
    'customer_name', r.customer_name,
    'customer_email', r.customer_email,
    'customer_phone', r.customer_phone,
    'customer_country', r.customer_country,
    'company_name', r.company_name,
    'vat_id', r.vat_id,
    'proyecto_label', r.proyecto_label,
    'total_cents', r.total_cents,
    'currency', r.currency,
    'quote_snapshot', r.quote_snapshot,
    'pedido_id', r.pedido_id,
    'last_checkout_url', r.last_checkout_url,
    'is_test', r.is_test,
    'created_at', r.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.panel_cotizaciones_public_get(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.panel_cotizaciones_public_get(uuid) TO anon, authenticated;
