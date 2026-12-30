# IT-Core AI

Mesa de ayuda corporativa de **soporte técnico nivel 1** con asistente de IA. Los empleados describen su problema, la IA los guía paso a paso y, si no se resuelve, escalan un ticket al Departamento de Sistemas, que lo gestiona desde un panel de administración.

- **Producción:** https://it-core-ai.pages.dev
- **Stack:** HTML/CSS/JS estático (sin build) en **Cloudflare Pages** + **Pages Functions** + **Supabase** (Auth + Postgres con RLS) + **Gemini** (IA) + **Resend** (correo) + **Cloudflare Turnstile** (antispam).

## Funcionalidades

| Rol | Qué puede hacer |
| --- | --- |
| Visitante | Iniciar sesión; pedir una cuenta desde `/login` (formulario protegido con Turnstile). |
| Empleado | Chatear con la IA, escalar un ticket a Sistemas y ver el estado de sus casos en **Mis tickets**. |
| Administrador (Sistemas) | Panel `/admin`: tickets (KPIs, filtros, estados *Pendiente → En proceso → Resuelto*, exportar CSV), solicitudes de acceso (aprobar y crear / rechazar), usuarios (crear, cambiar clave, activar/desactivar, eliminar) y reglas de la IA. |

Cumple con la Ley 1581 de 2012 (Habeas Data): consentimiento registrado en cada ticket/solicitud, política en `/privacidad` y retención automática de fechas (`retention_until`).

## Estructura

```
├── index.html / app.js        Mesa de ayuda del empleado (chat, ticket, Mis tickets) y lógica del panel admin
├── admin.html                 Panel de Sistemas
├── login.html / login.js      Inicio de sesión + solicitud de acceso (Turnstile)
├── privacidad.html            Política de tratamiento de datos
├── styles.css, login.css …    Estilos
├── _headers                   Cabeceras de seguridad (CSP estricta, HSTS, etc.)
├── functions/
│   ├── _middleware.js         Redirige a /login sin sesión y oculta archivos internos
│   ├── config.js.js           Sirve /config.js con la configuración pública por entorno
│   └── api/
│       ├── chat.js            Proxy a Gemini (exige sesión activa)
│       ├── notify-ticket.js   Correo de aviso de ticket nuevo (Resend)
│       ├── request-access.js  Solicitud pública de acceso (valida Turnstile)
│       └── admin/             create-user, reset-password, delete-user (solo admin)
└── supabase/schema.sql        Esquema completo de la base de datos (tablas, RLS, funciones)
```

> La CSP **no permite scripts, estilos ni manejadores inline**. Todo el JS/CSS va en archivos externos y los eventos se enlazan con `addEventListener`.

## Entornos (producción vs. preview)

El frontend no lleva las claves incrustadas: lee `/config.js`, generado por `functions/config.js.js` a partir de las variables de Cloudflare Pages. Así, cada entorno usa **su propia base de datos**:

| Entorno | Rama | Supabase |
| --- | --- | --- |
| Producción | `main` | proyecto `dszuvjxxostyvpsfgken` |
| Preview | cualquier otra rama / PR | proyecto demo `pvpiruhwuimectrxtfgl` (mismo esquema, sin datos reales) |

Cada push a `main` se despliega solo a producción; el resto de ramas generan una URL de preview aislada.

### Variables de Cloudflare Pages

| Variable | Tipo | Uso |
| --- | --- | --- |
| `SUPABASE_URL` | texto | URL del proyecto Supabase del entorno |
| `SUPABASE_ANON_KEY` | texto | Clave publicable (pública por diseño; la protege RLS) |
| `SUPABASE_SERVICE_ROLE_KEY` | **secret** | Funciones admin y `request-access` (nunca llega al navegador) |
| `GEMINI_API_KEY` | **secret** | Chat con IA |
| `RESEND_API_KEY` | **secret** | Envío de correos |
| `IT_NOTIFY_EMAIL` | texto | Destinatario de los avisos de ticket nuevo |
| `TURNSTILE_SITE_KEY` | texto | Clave pública del widget antispam |
| `TURNSTILE_SECRET_KEY` | **secret** | Verificación del token en `/api/request-access` |

En Preview se usan las claves de prueba de Turnstile (siempre aprueban). Para probar en preview las funciones de administrador hace falta además `SUPABASE_SERVICE_ROLE_KEY` del proyecto demo.

## Base de datos

`supabase/schema.sql` crea todo: `profiles`, `tickets`, `access_requests`, `ai_config`, la función `private.is_admin()` y las políticas RLS.

- Los empleados solo **crean** tickets y **leen los suyos** (`tickets.user_id = auth.uid()`).
- Solo los administradores leen/editan todos los tickets, solicitudes y perfiles.
- La tabla `access_requests` **no admite INSERT desde el navegador**: las solicitudes entran por `/api/request-access` tras validar Turnstile.
- Los usuarios se identifican con un correo sintético `<usuario>@usuarios.itcore.internal`.

### Crear un proyecto nuevo (por ejemplo otro demo)

1. Ejecuta `supabase/schema.sql` en el SQL Editor.
2. Crea el primer administrador: en *Authentication → Users* añade `sistemas@usuarios.itcore.internal` con contraseña y, en SQL:
   ```sql
   insert into public.profiles (id, username, full_name, area, role)
   values ('<UUID-del-usuario>', 'sistemas', 'Administrador Sistemas', 'Sistemas/IT', 'admin');
   ```
3. Configura las variables de Cloudflare Pages del entorno correspondiente.

## Desarrollo local

No hay paso de build. Para probar con las funciones:

```bash
npx wrangler pages dev . \
  --binding SUPABASE_URL=https://<proyecto>.supabase.co \
  --binding SUPABASE_ANON_KEY=<publishable-key> \
  --binding SUPABASE_SERVICE_ROLE_KEY=<service-role> \
  --binding GEMINI_API_KEY=<gemini> \
  --binding TURNSTILE_SITE_KEY=1x00000000000000000000AA \
  --binding TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
```

(Las claves `1x…AA` son las de prueba oficiales de Turnstile.)

## Operación

- **Cambiar contraseñas:** siempre desde `/admin` → *Usuarios* → **Cambiar clave** (se guarda directo en Supabase Auth).
- **Estados de ticket:** `Pendiente` → `En proceso` → `Resuelto`. Al resolver se fijan `resolved_at` y `retention_until` (180 días).
- **Eliminar usuario:** borra su cuenta de acceso; sus tickets se conservan (`user_id` queda en `NULL`). No se puede eliminar la propia cuenta ni al último administrador activo.
- **Seguridad pendiente de activar a mano:** en Supabase → *Authentication → Password Security* habilitar la protección contra contraseñas filtradas.
