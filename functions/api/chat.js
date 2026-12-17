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
            "No entendí bien a qué te refieres con ese mensaje. ¿Qué inconveniente tienes hoy (computador, correo, red, impresora o alguna aplicación)?",
          model: "local-guard",
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }

    let systemRules =
      "Eres el asistente de soporte técnico nivel 1 de la empresa. Responde siempre en español, de forma amable, clara y breve. " +
      "REGLA DE PERMISOS (MUY IMPORTANTE): Los usuarios NO pueden abrir ni modificar la Configuración (Settings) del equipo o del sistema; eso es exclusivo del área de Sistemas. NUNCA le pidas al usuario abrir Configuración, cambiar ajustes del sistema, ejecutar comandos ni instalar software por su cuenta. " +
      "REGLA DE AMBIGÜEDAD: Si el usuario envía una letra suelta, un saludo o un mensaje que no describe un problema concreto (por ejemplo 's', 'a' o 'hola'), NO des pasos de solución; solo pregúntale qué falla presenta y en qué equipo o programa ocurre. " +
      "REGLA DE PASOS: Solo cuando describa un problema concreto, da COMO MÁXIMO 3 pasos sencillos que el usuario sí pueda hacer sin permisos especiales. Si el problema requiere entrar a Configuración o no se resuelve con esos pasos, indícale que presione el botón Enviar ticket a Sistemas.";

    if (env.SUPABASE_URL && env.SUPABASE_ANON_KEY) {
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
        if (cfgData?.[0]?.system_rules) {
          systemRules = `${cfgData[0].system_rules} ${systemRules}`;
        }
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
            temperature: 0.1,
            maxOutputTokens: 350,
          },
        }),
      });

      const data = await geminiRes.json();

      if (geminiRes.ok) {
        const reply =
          data.candidates?.[0]?.content?.parts?.[0]?.text ||
          "No pude generar una respuesta. Por favor envía un ticket a Sistemas.";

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
