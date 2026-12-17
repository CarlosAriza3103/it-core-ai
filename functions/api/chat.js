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

    let systemRules =
      "Eres el asistente de soporte técnico nivel 1 de la empresa. Responde en español, de forma amable, clara y en máximo 3 pasos cortos. Nunca pidas al empleado ejecutar comandos de administrador ni instalar software por su cuenta. Si no se resuelve tras tus pasos, indícale que presione el botón Enviar ticket a Sistemas.";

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
          systemRules = cfgData[0].system_rules;
        }
      }
    }

    const contents = (messages || []).map((m) => ({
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
            temperature: 0.4,
            maxOutputTokens: 450,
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
