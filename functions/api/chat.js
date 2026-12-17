export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const { messages } = await request.json();

    if (!env.GEMINI_API_KEY) {
      return new Response(
        JSON.stringify({ error: "Falta configurar GEMINI_API_KEY en Cloudflare" }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    const safeMessages = Array.isArray(messages) ? messages : [];
    const lastUserMessage =
      [...safeMessages]
        .reverse()
        .find((m) => m.role === "user")?.content?.trim() || "";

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

    if (env.SUPABASE_URL && env.SUPABASE_ANON_KEY) {
      try {
        const cfgRes = await fetch(
          `${env.SUPABASE_URL}/rest/v1/ai_config?id=eq.1&select=system_rules`,
          {
            headers: {
              apikey: env.SUPABASE_ANON_KEY,
              Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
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
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}
