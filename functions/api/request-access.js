// POST /api/request-access
// Recibe solicitudes públicas de acceso desde /login. Antes de guardar:
//   1) valida los campos,
//   2) verifica el token de Cloudflare Turnstile (antispam),
//   3) evita duplicados (usuario ya existente o solicitud pendiente),
// y la inserta con service_role (la tabla ya no acepta INSERT anónimo desde el navegador).
const USERNAME_RE = /^[a-z0-9._-]{3,40}$/;
const ALLOWED_AREAS = [
  'Administración / Contabilidad',
  'Logística y Almacén',
  'Ventas / Comercial',
  'Operaciones / Producción',
  'Otro',
];
const PRIVACY_POLICY_VERSION = 'v1.0';

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function verifyTurnstile(env, token, ip) {
  const secret = (env.TURNSTILE_SECRET_KEY || '').trim();
  if (!secret) return { ok: false, misconfigured: true };

  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  if (ip) form.append('remoteip', ip);

  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: data.success === true, codes: data['error-codes'] || [] };
}

export async function onRequestPost({ request, env }) {
  try {
    const baseUrl = (env.SUPABASE_URL || '').replace(/\/+$/, '');
    const serviceKey = (env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY || '').trim();
    if (!baseUrl || !serviceKey) {
      return jsonResponse({ error: 'El servicio de solicitudes no está configurado todavía.' }, 500);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: 'JSON inválido' }, 400);
    }

    const fullName = typeof body?.full_name === 'string' ? body.full_name.trim() : '';
    const username =
      typeof body?.requested_username === 'string'
        ? body.requested_username.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '')
        : '';
    const area = typeof body?.area === 'string' ? body.area.trim() : '';
    const token = typeof body?.turnstile_token === 'string' ? body.turnstile_token : '';

    if (fullName.length < 3 || fullName.length > 150) {
      return jsonResponse({ error: 'Escribe tu nombre completo (mínimo 3 caracteres).' }, 400);
    }
    if (!USERNAME_RE.test(username)) {
      return jsonResponse(
        { error: 'El usuario debe tener entre 3 y 40 caracteres: letras minúsculas, números, punto, guión o guión bajo.' },
        400
      );
    }
    if (!ALLOWED_AREAS.includes(area)) {
      return jsonResponse({ error: 'Selecciona un área válida.' }, 400);
    }
    if (body?.privacy_accepted !== true) {
      return jsonResponse({ error: 'Debes aceptar la Política de Privacidad para enviar la solicitud.' }, 400);
    }
    if (!token || token.length > 4096) {
      return jsonResponse({ error: 'Completa la verificación antispam e inténtalo de nuevo.' }, 400);
    }

    const captcha = await verifyTurnstile(env, token, request.headers.get('CF-Connecting-IP'));
    if (captcha.misconfigured) {
      return jsonResponse({ error: 'La verificación antispam no está configurada.' }, 500);
    }
    if (!captcha.ok) {
      return jsonResponse({ error: 'No pudimos validar la verificación antispam. Inténtalo de nuevo.' }, 403);
    }

    const headers = {
      'Content-Type': 'application/json',
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
    };

    // Duplicados: usuario ya existente o solicitud pendiente con el mismo usuario
    const [profileRes, pendingRes] = await Promise.all([
      fetch(`${baseUrl}/rest/v1/profiles?username=eq.${encodeURIComponent(username)}&select=id`, { headers }),
      fetch(
        `${baseUrl}/rest/v1/access_requests?requested_username=eq.${encodeURIComponent(username)}&status=eq.pending&select=id`,
        { headers }
      ),
    ]);
    const profiles = profileRes.ok ? await profileRes.json() : [];
    const pending = pendingRes.ok ? await pendingRes.json() : [];
    if (Array.isArray(profiles) && profiles.length > 0) {
      return jsonResponse({ error: 'Ese usuario ya está en uso. Elige otro nombre de usuario.' }, 409);
    }
    if (Array.isArray(pending) && pending.length > 0) {
      return jsonResponse({ error: 'Ya hay una solicitud pendiente con ese usuario. Sistemas la revisará pronto.' }, 409);
    }

    const insertRes = await fetch(`${baseUrl}/rest/v1/access_requests`, {
      method: 'POST',
      headers: { ...headers, Prefer: 'return=minimal' },
      body: JSON.stringify({
        full_name: fullName,
        requested_username: username,
        area,
        privacy_accepted_at: new Date().toISOString(),
        privacy_policy_version: PRIVACY_POLICY_VERSION,
      }),
    });
    if (!insertRes.ok) {
      return jsonResponse({ error: 'No se pudo registrar la solicitud. Inténtalo más tarde.' }, 502);
    }

    return jsonResponse({ ok: true }, 201);
  } catch (err) {
    return jsonResponse({ error: 'Error interno registrando la solicitud.' }, 500);
  }
}
