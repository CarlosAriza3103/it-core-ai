// Sirve /config.js con la configuración PÚBLICA del frontend (URL y anon key de Supabase,
// site key de Turnstile). Así cada entorno (producción / preview) apunta a su propia base
// de datos sin tocar el código: los valores salen de las variables de Cloudflare Pages.
const DEFAULTS = {
  supabaseUrl: 'https://dszuvjxxostyvpsfgken.supabase.co',
  supabaseAnonKey: 'sb_publishable_0RFW1eVMDejk838QDzj0GQ_iO7Q3AT_',
};

export async function onRequestGet({ env }) {
  const config = {
    supabaseUrl: (env.SUPABASE_URL || DEFAULTS.supabaseUrl).replace(/\/+$/, ''),
    supabaseAnonKey: env.SUPABASE_ANON_KEY || DEFAULTS.supabaseAnonKey,
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
  };

  return new Response(`window.ITCORE_CONFIG = ${JSON.stringify(config)};\n`, {
    headers: {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}
