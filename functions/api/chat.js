export async function onRequestPost(context) {
  try {
    const { request, env } = context; //
    const { messages } = await request.json();

    if (!env.GEMINI_API_KEY) {
      return new Response(
        JSON.stringify({ error: "Falta configurar GEMINI_API_KEY en Cloudflare" }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    // 1. Leer las reglas de la empresa desde Supabase (si existen)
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

    // 2. Formatear historial para Google Gemini
    const contents = (messages || []).map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));

    // 3. Llamar a Google Gemini usando la API Key secreta de Cloudflare
    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent?key=${env.GEMINI_API_KEY}`;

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

    if (!geminiRes.ok) {
      return new Response(
        JSON.stringify({ error: data.error?.message || "Error consultando Gemini" }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    const reply =
      data.candidates?.[0]?.content?.parts?.[0]?.text ||
      "No pude generar una respuesta. Por favor envía un ticket a Sistemas.";

    return new Response(JSON.stringify({ reply }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}
