// Configuración de Supabase (URL raíz del proyecto, sin /rest/v1 ni barra final)
const SUPABASE_URL = 'https://dszuvjxxostyvpsfgken.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_0RFW1eVMDejk838QDzj0GQ_iO7Q3AT_';
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
window.sb = supabaseClient;

const PRIVACY_POLICY_VERSION = 'v1.0';
const TICKET_RETENTION_DAYS = 180;

let conversationHistory = [];
let isRedirectingToLogin = false;

/* ================= HIGIENE / PRIVACIDAD ================= */
function redactSensitiveText(text) {
  if (!text) return '';
  return text
    .replace(/\b(clave|contrase[nñ]a|password|pass|pwd|token|api[_-]?key)\s*[:=]\s*\S+/gi, '$1: [REDACTADO]')
    .replace(/\b(sb_publishable_|eyJ)[A-Za-z0-9._-]{10,}\b/g, '[TOKEN_REDACTADO]');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ================= SESIÓN / NAVEGACIÓN ================= */
function setSessionCookie(active) {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  if (active) {
    document.cookie = `itcore_session=1; Path=/; Max-Age=604800; SameSite=Lax${secure}`;
  } else {
    document.cookie = `itcore_session=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  }
}

function revealProtectedPage() {
  document.documentElement.classList.remove('auth-pending');
}

function hasStoredSupabaseToken() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !/^sb-.*-auth-token$/.test(key)) continue;
      const raw = localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && parsed.access_token) return true;
    }
  } catch (_) {}
  return false;
}

async function handleLogout() {
  setSessionCookie(false);
  try {
    await supabaseClient.auth.signOut();
  } finally {
    window.location.replace('/login');
  }
}

function redirectToLogin(reason, details) {
  console.warn('[IT-Core Guard] Redirigiendo a /login:', reason, details || '');
  setSessionCookie(false);
  if (isRedirectingToLogin) return;
  isRedirectingToLogin = true;
  window.location.replace('/login');
}

async function getSessionWithAuthFallback(timeoutMs = 800) {
  const { data, error } = await supabaseClient.auth.getSession();
  if (error) return { session: null, error };
  if (data?.session) return { session: data.session, error: null };

  // Sin token guardado no esperamos al timeout para evitar destellos ni retrasos
  if (!hasStoredSupabaseToken()) {
    return { session: null, error: null };
  }

  const session = await new Promise((resolve) => {
    let settled = false;
    let subscription = null;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        subscription?.unsubscribe();
        resolve(null);
      }
    }, timeoutMs);

    const authListener = supabaseClient.auth.onAuthStateChange((_event, nextSession) => {
      if (nextSession && !settled) {
        settled = true;
        clearTimeout(timer);
        subscription?.unsubscribe();
        resolve(nextSession);
      }
    });

    subscription = authListener?.data?.subscription || null;
  });

  return { session, error: null };
}

async function fetchActiveProfile(userId) {
  const { data: profile, error } = await supabaseClient
    .from('profiles')
    .select('role, active, full_name, username')
    .eq('id', userId)
    .maybeSingle();

  if (error) return { profile: null, error, reason: 'error consultando profiles (revisar RLS)' };
  if (!profile) return { profile: null, error: null, reason: 'no existe fila en profiles para este UID' };
  if (profile.active !== true) return { profile: null, error: null, reason: 'perfil con active != true' };
  return { profile, error: null, reason: null };
}

async function guardIndexSession() {
  const { session, error: sessionError } = await getSessionWithAuthFallback();

  if (sessionError || !session?.user) {
    redirectToLogin('sin sesión activa', sessionError);
    return;
  }

  const { profile, error, reason } = await fetchActiveProfile(session.user.id);
  if (!profile) {
    redirectToLogin(reason, error || { uid: session.user.id });
    return;
  }

  setSessionCookie(true);
  revealProtectedPage();

  // Mostrar "Salir" y controlar "Acceso Sistemas" según el rol
  const logoutBtn = document.getElementById('logoutBtn');
  if (logoutBtn) logoutBtn.style.display = 'inline-block';

  const adminLink = document.querySelector('.btn-admin-link');
  if (adminLink) {
    adminLink.style.display = profile.role === 'admin' ? 'inline-block' : 'none';
  }
}

let currentAdminUserId = null;

async function guardAdminSession() {
  const { session, error: sessionError } = await getSessionWithAuthFallback();

  if (sessionError || !session?.user) {
    redirectToLogin('admin sin sesión activa', sessionError);
    return false;
  }

  const { profile, error, reason } = await fetchActiveProfile(session.user.id);
  if (!profile) {
    redirectToLogin(`admin ${reason}`, error || { uid: session.user.id });
    return false;
  }

  if (profile.role !== 'admin') {
    console.warn('[IT-Core Guard] Usuario sin rol admin intentando entrar a /admin');
    setSessionCookie(true);
    window.location.replace('/');
    return false;
  }

  currentAdminUserId = session.user.id;
  setSessionCookie(true);
  revealProtectedPage();
  return true;
}

/* ================= CHAT DE EMPLEADOS ================= */
async function handleSendMessage(e) {
  if (e) e.preventDefault();
  const input = document.getElementById('userInput');
  const text = input.value.trim();
  if (!text) return;

  appendMessage(text, 'user');
  input.value = '';
  conversationHistory.push({ role: 'user', content: text });

  const typingId = appendMessage('Analizando diagnóstico...', 'bot');

  try {
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const accessToken = sessionData?.session?.access_token;
    if (!accessToken) {
      redirectToLogin('sin token para /api/chat');
      return;
    }

    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`
      },
      body: JSON.stringify({ messages: conversationHistory })
    });

    const data = await response.json().catch(() => ({}));
    if (response.status === 401 || response.status === 403) {
      redirectToLogin('sesión rechazada en /api/chat', data);
      return;
    }
    if (!response.ok) throw new Error(data.error || 'Error de servidor');

    updateMessage(typingId, data.reply);
    conversationHistory.push({ role: 'assistant', content: data.reply });
  } catch (err) {
    updateMessage(
      typingId,
      '⚠️ No pude conectarme con el asistente en este momento. Intenta de nuevo o escala tu ticket abajo.'
    );
  }

  document.getElementById('escalationBar').style.display = 'flex';
}

