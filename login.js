(() => {
  // La configuración llega desde /config.js (variables de Cloudflare Pages por entorno).
  const CONFIG = window.ITCORE_CONFIG || {};
  const SUPABASE_URL = CONFIG.supabaseUrl || 'https://dszuvjxxostyvpsfgken.supabase.co';
  const SUPABASE_ANON_KEY = CONFIG.supabaseAnonKey || 'sb_publishable_0RFW1eVMDejk838QDzj0GQ_iO7Q3AT_';
  const TURNSTILE_SITE_KEY = CONFIG.turnstileSiteKey || '';
  const INTERNAL_DOMAIN = 'usuarios.itcore.internal';

  let sb = null;
  try {
    if (window.supabase && SUPABASE_URL.startsWith('http')) {
      sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    }
  } catch (err) {
    console.error('Supabase init error:', err);
  }

  const normalizeUser = (u) => u.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');

  function setSessionCookie(active) {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    if (active) {
      document.cookie = `itcore_session=1; Path=/; Max-Age=604800; SameSite=Lax${secure}`;
    } else {
      document.cookie = `itcore_session=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
    }
  }

  function hasSessionCookie() {
    return document.cookie
      .split(';')
      .some((part) => part.trim() === 'itcore_session=1');
  }

  // Si el usuario ya tenía una sesión válida en Supabase, reactivamos la cookie y entramos directo
  (async () => {
    if (!sb) return;
    try {
      const { data } = await sb.auth.getSession();
      const user = data?.session?.user;
      if (!user) {
        setSessionCookie(false);
        return;
      }
      const { data: profile, error: profileErr } = await sb
        .from('profiles')
        .select('role, active')
        .eq('id', user.id)
        .maybeSingle();

      if (profileErr || !profile || !profile.active) {
        setSessionCookie(false);
        return;
      }

      setSessionCookie(true);
      if (hasSessionCookie()) {
        window.location.replace(profile.role === 'admin' ? '/admin' : '/');
      }
    } catch (_) {}
  })();

  const modal = document.getElementById('requestModal');
  const openBtn = document.getElementById('openRequestBtn');
  const closeBtn = document.getElementById('closeRequestBtn');
  const closeXBtn = document.getElementById('closeRequestXBtn');
  const firstModalField = document.getElementById('reqName');

  function setMsg(el, text, type = 'info') {
    if (!el) return;
    el.textContent = text;
    el.classList.remove('msg-error', 'msg-success');
    if (type === 'error') el.classList.add('msg-error');
    if (type === 'success') el.classList.add('msg-success');
  }

  // ---- Turnstile (antispam del formulario de solicitud) ----
  let turnstileWidgetId = null;
  let turnstileToken = '';

  function renderTurnstile(retries = 20) {
    const box = document.getElementById('reqTurnstile');
    if (!box || turnstileWidgetId !== null || !TURNSTILE_SITE_KEY) return;
    if (!window.turnstile) {
      // El script de Cloudflare carga async: reintenta unos instantes
      if (retries > 0) setTimeout(() => renderTurnstile(retries - 1), 250);
      return;
    }
    turnstileWidgetId = window.turnstile.render(box, {
      sitekey: TURNSTILE_SITE_KEY,
      language: 'es',
      theme: 'light',
      callback: (token) => {
        turnstileToken = token;
      },
      'expired-callback': () => {
        turnstileToken = '';
      },
      'error-callback': () => {
        turnstileToken = '';
      }
    });
  }

  function resetTurnstile() {
    turnstileToken = '';
    if (turnstileWidgetId !== null && window.turnstile) window.turnstile.reset(turnstileWidgetId);
  }

  function openModal() {
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    renderTurnstile();
    setTimeout(() => firstModalField?.focus(), 0);
  }

  function closeModal() {
    if (!modal.classList.contains('open')) return;
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    openBtn?.focus();
  }

  openBtn.addEventListener('click', openModal);
  closeBtn.addEventListener('click', closeModal);
  closeXBtn?.addEventListener('click', closeModal);

  const passwordInput = document.getElementById('password');
  const togglePasswordBtn = document.getElementById('togglePasswordBtn');
  togglePasswordBtn?.addEventListener('click', () => {
    const showing = passwordInput.type === 'text';
    passwordInput.type = showing ? 'password' : 'text';
    togglePasswordBtn.textContent = showing ? 'Mostrar' : 'Ocultar';
    togglePasswordBtn.setAttribute('aria-label', showing ? 'Mostrar contraseña' : 'Ocultar contraseña');
    togglePasswordBtn.setAttribute('aria-pressed', showing ? 'false' : 'true');
    passwordInput.focus();
  });

  const forgotHelpBtn = document.getElementById('forgotHelpBtn');
  const forgotHelpBox = document.getElementById('forgotHelpBox');
  forgotHelpBtn?.addEventListener('click', () => {
    const isOpen = forgotHelpBox.classList.toggle('open');
    forgotHelpBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  });
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.classList.contains('open')) {
      closeModal();
    }
  });

  document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('loginMsg');
    const btn = document.getElementById('loginBtn');

    if (!sb) {
      setMsg(msg, 'Configura SUPABASE_URL y SUPABASE_ANON_KEY en login.html.', 'error');
      return;
    }

    btn.disabled = true;
    setMsg(msg, 'Validando credenciales...', 'info');

    try {
      const user = normalizeUser(document.getElementById('username').value);
      const password = document.getElementById('password').value;
      const syntheticEmail = `${user}@${INTERNAL_DOMAIN}`;

      const { data, error } = await sb.auth.signInWithPassword({ email: syntheticEmail, password });
      if (error || !data?.user) {
        setSessionCookie(false);
        setMsg(msg, 'Usuario o contraseña incorrectos.', 'error');
        return;
      }

      const { data: profile, error: profileErr } = await sb
        .from('profiles')
        .select('role, active')
        .eq('id', data.user.id)
        .maybeSingle();

      if (profileErr) {
        console.error('Profile query error:', profileErr);
        setSessionCookie(false);
        setMsg(msg, `Error consultando perfil (${profileErr.message}).`, 'error');
        return;
      }

      if (!profile || !profile.active) {
        setSessionCookie(false);
        await sb.auth.signOut();
        setMsg(msg, 'Tu usuario aún no está habilitado por Sistemas.', 'error');
        return;
      }

      setSessionCookie(true);
      if (!hasSessionCookie()) {
        setMsg(msg, 'Activa las cookies en tu navegador para poder iniciar sesión.', 'error');
        return;
      }

      window.location.replace(profile.role === 'admin' ? '/admin' : '/');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('requestForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const reqMsg = document.getElementById('reqMsg');
    const submitBtn = e.target.querySelector('button[type="submit"]');

    const privacyOk = document.getElementById('reqPrivacy')?.checked;
    if (!privacyOk) {
      setMsg(reqMsg, 'Debes aceptar la Política de Privacidad para enviar la solicitud.', 'error');
      return;
    }

    const payload = {
      full_name: document.getElementById('reqName').value.trim(),
      requested_username: normalizeUser(document.getElementById('reqUser').value),
      area: document.getElementById('reqArea').value,
      privacy_accepted: true
    };

    if (!payload.requested_username || payload.requested_username.length < 3) {
      setMsg(reqMsg, 'El usuario deseado debe tener al menos 3 caracteres válidos.', 'error');
      return;
    }

    if (!turnstileToken) {
      setMsg(reqMsg, 'Completa la verificación antispam antes de enviar.', 'error');
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    setMsg(reqMsg, 'Registrando solicitud...', 'info');

    try {
      const res = await fetch('/api/request-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, turnstile_token: turnstileToken })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg(reqMsg, data?.error || 'No se pudo registrar la solicitud. Verifica los datos e intenta de nuevo.', 'error');
        return;
      }

      setMsg(
        reqMsg,
        'Solicitud enviada correctamente. Sistemas la revisará en el panel y creará tu usuario con una contraseña temporal.',
        'success'
      );
      e.target.reset();
    } catch (err) {
      setMsg(reqMsg, 'No se pudo conectar con el servidor. Intenta más tarde.', 'error');
    } finally {
      resetTurnstile();
      if (submitBtn) submitBtn.disabled = false;
    }
  });
})();
