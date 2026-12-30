import { requireActiveSession } from "../_auth.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

export async function onRequestPost(context) {
  try {
    const { request, env } = context;

    const auth = await requireActiveSession(request, env);
    if (auth.errorResponse) {
      return auth.errorResponse;
    }

    if (auth.profile.role !== "admin") {
      return jsonResponse({ error: "Solo administradores pueden eliminar usuarios" }, 403);
    }

    const serviceKey = (env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY || "").trim();
    if (!serviceKey) {
      return jsonResponse(
        { error: "Falta configurar SUPABASE_SERVICE_ROLE_KEY como Secret en Cloudflare Pages." },
        500
      );
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "JSON inválido" }, 400);
    }

    const userId = typeof body?.user_id === "string" ? body.user_id.trim() : "";
    if (!UUID_RE.test(userId)) {
      return jsonResponse({ error: "Identificador de usuario inválido" }, 400);
    }
    if (userId === auth.user.id) {
      return jsonResponse({ error: "No puedes eliminar tu propia cuenta." }, 400);
    }

    const adminHeaders = {
      "Content-Type": "application/json",
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
    };

    // 1. Perfil objetivo (para el mensaje y para proteger al último admin activo)
    const targetRes = await fetch(
      `${auth.baseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=id,username,role,active`,
      { headers: adminHeaders }
    );
    const targets = targetRes.ok ? await targetRes.json() : [];
    const target = Array.isArray(targets) ? targets[0] : null;
    if (!target) {
      return jsonResponse({ error: "El usuario no existe." }, 404);
    }

    if (target.role === "admin" && target.active === true) {
      const adminsRes = await fetch(
        `${auth.baseUrl}/rest/v1/profiles?role=eq.admin&active=eq.true&select=id`,
        { headers: adminHeaders }
      );
      const admins = adminsRes.ok ? await adminsRes.json() : [];
      if (!Array.isArray(admins) || admins.length <= 1) {
        return jsonResponse({ error: "No puedes eliminar al último administrador activo." }, 400);
      }
    }

    // 2. Eliminar de Supabase Auth. El perfil se borra en cascada y los tickets
    //    del usuario se conservan (user_id queda en NULL) para el historial.
    const delRes = await fetch(`${auth.baseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: "DELETE",
      headers: adminHeaders,
    });
    if (!delRes.ok) {
      const errData = await delRes.json().catch(() => ({}));
      return jsonResponse(
        { error: errData?.msg || errData?.message || "No se pudo eliminar el usuario en Supabase Auth" },
        502
      );
    }

    return jsonResponse({ ok: true, user_id: userId, username: target.username });
  } catch (err) {
    return jsonResponse({ error: err.message || "Error interno" }, 500);
  }
}