function quickPrompt(text) {
  const input = document.getElementById('userInput');
  input.value = text;
  document.getElementById('sendBtn').click();
}

function appendMessage(text, sender) {
  const container = document.getElementById('chatMessages');
  const div = document.createElement('div');
  const id = 'msg-' + Date.now() + Math.random();
  div.id = id;
  div.className = `msg ${sender}`;
  div.innerText = text;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
  return id;
}

function updateMessage(id, newText) {
  const el = document.getElementById(id);
  if (el) el.innerText = newText;
}

function resetChat() {
  conversationHistory = [];
  document.getElementById('chatMessages').innerHTML = `
    <div class="msg bot">
      ¡Hola! Soy el asistente de Soporte Técnico. Cuéntame qué sucede con tu computador, correo o impresora, o elige una opción rápida abajo.
    </div>
  `;
  document.getElementById('escalationBar').style.display = 'none';
}

/* ================= CREACIÓN DE TICKETS (SUPABASE + CORREO) ================= */
function openTicketModal() {
  document.getElementById('ticketModal').classList.add('open');
}

function closeTicketModal() {
  document.getElementById('ticketModal').classList.remove('open');
}

async function submitTicket(e) {
  if (e) e.preventDefault();
  const name = document.getElementById('empName').value.trim();
  const area = document.getElementById('empArea').value;
  const email = document.getElementById('empEmail').value.trim();
  const shortIssue = redactSensitiveText(document.getElementById('empIssue').value.trim());
  const privacyAccepted = Boolean(document.getElementById('ticketPrivacy')?.checked);

  if (!privacyAccepted) {
    alert('Debes aceptar la Política de Privacidad para enviar el ticket.');
    return;
  }

  const chatLog = conversationHistory
    .map((m) => `${m.role === 'user' ? 'Usuario' : 'IA'}: ${redactSensitiveText(m.content)}`)
    .join('\n');

  const summary = `Resumen: ${shortIssue}${chatLog ? `\n\n${chatLog}` : ''}`;

  const isUrgent =
    summary.toLowerCase().includes('red') ||
    summary.toLowerCase().includes('internet') ||
    summary.toLowerCase().includes('outlook') ||
    summary.toLowerCase().includes('servidor') ||
    summary.toLowerCase().includes('stawikon');

  const payload = {
    employee_name: name,
    area: area,
    extension: email, // Se guarda el correo en la columna existente
    diagnosis: summary,
    priority: isUrgent ? 'Alta' : 'Media',
    status: 'Pendiente',
    privacy_accepted_at: new Date().toISOString(),
    privacy_policy_version: PRIVACY_POLICY_VERSION
  };

  const { error } = await supabaseClient.from('tickets').insert([payload]);

  if (error) {
    alert('Error al guardar el ticket: ' + error.message);
    return;
  }

  // Enviar notificación por correo a Sistemas vía Cloudflare Function -> n8n
  let mailSent = false;
  try {
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const accessToken = sessionData?.session?.access_token;
    const headers = { 'Content-Type': 'application/json' };
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }

    const notifyRes = await fetch('/api/notify-ticket', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload)
    });
    mailSent = notifyRes.ok;
    if (!notifyRes.ok) {
      const errData = await notifyRes.json().catch(() => ({}));
      console.warn('Falló /api/notify-ticket:', errData);
    }
  } catch (mailErr) {
    console.warn('Ticket guardado en Supabase, pero falló el envío de correo:', mailErr);
  }

  closeTicketModal();
  document.getElementById('empName').value = '';
  document.getElementById('empArea').value = '';
  document.getElementById('empEmail').value = '';
  document.getElementById('empIssue').value = '';
  const ticketPrivacy = document.getElementById('ticketPrivacy');
  if (ticketPrivacy) ticketPrivacy.checked = false;

  appendMessage(
    mailSent
      ? `✅ Ticket registrado en la base de datos de Sistemas para ${name} y notificación enviada.`
      : `✅ Ticket registrado en la base de datos de Sistemas para ${name}, pero la notificación por correo quedó pendiente.`,
    'bot'
  );
  document.getElementById('escalationBar').style.display = 'none';
}

