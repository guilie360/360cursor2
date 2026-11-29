/**
 * Chat attachments → Bunny Storage (boxies zone).
 * POST multipart: file, thread, caption?
 * POST JSON: { action: "list"|"delete", ... }
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-authorization",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const IMAGE_MAX = 8 * 1024 * 1024;
const PDF_MAX = 12 * 1024 * 1024;
const ALLOWED = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
]);

const BUNNY_REGION_HOSTS = [
  "storage.bunnycdn.com",
  "de.storage.bunnycdn.com",
  "ny.storage.bunnycdn.com",
  "la.storage.bunnycdn.com",
  "uk.storage.bunnycdn.com",
  "sg.storage.bunnycdn.com",
  "syd.storage.bunnycdn.com",
  "br.storage.bunnycdn.com",
  "jh.storage.bunnycdn.com",
];

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function firstEnv(names: string[]): string {
  for (const name of names) {
    const value = (Deno.env.get(name) || "").trim();
    if (value) return value;
  }
  return "";
}

function getBunnyConfig() {
  const accessKey = firstEnv([
    "BUNNY_STORAGE_ACCESS_KEY",
    "BUNNY_ACCESS_KEY",
    "BUNNY_STORAGE_PASSWORD",
    "BUNNY_ZONE_PASSWORD",
    "BUNNY_STORAGE_ZONE_PASSWORD",
  ]);
  const zone = firstEnv(["BUNNY_STORAGE_ZONE", "BUNNY_ZONE", "BUNNY_ZONE_NAME"]) ||
    "boxies";
  const cdnBase = (
    firstEnv(["BUNNY_CDN_BASE", "BUNNY_PULL_ZONE", "BUNNY_CDN_URL"]) ||
    "https://boxies.b-cdn.net"
  ).replace(/\/$/, "");
  const hostname = (
    firstEnv([
      "BUNNY_STORAGE_HOSTNAME",
      "BUNNY_STORAGE_HOST",
      "BUNNY_STORAGE_ENDPOINT",
    ]) || "storage.bunnycdn.com"
  )
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "")
    .replace(/\/.*/, "");
  return { accessKey, zone, cdnBase, hostname };
}

function getAnonKey() {
  return (
    Deno.env.get("SUPABASE_ANON_KEY") ||
    (() => {
      try {
        const keys = JSON.parse(
          Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}",
        );
        return keys.default || "";
      } catch {
        return "";
      }
    })()
  );
}

function createServiceClient() {
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!serviceKey) return null;
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function createUserClient(req: Request) {
  const authHeader = req.headers.get("Authorization") || "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = getAnonKey();
  const supabase = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data, error } = await supabase.auth.getUser();
  if (error || !data?.user) {
    return { supabase: null, user: null, error: error?.message || "No autenticado" };
  }
  return { supabase, user: data.user, error: null };
}

