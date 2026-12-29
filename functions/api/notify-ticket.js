import { requireActiveSession } from "./_auth.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanString(value, fallback, maxLen) {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : fallback;
}

export async function onRequestPost(context) {
  try {
    const { request, env } = context;

    const auth = await requireActiveSession(request, env);
    if (auth.errorResponse) {
      return auth.errorResponse;
    }

    let ticket;
    try {
      ticket = await request.json();
    } catch {
      return new Response(JSON.stringify({ error: "JSON inválido" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (!env.N8N_WEBHOOK_URL) {
      return new Response(
        JSON.stringify({
          error: "Falta configurar N8N_WEBHOOK_URL en Cloudflare",
        }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    const notifyTo = cleanString(env.IT_NOTIFY_EMAIL, "", 200);
    if (!notifyTo) {
      return new Response(
        JSON.stringify({
          error: "Falta configurar IT_NOTIFY_EMAIL en Cloudflare",
        }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    const extension = cleanString(ticket?.extension, "N/A", 160);
    const priority = ticket?.priority === "Alta" ? "Alta" : "Media";

    const payload = {
      employee_name: cleanString(ticket?.employee_name, "Empleado", 150),
      area: cleanString(ticket?.area, "Sin área", 120),
      extension,
      priority,
      status: "Pendiente",
      diagnosis: cleanString(ticket?.diagnosis, "Sin detalle", 4000),
      notify_to: notifyTo,
      reply_to: EMAIL_RE.test(extension) ? extension : null,
      source: "it-core-ai",
    };

    const n8nRes = await fetch(env.N8N_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const rawText = await n8nRes.text();
    let data = {};
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch {
      data = { raw: rawText };
    }

    if (!n8nRes.ok) {
      return new Response(
        JSON.stringify({
          error: data.message || data.error || "Error enviando ticket a n8n",
        }),
        { status: 502, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({
        ok: true,
        id: data.executionId || data.id || null,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err.message || "Error interno" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}