/* ================= PANEL ADMIN (SUPABASE AUTH + RLS) ================= */
const ACCESS_REQUEST_RETENTION_DAYS = 90;
let adminTabsBound = false;

function switchAdminTab(tabName) {
  const panels = {
    tickets: document.getElementById('tabTickets'),
    requests: document.getElementById('tabRequests'),
    users: document.getElementById('tabUsers')
  };

  Object.entries(panels).forEach(([key, el]) => {
    if (el) el.style.display = key === tabName ? 'block' : 'none';
  });

  document.querySelectorAll('.admin-tab[data-admin-tab]').forEach((btn) => {
    const active = btn.dataset.adminTab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
}

function bindAdminTabs() {
  if (adminTabsBound) return;
  document.querySelectorAll('.admin-tab[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchAdminTab(btn.dataset.adminTab);
    });
  });
  adminTabsBound = true;
}

async function showAdminDashboard() {
  const dashboard = document.getElementById('dashboardSection');
  const logoutBtn = document.getElementById('logoutBtn');
  if (dashboard) dashboard.style.display = 'block';
  if (logoutBtn) logoutBtn.style.display = 'inline-block';
  bindAdminTabs();
  await Promise.all([
    loadAiRules(),
    loadAdminTickets(),
    loadAdminAccessRequests(),
    loadAdminUsers()
  ]);
}

async function adminLogout() {
  await handleLogout();
}

function toggleRulesPanel() {
  const panel = document.getElementById('rulesPanel');
  panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
}

async function loadAiRules() {
  const { data } = await supabaseClient
    .from('ai_config')
    .select('system_rules')
    .eq('id', 1)
    .maybeSingle();
  if (data) {
    document.getElementById('aiRulesText').value = data.system_rules;
  }
}

async function saveAiRules() {
  const rules = document.getElementById('aiRulesText').value.trim();
  const { error } = await supabaseClient
    .from('ai_config')
    .update({ system_rules: rules, updated_at: new Date().toISOString() })
    .eq('id', 1);

  if (error) {
    alert('Error guardando reglas: ' + error.message);
  } else {
    alert('✅ Reglas de la IA actualizadas en la nube.');
  }
}

let ticketsClickBound = false;

