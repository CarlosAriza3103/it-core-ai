import { requireActiveSession } from "../_auth.js";

const INTERNAL_DOMAIN = "usuarios.itcore.internal";
const USERNAME_RE = /^[a-z0-9._-]{3,40}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCESS_REQUEST_RETENTION_DAYS = 90;

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function normalizeUsername(value) {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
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
      return jsonResponse({ error: "Solo administradores pueden crear usuarios" }, 403);
    }

    const serviceKey = (env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY || "").trim();
    if (!serviceKey) {
      return jsonResponse(
        {
          error:
            "Falta configurar SUPABASE_SERVICE_ROLE_KEY como Secret en Cloudflare Pages para crear usuarios desde el panel.",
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

    const username = normalizeUsername(body?.username);
    const fullName = typeof body?.full_name === "string" ? body.full_name.trim().slice(0, 150) : "";
    const area = typeof body?.area === "string" ? body.area.trim().slice(0, 120) : "";
    const role = body?.role === "admin" ? "admin" : "employee";
    const requestId =
      typeof body?.request_id === "string" && UUID_RE.test(body.request_id.trim())
        ? body.request_id.trim()
        : null;

    let tempPassword = typeof body?.password === "string" ? body.password : "";
    if (!tempPassword) {
      tempPassword = generateTempPassword(14);
    } else if (tempPassword.length < 8) {
      return jsonResponse({ error: "La contraseña temporal debe tener al menos 8 caracteres" }, 400);
    } else if (tempPassword.length > 128) {
      return jsonResponse({ error: "La contraseña supera el límite permitido" }, 400);
    }

    if (!USERNAME_RE.test(username)) {
      return jsonResponse(
        { error: "El usuario debe tener entre 3 y 40 caracteres (letras, números, punto, guión o guión bajo)" },
        400
      );
    }
    if (!fullName) {
      return jsonResponse({ error: "El nombre completo es obligatorio" }, 400);
    }
    if (!area) {
      return jsonResponse({ error: "El área es obligatoria" }, 400);
    }

    const syntheticEmail = `${username}@${INTERNAL_DOMAIN}`;
    const adminHeaders = {
      "Content-Type": "application/json",
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
    };

    // 1. Verificar si ya existe un perfil con ese username
    const existingRes = await fetch(
      `${auth.baseUrl}/rest/v1/profiles?username=eq.${encodeURIComponent(username)}&select=id`,
      { method: "GET", headers: adminHeaders }
    );
    if (existingRes.ok) {
      const existing = await existingRes.json();
      if (Array.isArray(existing) && existing.length > 0) {
        return jsonResponse({ error: `El usuario "${username}" ya existe.` }, 409);
      }
    }

    // 2. Crear usuario en Supabase Auth (Admin API)
    const createAuthRes = await fetch(`${auth.baseUrl}/auth/v1/admin/users`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        email: syntheticEmail,
        password: tempPassword,
        email_confirm: true,
        user_metadata: { full_name: fullName },
      }),
    });

    const authData = await createAuthRes.json().catch(() => ({}));
    if (!createAuthRes.ok || !authData?.id) {
      const msg = authData?.msg || authData?.message || authData?.error_description || "No se pudo crear el usuario en Auth";
      const isConflict = createAuthRes.status === 422 || /already|exists|registered/i.test(msg);
      return jsonResponse({ error: isConflict ? `El usuario "${username}" ya está registrado en Auth.` : msg }, isConflict ? 409 : 502);
    }

    const userId = authData.id;

    // 3. Crear fila en public.profiles
    const profileRes = await fetch(`${auth.baseUrl}/rest/v1/profiles`, {
      method: "POST",
      headers: {
        ...adminHeaders,
        Prefer: "return=representation",
      },
      body: JSON.stringify({
        id: userId,
        username,
        full_name: fullName,
        area,
        role,
        active: true,
      }),
    });

    if (!profileRes.ok) {
      // Revertir usuario en Auth para no dejar cuentas huérfanas
      await fetch(`${auth.baseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: "DELETE",
        headers: adminHeaders,
      }).catch(() => {});

      const errData = await profileRes.json().catch(() => ({}));
      return jsonResponse(
        { error: errData?.message || "No se pudo crear el perfil en Supabase" },
        profileRes.status === 409 ? 409 : 502
      );
    }

    // 4. Si proviene de una solicitud de acceso, marcarla como aprobada
    let requestUpdated = false;
    if (requestId) {
      const now = new Date();
      const retentionUntil = new Date(
        now.getTime() + ACCESS_REQUEST_RETENTION_DAYS * 24 * 60 * 60 * 1000
      );
      const reqRes = await fetch(
        `${auth.baseUrl}/rest/v1/access_requests?id=eq.${encodeURIComponent(requestId)}`,
        {
          method: "PATCH",
          headers: adminHeaders,
          body: JSON.stringify({
            status: "approved",
            processed_at: now.toISOString(),
            retention_until: retentionUntil.toISOString(),
          }),
        }
      );
      requestUpdated = reqRes.ok;
    }

    return jsonResponse(
      {
        ok: true,
        user_id: userId,
        username,
        email: syntheticEmail,
        full_name: fullName,
        area,
        role,
        temp_password: tempPassword,
        request_updated: requestUpdated,
      },
      201
    );
  } catch (err) {
    return jsonResponse({ error: err.message || "Error interno" }, 500);
  }
}
