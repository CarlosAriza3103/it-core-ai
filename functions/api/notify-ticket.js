import { requireActiveSession } from "./_auth.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanString(value, fallback, maxLen) {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : fallback;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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

    if (!env.RESEND_API_KEY) {
      return new Response(
        JSON.stringify({
          error: "Falta configurar RESEND_API_KEY en Cloudflare",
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

    const fromAddress = cleanString(
      env.RESEND_FROM_EMAIL,
      "IT-Core AI <onboarding@resend.dev>",
      200
    );

    const employeeName = cleanString(ticket?.employee_name, "Empleado", 150);
    const area = cleanString(ticket?.area, "Sin área", 120);
    const extension = cleanString(ticket?.extension, "N/A", 160);
    const priority = ticket?.priority === "Alta" ? "Alta" : "Media";
    const diagnosis = cleanString(ticket?.diagnosis, "Sin detalle", 4000);
    const replyTo = EMAIL_RE.test(extension) ? extension : undefined;

    const subject = `[IT-Core AI · ${priority}] Nuevo ticket de ${employeeName} (${area})`;
    const textBody = [
      "Nuevo ticket escalado a Sistemas desde IT-Core AI",
      "",
      `Empleado: ${employeeName}`,
      `Área: ${area}`,
      `Contacto: ${extension}`,
      `Prioridad: ${priority}`,
      `Estado: Pendiente`,
      "",
      "Diagnóstico:",
      diagnosis,
    ].join("\n");

    const htmlBody = `
      <div style="font-family: Inter, Arial, sans-serif; color: #0f172a; line-height: 1.5; max-width: 640px;">
        <h2 style="color: #0047cc; margin-bottom: 12px;">Nuevo ticket escalado a Sistemas</h2>
        <table style="width: 100%; border-collapse: collapse; margin-bottom: 16px;">
          <tr><td style="padding: 6px 0; font-weight: 600; width: 120px;">Empleado:</td><td>${escapeHtml(employeeName)}</td></tr>
          <tr><td style="padding: 6px 0; font-weight: 600;">Área:</td><td>${escapeHtml(area)}</td></tr>
          <tr><td style="padding: 6px 0; font-weight: 600;">Contacto:</td><td>${escapeHtml(extension)}</td></tr>
          <tr><td style="padding: 6px 0; font-weight: 600;">Prioridad:</td><td><strong>${escapeHtml(priority)}</strong></td></tr>
          <tr><td style="padding: 6px 0; font-weight: 600;">Estado:</td><td>Pendiente</td></tr>
        </table>
        <div style="background: #f8fafc; border: 1px solid #dbe3ef; border-radius: 10px; padding: 14px; white-space: pre-wrap; font-size: 14px;">${escapeHtml(diagnosis)}</div>
      </div>
    `;

    const resendPayload = {
      from: fromAddress,
      to: [notifyTo],
      subject,
      text: textBody,
      html: htmlBody,
    };
    if (replyTo) {
      resendPayload.reply_to = replyTo;
    }

    const resendRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(resendPayload),
    });

    const data = await resendRes.json().catch(() => ({}));
    if (!resendRes.ok) {
      return new Response(
        JSON.stringify({
          error: data?.message || data?.error || "Error enviando correo con Resend",
        }),
        { status: 502, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({
        ok: true,
        id: data?.id || null,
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