async function loadAdminTickets() {
  const tbody = document.getElementById('ticketsTableBody');
  if (!tbody) return;

  if (!ticketsClickBound) {
    tbody.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-ticket-id]');
      if (!btn) return;
      const ticketId = Number(btn.dataset.ticketId);
      if (Number.isInteger(ticketId) && ticketId > 0) {
        markResolved(ticketId);
      }
    });
    ticketsClickBound = true;
  }

  const { data: tickets, error } = await supabaseClient
    .from('tickets')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    tbody.innerHTML = `<tr><td colspan="6">Error cargando tickets: ${escapeHtml(error.message)}</td></tr>`;
    return;
  }

  if (!tickets || tickets.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="6" style="text-align:center; color: var(--text-muted);">No hay tickets escalados todavía.</td></tr>';
    return;
  }

  tbody.innerHTML = tickets
    .map((t) => {
      const created = t.created_at ? escapeHtml(new Date(t.created_at).toLocaleString()) : '';
      const name = escapeHtml(t.employee_name);
      const area = escapeHtml(t.area);
      const extension = escapeHtml(t.extension);
      const diagnosis = escapeHtml(t.diagnosis);
      const priority = escapeHtml(t.priority);
      const priorityClass = t.priority === 'Alta' ? 'prio-alta' : 'prio-media';
      const status = escapeHtml(t.status);
      const numericId = Number(t.id);
      const actionHtml =
        t.status !== 'Resuelto' && Number.isInteger(numericId) && numericId > 0
          ? `<button type="button" class="btn-outline" data-ticket-id="${numericId}">Marcar Resuelto</button>`
          : '✅ Cerrado';

      return `
    <tr>
      <td>${created}</td>
      <td><strong>${name}</strong><br><small style="color:var(--text-muted)">${area} • ${extension}</small></td>
      <td style="max-width:340px; white-space:pre-line; font-size:0.84rem;">${diagnosis}</td>
      <td><span class="badge-priority ${priorityClass}">${priority}</span></td>
      <td>${status}</td>
      <td>${actionHtml}</td>
    </tr>
  `;
    })
    .join('');
}

async function markResolved(id) {
  const now = new Date();
  const retentionUntil = new Date(now.getTime() + TICKET_RETENTION_DAYS * 24 * 60 * 60 * 1000);

  const { error } = await supabaseClient
    .from('tickets')
    .update({
      status: 'Resuelto',
      resolved_at: now.toISOString(),
      retention_until: retentionUntil.toISOString()
    })
    .eq('id', id);

  if (!error) loadAdminTickets();
}

let requestsClickBound = false;

async function loadAdminAccessRequests() {
  const tbody = document.getElementById('accessRequestsTableBody');
  if (!tbody) return;

  if (!requestsClickBound) {
    tbody.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-request-id][data-request-action]');
      if (!btn) return;
      const requestId = btn.dataset.requestId;
      const nextStatus = btn.dataset.requestAction;
      if (requestId && (nextStatus === 'approved' || nextStatus === 'rejected')) {
        updateAccessRequestStatus(requestId, nextStatus);
      }
    });
    requestsClickBound = true;
  }

  const { data: requests, error } = await supabaseClient
    .from('access_requests')
    .select('id, created_at, full_name, requested_username, area, status, privacy_accepted_at, privacy_policy_version')
    .order('created_at', { ascending: false });

  if (error) {
    tbody.innerHTML = `<tr><td colspan="6">Error cargando solicitudes: ${escapeHtml(error.message)}</td></tr>`;
    return;
  }

  if (!requests || requests.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="6" style="text-align:center; color: var(--text-muted);">No hay solicitudes registradas todavía.</td></tr>';
    return;
  }

  tbody.innerHTML = requests
    .map((r) => {
      const created = r.created_at ? escapeHtml(new Date(r.created_at).toLocaleString()) : '';
      const fullName = escapeHtml(r.full_name);
      const reqUser = escapeHtml(r.requested_username);
      const area = escapeHtml(r.area);
      const statusMap = {
        pending: { label: 'Pendiente', cls: 'badge-warn' },
        approved: { label: 'Aprobada', cls: 'badge-ok' },
        rejected: { label: 'Rechazada', cls: 'badge-danger' }
      };
      const st = statusMap[r.status] || { label: escapeHtml(r.status), cls: 'badge-warn' };
      const privacy = r.privacy_accepted_at
        ? `Aceptada (${escapeHtml(r.privacy_policy_version || 'v1.0')})`
        : 'Sin registro';
      const safeId = escapeHtml(r.id);
      const actions =
        r.status === 'pending'
          ? `<div class="admin-actions-row">
               <button type="button" class="btn-outline" data-request-id="${safeId}" data-request-action="approved">Aprobar</button>
               <button type="button" class="btn-outline" data-request-id="${safeId}" data-request-action="rejected">Rechazar</button>
             </div>`
          : 'Procesada';

      return `
    <tr>
      <td>${created}</td>
      <td><strong>${fullName}</strong><br><small style="color:var(--text-muted)">@${reqUser}</small></td>
      <td>${area}</td>
      <td><span class="badge-status ${st.cls}">${st.label}</span></td>
      <td>${privacy}</td>
      <td>${actions}</td>
    </tr>
  `;
    })
    .join('');
}

