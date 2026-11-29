/**
 * Admin: listar / eliminar cuentas cliente (Mi perfil) y datos asociados.
 * Auth: JWT admin | super_admin. Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const TEAM_ROLES = new Set(["hunter", "admin", "super_admin", "asesor"]);
const ADMIN_ROLES = new Set(["admin", "super_admin"]);

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

/** Contraseña visible = dígitos del celular sin +57 / +34. */
function phonePassword(raw: string): string {
  let digits = String(raw || "").replace(/\D/g, "");
  if (digits.startsWith("57") && digits.length >= 12) digits = digits.slice(2);
  else if (digits.startsWith("34") && digits.length >= 11) digits = digits.slice(2);
  else if (digits.startsWith("0") && digits.length > 1) {
    digits = digits.replace(/^0+/, "");
  }
  return digits;
}

function packageSummary(snapshot: unknown, label: string, totalCents: number): string {
  const parts: string[] = [];
  if (label) parts.push(label);
  if (snapshot && typeof snapshot === "object") {
    const s = snapshot as Record<string, unknown>;
    const area = s.area ?? s.m2 ?? s.metros;
    const floors = s.floors ?? s.plantas;
    const pkg = s.packageName || s.paquete || s.package;
    if (pkg) parts.push(String(pkg));
    if (area != null && area !== "") parts.push(`${area} m²`);
    if (floors != null && floors !== "") parts.push(`${floors} planta(s)`);
  }
  if (totalCents > 0) {
    parts.push(`${(totalCents / 100).toLocaleString("es-ES")} €`);
  }
  return parts.filter(Boolean).join(" · ") || "Sin paquete";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!supabaseUrl || !serviceKey) {
    return json(500, { error: "Faltan secretos Supabase en la Edge Function." });
  }

  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return json(401, { error: "Debes iniciar sesión como admin." });
  }

  const userClient = createClient(supabaseUrl, anonKey || serviceKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData?.user) {
    return json(401, { error: "Sesión inválida." });
  }

  const admin = createClient(supabaseUrl, serviceKey);
  const { data: prof } = await admin
    .from("profiles")
    .select("rol")
    .eq("id", userData.user.id)
    .maybeSingle();
  const rol = String(prof?.rol || "").toLowerCase();
  if (!ADMIN_ROLES.has(rol)) {
    return json(403, { error: "Solo admin puede gestionar la base de datos de clientes." });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "JSON inválido." });
  }

  const action = String(body.action || "list").toLowerCase();

  if (action === "list") {
    const { data: usersPage, error: listErr } = await admin.auth.admin.listUsers({
      page: 1,
      perPage: 200,
    });
    if (listErr) {
      return json(500, { error: listErr.message || "No se pudieron listar usuarios." });
    }

    const users = usersPage?.users || [];
    const ids = users.map((u) => u.id);
    const { data: profiles } = await admin
      .from("profiles")
      .select("id,rol,nombre,nombre_visible,telefono,etapa_nombre,etapa_pct,created_at")
      .in("id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);

    const profileById = new Map((profiles || []).map((p) => [p.id, p]));

    const { data: pedidos } = await admin
      .from("panel_pedidos")
      .select(
        "id,customer_name,customer_email,proyecto_label,quote_total_cents,deposit_cents,balance_cents,status,quote_snapshot,contrato_url,showroom_url,showroom_thumb_url,drive_folder_url,is_test,created_at",
      )
      .order("created_at", { ascending: false })
      .limit(300);

    const { data: quotes } = await admin
      .from("panel_cotizaciones")
      .select(
        "id,customer_name,customer_email,customer_phone,proyecto_label,total_cents,quote_snapshot,is_test,created_at,pedido_id",
      )
      .order("created_at", { ascending: false })
      .limit(300);

    const pedidosByEmail = new Map<string, typeof pedidos>();
    for (const p of pedidos || []) {
      const key = String(p.customer_email || "").trim().toLowerCase();
      if (!key) continue;
      const arr = pedidosByEmail.get(key) || [];
      arr.push(p);
      pedidosByEmail.set(key, arr);
    }
    const quotesByEmail = new Map<string, typeof quotes>();
    for (const q of quotes || []) {
      const key = String(q.customer_email || "").trim().toLowerCase();
      if (!key) continue;
      const arr = quotesByEmail.get(key) || [];
      arr.push(q);
      quotesByEmail.set(key, arr);
    }

    const clients = [];
    for (const u of users) {
      const p = profileById.get(u.id);
      const userRol = String(p?.rol || "usuario").toLowerCase();
      if (TEAM_ROLES.has(userRol)) continue;

      const meta = (u.user_metadata || {}) as Record<string, unknown>;
      const hint = String(meta.phone_password_hint || "");
      const telefono = String(meta.telefono || meta.phone || "");
      const email = String(u.email || "").trim().toLowerCase();
      const pedList = pedidosByEmail.get(email) || [];
      const quoteList = quotesByEmail.get(email) || [];
      const isClientRole = userRol === "cliente";
      const isPortalAccount = hint === "celular_sin_prefijo" || !!telefono;
      const hasOrders = pedList.length > 0 || quoteList.length > 0;

      // Solo cuentas de portal cliente / con pedidos (evita spam de visitantes OAuth)
      if (!isClientRole && !isPortalAccount && !hasOrders) continue;

      const phoneFromQuote = String(quoteList[0]?.customer_phone || "");
      const phoneRaw = telefono || phoneFromQuote;
      const password = phonePassword(phoneRaw);
      const latestPed = pedList[0] || null;
      const latestQuote = quoteList[0] || null;
      const totalCents = Number(
        latestPed?.quote_total_cents || latestQuote?.total_cents || 0,
      );
      const label = String(
        latestPed?.proyecto_label || latestQuote?.proyecto_label || "",
      );
      const snapshot = latestPed?.quote_snapshot || latestQuote?.quote_snapshot || null;

      clients.push({
        id: u.id,
        email,
        name: String(
          p?.nombre_visible || p?.nombre || meta.nombre || meta.nombres || email.split("@")[0],
        ),
        rol: userRol,
        telefono: phoneRaw || String(p?.telefono || ""),
        password_hint: password || null,
        etapa_nombre: String(p?.etapa_nombre || "") || null,
        etapa_pct: Number(p?.etapa_pct || 0),
        created_at: u.created_at,
        pedidos_count: pedList.length,
        cotizaciones_count: quoteList.length,
        latest_pedido: latestPed
          ? {
            id: latestPed.id,
            status: latestPed.status,
            proyecto_label: latestPed.proyecto_label,
            quote_total_cents: latestPed.quote_total_cents,
            deposit_cents: latestPed.deposit_cents,
            balance_cents: latestPed.balance_cents,
            contrato_url: latestPed.contrato_url || null,
            showroom_url: latestPed.showroom_url || null,
            showroom_thumb_url: latestPed.showroom_thumb_url || null,
            drive_folder_url: latestPed.drive_folder_url || null,
            is_test: !!latestPed.is_test,
            created_at: latestPed.created_at,
            summary: packageSummary(
              latestPed.quote_snapshot,
              String(latestPed.proyecto_label || ""),
              Number(latestPed.quote_total_cents || 0),
            ),
          }
          : null,
        latest_cotizacion: latestQuote
          ? {
            id: latestQuote.id,
            proyecto_label: latestQuote.proyecto_label,
            total_cents: latestQuote.total_cents,
            is_test: !!latestQuote.is_test,
            created_at: latestQuote.created_at,
            summary: packageSummary(
              latestQuote.quote_snapshot,
              String(latestQuote.proyecto_label || ""),
              Number(latestQuote.total_cents || 0),
            ),
          }
          : null,
        package_summary: packageSummary(snapshot, label, totalCents),
      });
    }

    clients.sort((a, b) =>
      String(b.created_at).localeCompare(String(a.created_at))
    );

    return json(200, { ok: true, clients, count: clients.length });
  }

  if (action === "update_stage") {
    const userId = String(body.user_id || body.id || "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(userId)) {
      return json(400, { error: "user_id inválido." });
    }
    let pct = Math.round(Number(body.etapa_pct));
    if (!Number.isFinite(pct)) pct = 0;
    pct = Math.max(0, Math.min(100, pct));
    pct = Math.round(pct / 5) * 5;
    const nombre = String(body.etapa_nombre || "").trim().slice(0, 80);

    const { data: targetProf } = await admin
      .from("profiles")
      .select("rol")
      .eq("id", userId)
      .maybeSingle();
    const targetRol = String(targetProf?.rol || "usuario").toLowerCase();
    if (TEAM_ROLES.has(targetRol)) {
      return json(403, { error: "No aplica a cuentas del equipo." });
    }

    const { error: upErr } = await admin
      .from("profiles")
      .update({
        etapa_pct: pct,
        etapa_nombre: nombre || null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", userId);
    if (upErr) return json(400, { error: upErr.message || "No se pudo guardar la etapa." });
    return json(200, { ok: true, user_id: userId, etapa_pct: pct, etapa_nombre: nombre || null });
  }

  if (action === "update_contrato") {
    const userId = String(body.user_id || body.id || "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(userId)) {
      return json(400, { error: "user_id inválido." });
    }
    const contratoUrl = String(body.contrato_url || "").trim().slice(0, 2000);
    if (contratoUrl && !/^https?:\/\//i.test(contratoUrl)) {
      return json(400, { error: "La URL del contrato debe empezar por http(s)://" });
    }

    const { data: targetUser } = await admin.auth.admin.getUserById(userId);
    const email = String(targetUser?.user?.email || "").trim().toLowerCase();
    if (!email) return json(404, { error: "Cliente sin correo." });

    const { data: ped } = await admin
      .from("panel_pedidos")
      .select("id")
      .eq("customer_email", email)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!ped?.id) {
      return json(404, { error: "Este cliente aún no tiene pedido." });
    }

    const { error: upErr } = await admin
      .from("panel_pedidos")
      .update({
        contrato_url: contratoUrl || null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", ped.id);
    if (upErr) {
      return json(400, { error: upErr.message || "No se pudo guardar el contrato." });
    }
    return json(200, {
      ok: true,
      user_id: userId,
      pedido_id: ped.id,
      contrato_url: contratoUrl || null,
    });
  }

  if (action === "update_showrooms") {
    const userId = String(body.user_id || body.id || "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(userId)) {
      return json(400, { error: "user_id inválido." });
    }
    function cleanUrl(raw: unknown, label: string): string {
      const url = String(raw || "").trim().slice(0, 2000);
      if (url && !/^https?:\/\//i.test(url)) {
        throw new Error(`La URL de ${label} debe empezar por http(s)://`);
      }
      return url;
    }
    let showroomUrl = "";
    let thumbUrl = "";
    let driveUrl = "";
    try {
      showroomUrl = cleanUrl(body.showroom_url, "showroom");
      thumbUrl = cleanUrl(body.showroom_thumb_url, "miniatura");
      driveUrl = cleanUrl(body.drive_folder_url, "Drive");
    } catch (e) {
      return json(400, { error: e instanceof Error ? e.message : "URL inválida." });
    }

    const { data: targetUser } = await admin.auth.admin.getUserById(userId);
    const email = String(targetUser?.user?.email || "").trim().toLowerCase();
    if (!email) return json(404, { error: "Cliente sin correo." });

    let pedId = String(body.pedido_id || "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(pedId)) {
      const { data: ped } = await admin
        .from("panel_pedidos")
        .select("id")
        .eq("customer_email", email)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      pedId = ped?.id || "";
    }
    if (!pedId) {
      return json(404, { error: "Este cliente aún no tiene pedido." });
    }

    const { error: upErr } = await admin
      .from("panel_pedidos")
      .update({
        showroom_url: showroomUrl || null,
        showroom_thumb_url: thumbUrl || null,
        drive_folder_url: driveUrl || null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", pedId)
      .eq("customer_email", email);
    if (upErr) {
      return json(400, { error: upErr.message || "No se pudo guardar el showroom." });
    }
    return json(200, {
      ok: true,
      user_id: userId,
      pedido_id: pedId,
      showroom_url: showroomUrl || null,
      showroom_thumb_url: thumbUrl || null,
      drive_folder_url: driveUrl || null,
    });
  }

  if (action === "delete") {
    const userId = String(body.user_id || body.id || "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(userId)) {
      return json(400, { error: "user_id inválido." });
    }
    if (userId === userData.user.id) {
      return json(400, { error: "No puedes eliminar tu propia cuenta admin." });
    }

    const { data: targetProf } = await admin
      .from("profiles")
      .select("rol,nombre_visible")
      .eq("id", userId)
      .maybeSingle();
    const targetRol = String(targetProf?.rol || "usuario").toLowerCase();
    if (TEAM_ROLES.has(targetRol)) {
      return json(403, { error: "No se pueden eliminar cuentas del equipo." });
    }

    const { data: targetUser } = await admin.auth.admin.getUserById(userId);
    const email = String(targetUser?.user?.email || "").trim().toLowerCase();

    // Limpia datos asociados al correo (pedidos / cobros / cotizaciones)
    if (email) {
      const { data: pedIds } = await admin
        .from("panel_pedidos")
        .select("id")
        .eq("customer_email", email);
      const ids = (pedIds || []).map((r) => r.id);
      if (ids.length) {
        await admin.from("panel_cobros").delete().in("pedido_id", ids);
        await admin.from("panel_pedidos").delete().in("id", ids);
      }
      await admin.from("panel_cotizaciones").delete().eq("customer_email", email);
    }

    // Mensajes de chat del cliente
    await admin.from("panel_team_messages").delete().eq("sender_id", userId);
    await admin.from("panel_team_messages").delete().eq("thread", `client:${userId}`);
    await admin.from("panel_chat_clears").delete().eq("user_id", userId);
    await admin.from("profiles").delete().eq("id", userId);

    const del = await admin.auth.admin.deleteUser(userId);
    if (del.error) {
      return json(400, { error: del.error.message || "No se pudo eliminar el usuario." });
    }

    return json(200, {
      ok: true,
      deleted: userId,
      email,
      name: targetProf?.nombre_visible || null,
    });
  }

  /* ——— Cuentas de equipo (hunter/admin/asesor) ——— */
  if (action === "list_team") {
    const { data: usersPage, error: listErr } = await admin.auth.admin.listUsers({
      page: 1,
      perPage: 200,
    });
    if (listErr) {
      return json(500, { error: listErr.message || "No se pudieron listar usuarios." });
    }
    const users = usersPage?.users || [];
    const ids = users.map((u) => u.id);
    const { data: profiles } = await admin
      .from("profiles")
      .select("id,rol,nombre,nombre_visible,created_at")
      .in("id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
    const profileById = new Map((profiles || []).map((p) => [p.id, p]));
    const team = [];
    for (const u of users) {
      const p = profileById.get(u.id);
      const userRol = String(p?.rol || "usuario").toLowerCase();
      if (!TEAM_ROLES.has(userRol) && userRol !== "usuario") continue;
      if (userRol === "cliente") continue;
      /* Solo roles de equipo conocidos; excluye visitantes sueltos sin rol equipo */
      if (!TEAM_ROLES.has(userRol)) continue;
      const meta = (u.user_metadata || {}) as Record<string, unknown>;
      team.push({
        id: u.id,
        email: String(u.email || "").toLowerCase(),
        name: String(p?.nombre_visible || p?.nombre || meta.nombre || meta.name || "").trim() ||
          String(u.email || "").split("@")[0],
        rol: userRol,
        password_hint: String(meta.login_password_hint || "") || null,
        created_at: u.created_at || p?.created_at || null,
      });
    }
    team.sort((a, b) => String(a.name).localeCompare(String(b.name), "es"));
    return json(200, { ok: true, team, count: team.length });
  }

  if (action === "upsert_team") {
    const email = String(body.email || "").trim().toLowerCase();
    const name = String(body.name || body.nombre || "").trim().slice(0, 120);
    let role = String(body.rol || body.role || "hunter").trim().toLowerCase();
    const password = String(body.password || "").trim();
    const userId = String(body.user_id || body.id || "").trim();

    if (!TEAM_ROLES.has(role)) role = "hunter";
    if (role === "super_admin" && rol !== "super_admin") {
      return json(403, { error: "Solo super_admin puede asignar ese rol." });
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json(400, { error: "Correo inválido." });
    }
    if (!userId && password.length < 6) {
      return json(400, { error: "La contraseña debe tener al menos 6 caracteres." });
    }
    if (password && password.length < 6) {
      return json(400, { error: "La contraseña debe tener al menos 6 caracteres." });
    }

    if (userId) {
      if (!/^[0-9a-f-]{36}$/i.test(userId)) {
        return json(400, { error: "user_id inválido." });
      }
      const patch: Record<string, unknown> = {
        email,
        user_metadata: {
          nombre: name || email.split("@")[0],
          name: name || email.split("@")[0],
        },
      };
      if (password) {
        patch.password = password;
        (patch.user_metadata as Record<string, unknown>).login_password_hint = password;
      } else {
        const { data: existing } = await admin.auth.admin.getUserById(userId);
        const prevMeta = (existing?.user?.user_metadata || {}) as Record<string, unknown>;
        (patch.user_metadata as Record<string, unknown>).login_password_hint =
          prevMeta.login_password_hint || null;
      }
      const upd = await admin.auth.admin.updateUserById(userId, patch);
      if (upd.error) {
        return json(400, { error: upd.error.message || "No se pudo actualizar Auth." });
      }
      await admin.from("profiles").upsert({
        id: userId,
        nombre: name || "",
        nombre_visible: name || email.split("@")[0],
        rol: role,
        updated_at: new Date().toISOString(),
      });
      return json(200, { ok: true, user_id: userId, email, name, rol: role });
    }

    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        nombre: name || email.split("@")[0],
        name: name || email.split("@")[0],
        login_password_hint: password,
      },
    });
    if (created.error || !created.data?.user?.id) {
      return json(400, { error: created.error?.message || "No se pudo crear la cuenta." });
    }
    const newId = created.data.user.id;
    await admin.from("profiles").upsert({
      id: newId,
      nombre: name || "",
      nombre_visible: name || email.split("@")[0],
      rol: role,
      updated_at: new Date().toISOString(),
    });
    return json(200, { ok: true, created: true, user_id: newId, email, name, rol: role });
  }

  if (action === "delete_team") {
    const userId = String(body.user_id || body.id || "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(userId)) {
      return json(400, { error: "user_id inválido." });
    }
    if (userId === userData.user.id) {
      return json(400, { error: "No puedes eliminar tu propia cuenta." });
    }
    const { data: targetProf } = await admin
      .from("profiles")
      .select("rol,nombre_visible")
      .eq("id", userId)
      .maybeSingle();
    const targetRol = String(targetProf?.rol || "").toLowerCase();
    if (!TEAM_ROLES.has(targetRol)) {
      return json(403, { error: "Solo cuentas de equipo." });
    }
    if (targetRol === "super_admin" && rol !== "super_admin") {
      return json(403, { error: "No puedes eliminar un super_admin." });
    }
    await admin.from("panel_client_chat_members").delete().eq("user_id", userId);
    await admin.from("panel_admin_push_subscriptions").delete().eq("user_id", userId);
    await admin.from("panel_chat_clears").delete().eq("user_id", userId);
    await admin.from("profiles").delete().eq("id", userId);
    const del = await admin.auth.admin.deleteUser(userId);
    if (del.error) {
      return json(400, { error: del.error.message || "No se pudo eliminar." });
    }
    return json(200, {
      ok: true,
      deleted: userId,
      name: targetProf?.nombre_visible || null,
    });
  }

  return json(400, {
    error:
      "Acción no soportada. Usa list, list_team, upsert_team, delete_team, update_stage, update_contrato, update_showrooms o delete.",
  });
});
