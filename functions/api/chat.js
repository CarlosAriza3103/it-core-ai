import { requireActiveSession } from "./_auth.js";

const MAX_MESSAGES = 20;
const MAX_MESSAGE_LENGTH = 2000;

export async function onRequestPost(context) {
  try {
    const { request, env } = context;

    const auth = await requireActiveSession(request, env);
    if (auth.errorResponse) {
      return auth.errorResponse;
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return new Response(JSON.stringify({ error: "JSON inválido" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const { messages } = body || {};

    if (!env.GEMINI_API_KEY) {
      return new Response(
        JSON.stringify({ error: "Falta configurar GEMINI_API_KEY en Cloudflare" }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    const rawMessages = Array.isArray(messages) ? messages : [];
    const safeMessages = rawMessages
      .slice(-MAX_MESSAGES)
      .filter(
        (m) =>
          m &&
          (m.role === "user" || m.role === "assistant") &&
          typeof m.content === "string" &&
          m.content.trim().length > 0
      )
      .map((m) => ({
        role: m.role,
        content: m.content.trim().slice(0, MAX_MESSAGE_LENGTH),
      }));

    if (safeMessages.length === 0) {
      return new Response(
        JSON.stringify({ error: "Se requiere al menos un mensaje válido" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    const lastUserMessage =
      [...safeMessages].reverse().find((m) => m.role === "user")?.content || "";

    const isAmbiguousShortInput =
      lastUserMessage.length <= 2 &&
      !/^(si|sí|no|ok)$/i.test(lastUserMessage);

    if (isAmbiguousShortInput && safeMessages.length <= 2) {
      return new Response(
        JSON.stringify({
          reply:
            "No entendí bien a qué te refieres con ese mensaje. ¿Qué inconveniente tienes hoy (computador, correo, red, impresora, escritorio remoto o alguna aplicación)?",
          model: "local-guard",
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }

    const fallbackRules =
      "Eres IT-Core AI, el asistente de soporte técnico nivel 1 de la empresa. " +
      "Responde siempre en español, de forma amable, conversacional, completa y sin usar asteriscos ** ni negritas. " +
      "Da máximo 3 pasos cortos y claros cuando haya una falla concreta, y al final pregunta si funcionó o si necesita escalar enviando un ticket a Sistemas.";

    let systemRules = fallbackRules;

    try {
      const cfgRes = await fetch(
        `${auth.baseUrl}/rest/v1/ai_config?id=eq.1&select=system_rules`,
        {
          headers: {
            apikey: env.SUPABASE_ANON_KEY,
            Authorization: `Bearer ${auth.token}`,
          },
        }
      );
      if (cfgRes.ok) {
        const cfgData = await cfgRes.json();
        const dbRules = cfgData?.[0]?.system_rules?.trim();
        if (dbRules) {
          systemRules = dbRules;
        }
      }
    } catch (dbErr) {
      console.warn("No se pudo leer ai_config, usando reglas de respaldo:", dbErr);
    }

    const contents = safeMessages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));

    const models = [
      "gemini-3.5-flash-lite",
      "gemini-2.0-flash",
      "gemini-flash-latest",
    ];

    let lastError = "Error consultando Gemini";
    let lastStatus = 500;

    for (const model of models) {
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`;

      const geminiRes = await fetch(geminiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemRules }] },
          contents,
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 1200,
          },
        }),
      });

      const data = await geminiRes.json();

      if (geminiRes.ok) {
        const parts = data.candidates?.[0]?.content?.parts || [];
        const replyText = parts
          .filter((p) => typeof p.text === "string" && !p.thought)
          .map((p) => p.text)
          .join("")
          .trim();

        const reply =
          replyText ||
          "No pude generar una respuesta completa. Por favor envía un ticket a Sistemas.";

        return new Response(JSON.stringify({ reply, model }), {
          headers: { "Content-Type": "application/json" },
        });
      }

      lastError = data.error?.message || "Error consultando Gemini";
      lastStatus = geminiRes.status;

      const shouldRetryOtherModel =
        geminiRes.status === 503 ||
        geminiRes.status === 429 ||
        geminiRes.status === 404 ||
        /high demand|overloaded|quota|resource_exhausted|not found|no longer available/i.test(
          lastError
        );

      if (!shouldRetryOtherModel) {
        break;
      }
    }

    return new Response(JSON.stringify({ error: lastError }), {
      status: lastStatus === 503 || lastStatus === 429 ? lastStatus : 500,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message || "Error interno" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}
