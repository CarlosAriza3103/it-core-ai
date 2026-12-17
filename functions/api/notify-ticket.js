export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const ticket = await request.json();

    if (!env.RESEND_API_KEY || !env.IT_NOTIFY_EMAIL) {
      return new Response(
        JSON.stringify({
          error: "Falta configurar RESEND_API_KEY o IT_NOTIFY_EMAIL en Cloudflare",
        }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    const subject = `[IT-Core AI] Ticket ${ticket.priority || "Media"} - ${ticket.employee_name || "Empleado"} (${ticket.area || "Sin área"})`;

    const textBody = [
      "Se ha registrado un nuevo ticket en IT-Core AI",
      "--------------------------------------------------",
      `Empleado: ${ticket.employee_name || "N/A"}`,
      `Área: ${ticket.area || "N/A"}`,
      `Correo del empleado: ${ticket.extension || "N/A"}`,
      `Prioridad: ${ticket.priority || "Media"}`,
      `Estado: ${ticket.status || "Pendiente"}`,
      "",
      "Resumen y Diagnóstico IA:",
      ticket.diagnosis || "Sin detalle",
      "--------------------------------------------------",
      "Revisa y gestiona este ticket en tu panel /admin.",
    ].join("\n");

    const resendRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
      },
      body: JSON.stringify({
        from: env.NOTIFY_FROM_EMAIL || "IT-Core AI <onboarding@resend.dev>",
        to: [env.IT_NOTIFY_EMAIL],
        reply_to: ticket.extension && ticket.extension.includes("@") ? ticket.extension : undefined,
        subject,
        text: textBody,
      }),
    });

    const data = await resendRes.json();

    if (!resendRes.ok) {
      return new Response(
        JSON.stringify({ error: data.message || "Error enviando correo con Resend" }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(JSON.stringify({ ok: true, id: data.id }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}