function sanitizeFilename(name: string): string {
  const base = String(name || "file")
    .normalize("NFKD")
    .replace(/[^\w.\-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^\.+/, "")
    .slice(0, 100);
  return base || `file-${Date.now()}`;
}

function encodeStoragePath(storagePath: string): string {
  return String(storagePath || "")
    .split("/")
    .filter((s) => s.length > 0)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function maxBytesForMime(mime: string): number {
  return mime === "application/pdf" ? PDF_MAX : IMAGE_MAX;
}

function normalizeMime(file: File): string {
  const raw = String(file.type || "").toLowerCase().trim();
  if (raw === "image/jpg") return "image/jpeg";
  if (raw) return raw;
  const name = String(file.name || "").toLowerCase();
  if (/\.pdf$/.test(name)) return "application/pdf";
  if (/\.jpe?g$/.test(name)) return "image/jpeg";
  if (/\.png$/.test(name)) return "image/png";
  if (/\.webp$/.test(name)) return "image/webp";
  if (/\.gif$/.test(name)) return "image/gif";
  return "";
}

function isUploadBlob(value: FormDataEntryValue | null): value is Blob {
  return !!value && typeof value !== "string" &&
    typeof (value as Blob).arrayBuffer === "function";
}

async function bunnyPutOnce(
  hostname: string,
  zone: string,
  accessKey: string,
  storagePath: string,
  body: Blob,
  contentType: string,
) {
  const url = `https://${hostname}/${zone}/${encodeStoragePath(storagePath)}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      AccessKey: accessKey,
      "Content-Type": contentType || "application/octet-stream",
    },
    body,
  });
  const text = await res.text().catch(() => "");
  return { ok: res.ok, status: res.status, body: text, url, hostname };
}

async function bunnyPut(
  preferredHost: string,
  zone: string,
  accessKey: string,
  storagePath: string,
  bytes: Uint8Array,
  contentType: string,
) {
  const mime = contentType || "application/octet-stream";
  const blob = new Blob([bytes], { type: mime });
  const hosts = [preferredHost]
    .concat(BUNNY_REGION_HOSTS)
    .filter((h, i, arr) => h && arr.indexOf(h) === i);
  let last: { ok: boolean; status: number; body: string; url: string; hostname: string } | null =
    null;
  for (const host of hosts) {
    last = await bunnyPutOnce(host, zone, accessKey, storagePath, blob, mime);
    if (last.ok) {
      return { status: last.status, body: last.body, url: last.url, hostname: host };
    }
    if (last.status !== 401) break;
  }
  throw new Error(
    `Bunny upload failed (${last?.status ?? "?"}): ${(last?.body || "").slice(0, 200) || "sin body"}`,
  );
}

async function bunnyDelete(
  hostname: string,
  zone: string,
  accessKey: string,
  storagePath: string,
) {
  const url = `https://${hostname}/${zone}/${encodeStoragePath(storagePath)}`;
  const res = await fetch(url, {
    method: "DELETE",
    headers: { AccessKey: accessKey },
  });
  if (!res.ok && res.status !== 404) {
    const text = await res.text().catch(() => "");
    throw new Error(`Bunny delete failed (${res.status}): ${text.slice(0, 200)}`);
  }
}

function isValidThread(thread: string): boolean {
  return thread.startsWith("client:") || thread.startsWith("dm:");
}

async function assertThreadAccess(
  // deno-lint-ignore no-explicit-any
  userClient: any,
  thread: string,
): Promise<{ ok: boolean; error?: string }> {
  const { data, error } = await userClient.rpc("panel_chat_thread_can_access", {
    p_thread: thread,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "Sin permiso para este chat" };
  return { ok: true };
}

async function handleUpload(req: Request) {
  const { supabase, user, error: authErr } = await createUserClient(req);
  if (!supabase || !user) return json(401, { ok: false, error: authErr || "No autenticado" });

  const bunny = getBunnyConfig();
  if (!bunny.accessKey) {
    return json(500, {
      ok: false,
      error: "BUNNY_STORAGE_ACCESS_KEY no configurada",
    });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return json(400, { ok: false, error: "Formulario inválido" });
  }

  const thread = String(form.get("thread") || "").trim();
  const caption = String(form.get("caption") || "").trim();
  const fileEntry = form.get("file");
  if (!isValidThread(thread)) {
    return json(400, { ok: false, error: "Hilo inválido (solo client:* o dm:*)" });
  }
  if (!isUploadBlob(fileEntry)) {
    return json(400, { ok: false, error: "Archivo requerido" });
  }
  const file = fileEntry as File;
  const mime = normalizeMime(file);
  if (!ALLOWED.has(mime)) {
    return json(400, {
      ok: false,
      error: "Solo imágenes (JPG/PNG/WEBP/GIF) o PDF",
      code: "MIME_NOT_ALLOWED",
    });
  }
  const size = Number(file.size || 0);
  const maxBytes = maxBytesForMime(mime);
  if (!Number.isFinite(size) || size <= 0) {
    return json(400, { ok: false, error: "Archivo vacío" });
  }
  if (size > maxBytes) {
    return json(413, {
      ok: false,
      error: `Archivo demasiado grande (máx ${Math.round(maxBytes / (1024 * 1024))} MB)`,
      code: "FILE_TOO_LARGE",
      maxBytes,
    });
  }

  const access = await assertThreadAccess(supabase, thread);
  if (!access.ok) return json(403, { ok: false, error: access.error || "Sin permiso" });

  const service = createServiceClient();
  if (!service) return json(500, { ok: false, error: "Service role no disponible" });

  const { data: prof } = await service
    .from("profiles")
    .select("nombre_visible,nombre,rol")
    .eq("id", user.id)
    .maybeSingle();
  const uploaderName = String(
    prof?.nombre_visible || prof?.nombre || user.email || "Usuario",
  ).trim();
  const uploaderRol = String(prof?.rol || "usuario").toLowerCase();

  const safeName = sanitizeFilename(file.name || "archivo");
  const now = new Date();
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const id = crypto.randomUUID();
  const storagePath = `chat/${yyyy}/${mm}/${id}-${safeName}`;
  const bytes = new Uint8Array(await file.arrayBuffer());

  try {
    await bunnyPut(bunny.hostname, bunny.zone, bunny.accessKey, storagePath, bytes, mime);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return json(502, { ok: false, error: message, code: "BUNNY_UPLOAD_FAILED" });
  }

  const publicUrl = `${bunny.cdnBase}/${storagePath}`;
  const bodyText = caption ||
    (mime.startsWith("image/") ? "📷 Imagen" : "📄 PDF") + `: ${safeName}`;

  const msgInsert = await service
    .from("panel_team_messages")
    .insert({
      sender_id: user.id,
      sender_name: uploaderName,
      sender_rol: uploaderRol,
      thread,
      kind: "attachment",
      body: bodyText,
      meta: {
        attachment_id: id,
        url: publicUrl,
        mime,
        file_name: safeName,
        bytes: size,
        storage_path: storagePath,
      },
    })
    .select("*")
    .single();

  if (msgInsert.error || !msgInsert.data) {
    try {
      await bunnyDelete(bunny.hostname, bunny.zone, bunny.accessKey, storagePath);
    } catch {
      /* ignore */
    }
    return json(500, {
      ok: false,
      error: msgInsert.error?.message || "No se pudo guardar el mensaje",
    });
  }

  const attInsert = await service.from("panel_chat_attachments").insert({
    id,
    thread,
    uploader_id: user.id,
    uploader_rol: uploaderRol,
    file_name: safeName,
    mime,
    bytes: size,
    storage_path: storagePath,
    public_url: publicUrl,
    message_id: msgInsert.data.id,
  }).select("*").single();

  if (attInsert.error) {
    console.error("[panel-chat-attach] attachment insert", attInsert.error.message);
  } else {
    /* Ensure message meta has real attachment id even if insert used same id */
    await service
      .from("panel_team_messages")
      .update({
        meta: {
          ...(msgInsert.data.meta || {}),
          attachment_id: attInsert.data?.id || id,
          url: publicUrl,
          mime,
          file_name: safeName,
          bytes: size,
          storage_path: storagePath,
        },
      })
      .eq("id", msgInsert.data.id);
  }

  if (thread.startsWith("client:") && uploaderRol === "cliente") {
    const clientId = thread.slice(7);
    try {
      await service.rpc("panel_client_chat_request_admin_alert", {
        p_message_id: msgInsert.data.id,
        p_client_id: clientId,
        p_client_name: uploaderName,
        p_body: bodyText,
      });
    } catch (e) {
      console.warn("[panel-chat-attach] notify", e);
    }
  }

  return json(200, {
    ok: true,
    attachment: attInsert.data || {
      id,
      thread,
      public_url: publicUrl,
      storage_path: storagePath,
      file_name: safeName,
      mime,
      bytes: size,
    },
    message: msgInsert.data,
  });
}

async function handleList(req: Request, body: Record<string, unknown>) {
  const { supabase, user, error: authErr } = await createUserClient(req);
  if (!supabase || !user) return json(401, { ok: false, error: authErr || "No autenticado" });

  const service = createServiceClient();
  if (!service) return json(500, { ok: false, error: "Service role no disponible" });

  const { data: prof } = await service
    .from("profiles")
    .select("rol")
    .eq("id", user.id)
    .maybeSingle();
  const rol = String(prof?.rol || "").toLowerCase();
  if (rol !== "admin" && rol !== "super_admin") {
    return json(403, { ok: false, error: "Solo admin puede listar archivos del chat" });
  }

  const limit = Math.max(1, Math.min(Number(body.limit || 80) || 80, 200));
  const { data, error } = await service
    .from("panel_chat_attachments")
    .select(
      "id,created_at,thread,uploader_id,uploader_rol,file_name,mime,bytes,public_url,storage_path,message_id",
    )
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) return json(500, { ok: false, error: error.message });
  return json(200, { ok: true, items: data || [] });
}

async function handleDelete(req: Request, body: Record<string, unknown>) {
  const { supabase, user, error: authErr } = await createUserClient(req);
  if (!supabase || !user) return json(401, { ok: false, error: authErr || "No autenticado" });

  const attachmentId = String(body.attachment_id || "").trim();
  if (!attachmentId) return json(400, { ok: false, error: "Falta attachment_id" });

  const service = createServiceClient();
  if (!service) return json(500, { ok: false, error: "Service role no disponible" });

  const { data: row, error } = await service
    .from("panel_chat_attachments")
    .select("*")
    .eq("id", attachmentId)
    .maybeSingle();
  if (error) return json(500, { ok: false, error: error.message });
  if (!row) return json(404, { ok: false, error: "Archivo no encontrado" });
  if (row.deleted_at) return json(200, { ok: true, deleted: true, already: true });

  const { data: prof } = await service
    .from("profiles")
    .select("rol")
    .eq("id", user.id)
    .maybeSingle();
  const rol = String(prof?.rol || "").toLowerCase();
  const isAdmin = rol === "admin" || rol === "super_admin";
  const isUploader = String(row.uploader_id) === String(user.id);
  if (!isAdmin && !isUploader) {
    return json(403, { ok: false, error: "Sin permiso para borrar este archivo" });
  }
  if (!isAdmin) {
    const access = await assertThreadAccess(supabase, row.thread);
    if (!access.ok) return json(403, { ok: false, error: access.error || "Sin permiso" });
  }

  const bunny = getBunnyConfig();
  if (!bunny.accessKey) {
    return json(500, { ok: false, error: "BUNNY_STORAGE_ACCESS_KEY no configurada" });
  }

  try {
    await bunnyDelete(bunny.hostname, bunny.zone, bunny.accessKey, row.storage_path);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return json(502, { ok: false, error: message, code: "BUNNY_DELETE_FAILED" });
  }

  await service
    .from("panel_chat_attachments")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", attachmentId);

  if (row.message_id) {
    await service
      .from("panel_team_messages")
      .update({
        body: "Archivo eliminado",
        meta: {
          attachment_id: attachmentId,
          deleted: true,
          file_name: row.file_name,
        },
      })
      .eq("id", row.message_id);
  }

  return json(200, { ok: true, deleted: true, attachment_id: attachmentId });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json(405, { ok: false, error: "Method not allowed" });

  const ct = (req.headers.get("content-type") || "").toLowerCase();
  try {
    if (ct.includes("multipart/form-data")) {
      return await handleUpload(req);
    }
    const body = await req.json().catch(() => ({})) as Record<string, unknown>;
    const action = String(body.action || "").toLowerCase();
    if (action === "list") return await handleList(req, body);
    if (action === "delete") return await handleDelete(req, body);
    return json(400, {
      ok: false,
      error: 'Usa multipart upload o JSON { action: "list"|"delete", ... }',
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[panel-chat-attach]", message);
    return json(500, { ok: false, error: message });
  }
});
