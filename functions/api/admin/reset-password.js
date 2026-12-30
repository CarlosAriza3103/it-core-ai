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

function generateTempPassword(length = 14) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%-_";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export async function onRequestPost(context) {
  try {
    const { request, env } = context;

    const auth = await requireActiveSession(request, env);
    if (auth.errorResponse) {
      return auth.errorResponse;
    }

    if (auth.profile.role !== "admin") {
      return jsonResponse({ error: "Solo administradores pueden cambiar contraseñas" }, 403);
    }

    const serviceKey = (env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY || "").trim();
    if (!serviceKey) {
      return jsonResponse(
        {
          error:
            "Falta configurar SUPABASE_SERVICE_ROLE_KEY como Secret en Cloudflare Pages para cambiar contraseñas desde el panel.",
        },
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

    let newPassword = typeof body?.password === "string" ? body.password : "";
    if (!newPassword) {
      newPassword = generateTempPassword(14);
    } else if (newPassword.length < 8) {
      return jsonResponse({ error: "La nueva contraseña debe tener al menos 8 caracteres" }, 400);
    } else if (newPassword.length > 128) {
      return jsonResponse({ error: "La contraseña supera el límite permitido (128 caracteres)" }, 400);
    }

    const adminHeaders = {
      "Content-Type": "application/json",
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
    };

    // Confirmar que el usuario existe en public.profiles
    const profRes = await fetch(
      `${auth.baseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=id,username`,
      { method: "GET", headers: adminHeaders }
    );
    if (!profRes.ok) {
      return jsonResponse({ error: "No se pudo verificar el usuario en Supabase" }, 502);
    }
    const profRows = await profRes.json().catch(() => []);
    const targetProfile = Array.isArray(profRows) ? profRows[0] : null;
    if (!targetProfile) {
      return jsonResponse({ error: "Usuario no encontrado" }, 404);
    }

    // Actualizar contraseña en Supabase Auth (Admin API)
    const updateRes = await fetch(
      `${auth.baseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
      {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({ password: newPassword }),
      }
    );

    const updateData = await updateRes.json().catch(() => ({}));
    if (!updateRes.ok) {
      const msg =
        updateData?.msg ||
        updateData?.message ||
        updateData?.error_description ||
        "No se pudo actualizar la contraseña en Supabase";
      return jsonResponse({ error: msg }, updateRes.status === 404 ? 404 : 502);
    }

    return jsonResponse(
      {
        ok: true,
        user_id: userId,
        username: targetProfile.username,
        new_password: newPassword,
      },
      200
    );
  } catch (err) {
    return jsonResponse({ error: err.message || "Error interno" }, 500);
  }
}