async function updateAccessRequestStatus(id, status) {
  const now = new Date();
  const retentionUntil = new Date(now.getTime() + ACCESS_REQUEST_RETENTION_DAYS * 24 * 60 * 60 * 1000);

  const { error } = await supabaseClient
    .from('access_requests')
    .update({
      status,
      processed_at: now.toISOString(),
      retention_until: retentionUntil.toISOString()
    })
    .eq('id', id);

  if (error) {
    alert('Error actualizando solicitud: ' + error.message);
    return;
  }

  await loadAdminAccessRequests();
}

let usersClickBound = false;

async function loadAdminUsers() {
  const tbody = document.getElementById('usersTableBody');
  if (!tbody) return;

  if (!usersClickBound) {
    tbody.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-user-id][data-next-active]');
      if (!btn) return;
      const userId = btn.dataset.userId;
      const nextActive = btn.dataset.nextActive === 'true';
      if (userId) {
        toggleUserActive(userId, nextActive);
      }
    });
    usersClickBound = true;
  }

  const { data: users, error } = await supabaseClient
    .from('profiles')
    .select('id, username, full_name, area, role, active, created_at')
    .order('created_at', { ascending: false });

  if (error) {
    tbody.innerHTML = `<tr><td colspan="6">Error cargando usuarios: ${escapeHtml(error.message)}</td></tr>`;
    return;
  }

  if (!users || users.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="6" style="text-align:center; color: var(--text-muted);">No hay usuarios registrados.</td></tr>';
    return;
  }

  tbody.innerHTML = users
    .map((u) => {
      const username = escapeHtml(u.username);
      const fullName = escapeHtml(u.full_name);
      const area = escapeHtml(u.area);
      const roleLabel = u.role === 'admin' ? 'Admin' : 'Empleado';
      const activeBadge = u.active
        ? '<span class="badge-status badge-ok">Activo</span>'
        : '<span class="badge-status badge-danger">Inactivo</span>';
      const isSelf = currentAdminUserId && u.id === currentAdminUserId;
      const safeId = escapeHtml(u.id);
      const actionHtml = isSelf
        ? '<small style="color:var(--text-muted)">Tu cuenta</small>'
        : `<button type="button" class="btn-outline" data-user-id="${safeId}" data-next-active="${u.active ? 'false' : 'true'}">${
            u.active ? 'Desactivar' : 'Activar'
          }</button>`;

      return `
    <tr>
      <td><strong>${username}</strong></td>
      <td>${fullName}</td>
      <td>${area}</td>
      <td>${roleLabel}</td>
      <td>${activeBadge}</td>
      <td>${actionHtml}</td>
    </tr>
  `;
    })
    .join('');
}

async function toggleUserActive(userId, active) {
  const { error } = await supabaseClient
    .from('profiles')
    .update({ active })
    .eq('id', userId);

  if (error) {
    alert('Error actualizando estado del usuario: ' + error.message);
    return;
  }

  await loadAdminUsers();
}

// Mantener sesión activa según la vista
window.addEventListener('DOMContentLoaded', async () => {
  if (document.getElementById('dashboardSection')) {
    const ok = await guardAdminSession();
    if (ok) await showAdminDashboard();
    return;
  }

  if (document.getElementById('chatMessages')) {
    await guardIndexSession();
  }
});
