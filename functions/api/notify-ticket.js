export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const ticket = await request.json();

    if (!env.N8N_WEBHOOK_URL) {
      return new Response(
        JSON.stringify({
          error: "Falta configurar N8N_WEBHOOK_URL en Cloudflare",
        }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    const payload = {
      employee_name: ticket.employee_name || "Empleado",
      area: ticket.area || "Sin área",
      extension: ticket.extension || "N/A",
      priority: ticket.priority || "Media",
      status: ticket.status || "Pendiente",
      diagnosis: ticket.diagnosis || "Sin detalle",
      notify_to: "auxisistemas@steckerlaceros.com",
      reply_to:
        ticket.extension && ticket.extension.includes("@")
          ? ticket.extension
          : null,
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
          detail: data,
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
