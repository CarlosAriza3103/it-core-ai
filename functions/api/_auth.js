function jsonError(message, status) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export async function requireActiveSession(request, env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
    return {
      errorResponse: jsonError("Falta configurar Supabase en Cloudflare", 500),
    };
  }

  const authHeader = request.headers.get("Authorization") || "";
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  if (!match) {
    return { errorResponse: jsonError("Sesión requerida", 401) };
  }

  const token = match[1];
  const baseUrl = env.SUPABASE_URL.replace(/\/+$/, "");

  const userRes = await fetch(`${baseUrl}/auth/v1/user`, {
    method: "GET",
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
    },
  });

  if (!userRes.ok) {
    return { errorResponse: jsonError("Sesión inválida o expirada", 401) };
  }

  const user = await userRes.json();
  if (!user?.id) {
    return { errorResponse: jsonError("Sesión inválida", 401) };
  }

  const profileRes = await fetch(
    `${baseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=id,role,active`,
    {
      method: "GET",
      headers: {
        apikey: env.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
    }
  );

  if (!profileRes.ok) {
    return { errorResponse: jsonError("Error verificando perfil", 500) };
  }

  const profiles = await profileRes.json();
  const profile = Array.isArray(profiles) ? profiles[0] : null;
  if (!profile || profile.active !== true) {
    return { errorResponse: jsonError("Usuario no habilitado", 403) };
  }

  return { token, user, profile, baseUrl };
}
