// Configuración de Supabase (URL raíz del proyecto, sin /rest/v1 ni barra final)
// Los valores llegan desde /config.js (variables de Cloudflare Pages por entorno: producción vs preview).
// Si /config.js no cargara, se usan los de producción.
const APP_CONFIG = window.ITCORE_CONFIG || {};
const SUPABASE_URL = APP_CONFIG.supabaseUrl || 'https://dszuvjxxostyvpsfgken.supabase.co';
const SUPABASE_ANON_KEY = APP_CONFIG.supabaseAnonKey || 'sb_publishable_0RFW1eVMDejk838QDzj0GQ_iO7Q3AT_';
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
window.sb = supabaseClient;

const PRIVACY_POLICY_VERSION = 'v1.0';
const TICKET_RETENTION_DAYS = 180;

let conversationHistory = [];
let isRedirectingToLogin = false;
let currentUserId = null;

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
  if (logoutBtn) logoutBtn.classList.remove('is-hidden');

  currentUserId = session.user.id;
  document.getElementById('myTicketsBtn')?.classList.remove('is-hidden');

  const adminLink = document.querySelector('.btn-admin-link');
  if (adminLink) {
    adminLink.classList.toggle('is-hidden', profile.role !== 'admin');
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

  document.getElementById('escalationBar')?.classList.remove('is-hidden');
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
  document.getElementById('escalationBar')?.classList.add('is-hidden');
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

  // Enviar notificación por correo a Sistemas vía Cloudflare Function -> Resend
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
  document.getElementById('escalationBar')?.classList.add('is-hidden');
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
    if (el) el.classList.toggle('is-hidden', key !== tabName);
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
  if (dashboard) dashboard.classList.remove('is-hidden');
  if (logoutBtn) logoutBtn.classList.remove('is-hidden');
  bindAdminTabs();
  bindCreateUserModal();
  bindResetPasswordModal();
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
  panel.classList.toggle('is-hidden');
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
let adminTicketsCache = [];
let ticketFiltersBound = false;

const TICKET_STATUS_BADGE = {
  Pendiente: 'badge-warn',
  'En proceso': 'badge-info',
  Resuelto: 'badge-ok'
};

function getTicketFilters() {
  return {
    text: (document.getElementById('ticketSearch')?.value || '').trim().toLowerCase(),
    status: document.getElementById('ticketStatusFilter')?.value || '',
    priority: document.getElementById('ticketPriorityFilter')?.value || ''
  };
}

function getFilteredAdminTickets() {
  const { text, status, priority } = getTicketFilters();
  return adminTicketsCache.filter((t) => {
    if (status && t.status !== status) return false;
    if (priority && t.priority !== priority) return false;
    if (text) {
      const haystack = `${t.employee_name || ''} ${t.area || ''} ${t.extension || ''} ${t.diagnosis || ''}`.toLowerCase();
      if (!haystack.includes(text)) return false;
    }
    return true;
  });
}

function updateTicketKpis() {
  const all = adminTicketsCache;
  const open = all.filter((t) => t.status !== 'Resuelto');
  const set = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(value);
  };
  set('kpiTotal', all.length);
  set('kpiPending', all.filter((t) => t.status === 'Pendiente').length);
  set('kpiProgress', all.filter((t) => t.status === 'En proceso').length);
  set('kpiResolved', all.filter((t) => t.status === 'Resuelto').length);
  set('kpiHigh', open.filter((t) => t.priority === 'Alta').length);
}

function renderAdminTickets() {
  const tbody = document.getElementById('ticketsTableBody');
  if (!tbody) return;

  const filtered = getFilteredAdminTickets();
  const note = document.getElementById('ticketCountNote');
  if (note) note.textContent = `Mostrando ${filtered.length} de ${adminTicketsCache.length} tickets.`;

  if (adminTicketsCache.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="6" class="table-empty-cell">No hay tickets escalados todavía.</td></tr>';
    return;
  }

  if (filtered.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="6" class="table-empty-cell">Ningún ticket coincide con los filtros.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered
    .map((t) => {
      const created = t.created_at ? escapeHtml(new Date(t.created_at).toLocaleString()) : '';
      const name = escapeHtml(t.employee_name);
      const area = escapeHtml(t.area);
      const extension = escapeHtml(t.extension);
      const diagnosis = escapeHtml(t.diagnosis);
      const priority = escapeHtml(t.priority);
      const priorityClass = t.priority === 'Alta' ? 'prio-alta' : 'prio-media';
      const statusClass = TICKET_STATUS_BADGE[t.status] || 'badge-warn';
      const status = escapeHtml(t.status);
      const numericId = Number(t.id);
      const validId = Number.isInteger(numericId) && numericId > 0;

      let actionHtml = '✅ Cerrado';
      if (t.status !== 'Resuelto' && validId) {
        const progressBtn =
          t.status === 'Pendiente'
            ? `<button type="button" class="btn-outline btn-table-action" data-ticket-id="${numericId}" data-ticket-action="in-progress">En proceso</button>`
            : '';
        actionHtml = `<div class="admin-actions-row">${progressBtn}<button type="button" class="btn-outline btn-table-action" data-ticket-id="${numericId}" data-ticket-action="resolve">Marcar Resuelto</button></div>`;
      }

      return `
    <tr>
      <td>${created}</td>
      <td><strong>${name}</strong><br><small class="table-muted">${area} • ${extension}</small></td>
      <td class="table-diagnosis-cell">${diagnosis}</td>
      <td><span class="badge-priority ${priorityClass}">${priority}</span></td>
      <td><span class="badge-status ${statusClass}">${status}</span></td>
      <td>${actionHtml}</td>
    </tr>
  `;
    })
    .join('');
}

function bindTicketFilters() {
  if (ticketFiltersBound) return;
  ['ticketSearch', 'ticketStatusFilter', 'ticketPriorityFilter'].forEach((id) => {
    const el = document.getElementById(id);
    el?.addEventListener(id === 'ticketSearch' ? 'input' : 'change', renderAdminTickets);
  });
  document.getElementById('clearTicketFiltersBtn')?.addEventListener('click', () => {
    const search = document.getElementById('ticketSearch');
    const status = document.getElementById('ticketStatusFilter');
    const priority = document.getElementById('ticketPriorityFilter');
    if (search) search.value = '';
    if (status) status.value = '';
    if (priority) priority.value = '';
    renderAdminTickets();
  });
  document.getElementById('exportTicketsBtn')?.addEventListener('click', exportTicketsCsv);
  ticketFiltersBound = true;
}

async function loadAdminTickets() {
  const tbody = document.getElementById('ticketsTableBody');
  if (!tbody) return;

  if (!ticketsClickBound) {
    tbody.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-ticket-id]');
      if (!btn) return;
      const ticketId = Number(btn.dataset.ticketId);
      if (!Number.isInteger(ticketId) || ticketId <= 0) return;
      const action = btn.dataset.ticketAction;
      if (action === 'in-progress') {
        setTicketStatus(ticketId, 'En proceso');
      } else {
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

  adminTicketsCache = tickets || [];
  updateTicketKpis();
  renderAdminTickets();
}

async function setTicketStatus(id, status) {
  const update = { status };
  if (status === 'Resuelto') {
    const now = new Date();
    update.resolved_at = now.toISOString();
    update.retention_until = new Date(now.getTime() + TICKET_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  } else {
    update.resolved_at = null;
    update.retention_until = null;
  }

  const { error } = await supabaseClient.from('tickets').update(update).eq('id', id);
  if (error) {
    alert('Error actualizando el ticket: ' + error.message);
    return;
  }
  await loadAdminTickets();
}

async function markResolved(id) {
  await setTicketStatus(id, 'Resuelto');
}

function csvCell(value) {
  let s = String(value ?? '');
  // Evita inyección de fórmulas al abrir el CSV en Excel/Sheets
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

function exportTicketsCsv() {
  const rows = getFilteredAdminTickets();
  if (rows.length === 0) {
    alert('No hay tickets para exportar con los filtros actuales.');
    return;
  }

  const fmt = (d) => (d ? new Date(d).toLocaleString('es-CO') : '');
  const header = ['ID', 'Fecha', 'Empleado', 'Área', 'Correo', 'Prioridad', 'Estado', 'Resuelto el', 'Diagnóstico'];
  const lines = [header.map(csvCell).join(',')];
  rows.forEach((t) => {
    lines.push(
      [t.id, fmt(t.created_at), t.employee_name, t.area, t.extension, t.priority, t.status, fmt(t.resolved_at), t.diagnosis]
        .map(csvCell)
        .join(',')
    );
  });

  // BOM UTF-8 para que Excel respete tildes y eñes
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `tickets-itcore-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let requestsClickBound = false;
let accessRequestsCache = new Map();

function updateRequestsPendingBadge(requests) {
  const badge = document.getElementById('requestsPendingCount');
  if (!badge) return;
  const pending = requests.filter((r) => r.status === 'pending').length;
  badge.textContent = String(pending);
  badge.classList.toggle('is-hidden', pending === 0);
}

async function loadAdminAccessRequests() {
  const tbody = document.getElementById('accessRequestsTableBody');
  if (!tbody) return;

  if (!requestsClickBound) {
    tbody.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-request-id][data-request-action]');
      if (!btn) return;
      const requestId = btn.dataset.requestId;
      const action = btn.dataset.requestAction;
      if (!requestId) return;

      if (action === 'approve-create') {
        const reqData = accessRequestsCache.get(requestId);
        if (reqData) {
          openCreateUserModal({
            requestId: reqData.id,
            fullName: reqData.full_name,
            username: reqData.requested_username,
            area: reqData.area
          });
        }
      } else if (action === 'rejected') {
        updateAccessRequestStatus(requestId, 'rejected');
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

  accessRequestsCache = new Map();
  (requests || []).forEach((r) => accessRequestsCache.set(r.id, r));
  updateRequestsPendingBadge(requests || []);

  if (!requests || requests.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="6" class="table-empty-cell">No hay solicitudes registradas todavía.</td></tr>';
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
               <button type="button" class="btn-primary btn-table-action" data-request-id="${safeId}" data-request-action="approve-create">Aprobar y crear</button>
               <button type="button" class="btn-outline btn-table-action" data-request-id="${safeId}" data-request-action="rejected">Rechazar</button>
             </div>`
          : 'Procesada';

      return `
    <tr>
      <td>${created}</td>
      <td><strong>${fullName}</strong><br><small class="table-muted">@${reqUser}</small></td>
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
      const resetBtn = event.target.closest('button[data-reset-user-id]');
      if (resetBtn) {
        const userId = resetBtn.dataset.resetUserId;
        const username = resetBtn.dataset.resetUsername || '';
        if (userId) openResetPasswordModal({ userId, username });
        return;
      }

      const deleteBtn = event.target.closest('button[data-delete-user-id]');
      if (deleteBtn) {
        const userId = deleteBtn.dataset.deleteUserId;
        const username = deleteBtn.dataset.deleteUsername || '';
        if (userId) deleteUser(userId, username);
        return;
      }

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
      '<tr><td colspan="6" class="table-empty-cell">No hay usuarios registrados.</td></tr>';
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
      const resetBtnHtml = `<button type="button" class="btn-outline btn-table-action" data-reset-user-id="${safeId}" data-reset-username="${username}">Cambiar clave</button>`;
      const deleteBtnHtml = `<button type="button" class="btn-outline btn-table-action btn-danger-outline" data-delete-user-id="${safeId}" data-delete-username="${username}">Eliminar</button>`;
      const actionHtml = isSelf
        ? `<div class="admin-actions-row">${resetBtnHtml}<small class="table-muted">Tu cuenta</small></div>`
        : `<div class="admin-actions-row">${resetBtnHtml}<button type="button" class="btn-outline btn-table-action" data-user-id="${safeId}" data-next-active="${u.active ? 'false' : 'true'}">${
            u.active ? 'Desactivar' : 'Activar'
          }</button>${deleteBtnHtml}</div>`;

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

async function deleteUser(userId, username) {
  const label = username || 'este usuario';
  const ok = window.confirm(
    `¿Eliminar definitivamente a "${label}"?\n\nSe borrará su cuenta de acceso. Sus tickets anteriores se conservan en el historial. Esta acción no se puede deshacer.`
  );
  if (!ok) return;

  try {
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const accessToken = sessionData?.session?.access_token;
    if (!accessToken) {
      redirectToLogin('sin sesión al eliminar usuario');
      return;
    }

    const res = await fetch('/api/admin/delete-user', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`
      },
      body: JSON.stringify({ user_id: userId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data?.error || 'No se pudo eliminar el usuario.');
      return;
    }
    await loadAdminUsers();
  } catch (err) {
    alert('Error de red eliminando el usuario. Intenta de nuevo.');
  }
}

let createUserModalBound = false;
let lastCreatedCredentialsText = '';
let lastFocusedBeforeCreateModal = null;

function generateAdminTempPassword(length = 14) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%-_';
  const bytes = new Uint8Array(length);
  window.crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function setAdminMsg(el, text, type = 'info') {
  if (!el) return;
  el.textContent = text;
  el.classList.remove('msg-error', 'msg-success');
  if (type === 'error') el.classList.add('msg-error');
  if (type === 'success') el.classList.add('msg-success');
}

function ensureAreaOption(selectEl, areaValue) {
  if (!selectEl || !areaValue) return;
  const exists = Array.from(selectEl.options).some((opt) => opt.value === areaValue);
  if (!exists) {
    const opt = document.createElement('option');
    opt.value = areaValue;
    opt.textContent = areaValue;
    selectEl.appendChild(opt);
  }
  selectEl.value = areaValue;
}

function openCreateUserModal(prefill = {}) {
  const modal = document.getElementById('createUserModal');
  const form = document.getElementById('createUserForm');
  const result = document.getElementById('createUserResult');
  const title = document.getElementById('createUserModalTitle');
  const subtitle = document.getElementById('createUserSubtitle');
  if (!modal || !form || !result) return;

  lastFocusedBeforeCreateModal = document.activeElement;
  form.reset();
  form.classList.remove('is-hidden');
  result.classList.add('is-hidden');
  lastCreatedCredentialsText = '';

  document.getElementById('cuRequestId').value = prefill.requestId || '';
  document.getElementById('cuFullName').value = prefill.fullName || '';
  document.getElementById('cuUsername').value = prefill.username || '';
  ensureAreaOption(document.getElementById('cuArea'), prefill.area || '');
  document.getElementById('cuRole').value = 'employee';
  document.getElementById('cuPassword').value = generateAdminTempPassword(14);
  setAdminMsg(document.getElementById('cuMsg'), '', 'info');
  setAdminMsg(document.getElementById('resCopyMsg'), '', 'info');

  if (prefill.requestId) {
    if (title) title.textContent = 'Aprobar solicitud y crear usuario';
    if (subtitle) {
      subtitle.textContent =
        'Revisa los datos de la solicitud. Al confirmar se creará el usuario en Supabase y la solicitud pasará a Aprobada.';
    }
  } else {
    if (title) title.textContent = 'Crear usuario en Supabase';
    if (subtitle) {
      subtitle.textContent =
        'La cuenta se crea confirmada al instante en Supabase Auth y en public.profiles.';
    }
  }

  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  setTimeout(() => document.getElementById('cuFullName')?.focus(), 0);
}

function closeCreateUserModal() {
  const modal = document.getElementById('createUserModal');
  if (!modal || !modal.classList.contains('open')) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  document.getElementById('resPassword').textContent = '';
  lastCreatedCredentialsText = '';
  if (lastFocusedBeforeCreateModal && typeof lastFocusedBeforeCreateModal.focus === 'function') {
    lastFocusedBeforeCreateModal.focus();
  }
}

async function handleCreateUserSubmit(e) {
  e.preventDefault();
  const msgEl = document.getElementById('cuMsg');
  const submitBtn = document.getElementById('cuSubmitBtn');
  const form = document.getElementById('createUserForm');
  const result = document.getElementById('createUserResult');

  const requestId = document.getElementById('cuRequestId').value.trim() || null;
  const fullName = document.getElementById('cuFullName').value.trim();
  const username = document.getElementById('cuUsername').value.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
  const area = document.getElementById('cuArea').value;
  const role = document.getElementById('cuRole').value;
  const password = document.getElementById('cuPassword').value;

  if (username.length < 3) {
    setAdminMsg(msgEl, 'El usuario debe tener al menos 3 caracteres válidos.', 'error');
    return;
  }

  if (submitBtn) submitBtn.disabled = true;
  setAdminMsg(msgEl, 'Creando usuario en Supabase...', 'info');

  try {
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const accessToken = sessionData?.session?.access_token;
    if (!accessToken) {
      redirectToLogin('sin sesión al crear usuario');
      return;
    }

    const res = await fetch('/api/admin/create-user', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`
      },
      body: JSON.stringify({
        request_id: requestId,
        full_name: fullName,
        username,
        area,
        role,
        password
      })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setAdminMsg(msgEl, data?.error || 'No se pudo crear el usuario.', 'error');
      return;
    }

    document.getElementById('resUsername').textContent = data.username || username;
    document.getElementById('resPassword').textContent = data.temp_password || password;
    lastCreatedCredentialsText =
      `Acceso IT-Core AI (${window.location.origin}/login)\n` +
      `Usuario: ${data.username || username}\n` +
      `Contraseña temporal: ${data.temp_password || password}`;

    form.classList.add('is-hidden');
    result.classList.remove('is-hidden');

    await Promise.all([loadAdminAccessRequests(), loadAdminUsers()]);
  } catch (err) {
    setAdminMsg(msgEl, 'Error de red creando usuario. Intenta de nuevo.', 'error');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

function bindCreateUserModal() {
  if (createUserModalBound) return;
  const modal = document.getElementById('createUserModal');
  if (!modal) return;

  document.getElementById('openCreateUserBtn')?.addEventListener('click', () => openCreateUserModal());
  document.getElementById('closeCreateUserBtn')?.addEventListener('click', closeCreateUserModal);
  document.getElementById('closeCreateUserXBtn')?.addEventListener('click', closeCreateUserModal);
  document.getElementById('cuDoneBtn')?.addEventListener('click', closeCreateUserModal);
  document.getElementById('cuGenerateBtn')?.addEventListener('click', () => {
    const pwdInput = document.getElementById('cuPassword');
    if (pwdInput) pwdInput.value = generateAdminTempPassword(14);
  });
  document.getElementById('cuCopyCredsBtn')?.addEventListener('click', async () => {
    const copyMsg = document.getElementById('resCopyMsg');
    if (!lastCreatedCredentialsText) return;
    try {
      await navigator.clipboard.writeText(lastCreatedCredentialsText);
      setAdminMsg(copyMsg, 'Credenciales copiadas al portapapeles.', 'success');
    } catch {
      setAdminMsg(copyMsg, 'No se pudo copiar automáticamente; selecciona y copia los valores.', 'error');
    }
  });
  document.getElementById('createUserForm')?.addEventListener('submit', handleCreateUserSubmit);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeCreateUserModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.classList.contains('open')) {
      closeCreateUserModal();
    }
  });

  createUserModalBound = true;
}

let resetPasswordModalBound = false;
let lastResetCredentialsText = '';
let lastFocusedBeforeResetModal = null;

function openResetPasswordModal({ userId, username }) {
  const modal = document.getElementById('resetPasswordModal');
  const form = document.getElementById('resetPasswordForm');
  const result = document.getElementById('resetPasswordResult');
  const pwInput = document.getElementById('rpPassword');
  const toggleBtn = document.getElementById('rpToggleBtn');
  if (!modal || !form || !result || !pwInput) return;

  lastFocusedBeforeResetModal = document.activeElement;
  form.reset();
  form.classList.remove('is-hidden');
  result.classList.add('is-hidden');
  lastResetCredentialsText = '';

  document.getElementById('rpUserId').value = userId || '';
  document.getElementById('rpUsername').value = username || '';
  document.getElementById('rpUsernameLabel').textContent = username || 'este usuario';
  pwInput.type = 'password';
  if (toggleBtn) {
    toggleBtn.textContent = 'Mostrar';
    toggleBtn.setAttribute('aria-label', 'Mostrar contraseña');
    toggleBtn.setAttribute('aria-pressed', 'false');
  }
  setAdminMsg(document.getElementById('rpMsg'), '', 'info');
  setAdminMsg(document.getElementById('rpCopyMsg'), '', 'info');

  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  setTimeout(() => pwInput.focus(), 0);
}

function closeResetPasswordModal() {
  const modal = document.getElementById('resetPasswordModal');
  if (!modal || !modal.classList.contains('open')) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  document.getElementById('rpPassword').value = '';
  document.getElementById('rpResPassword').textContent = '';
  lastResetCredentialsText = '';
  if (lastFocusedBeforeResetModal && typeof lastFocusedBeforeResetModal.focus === 'function') {
    lastFocusedBeforeResetModal.focus();
  }
}

async function handleResetPasswordSubmit(e) {
  e.preventDefault();
  const msgEl = document.getElementById('rpMsg');
  const submitBtn = document.getElementById('rpSubmitBtn');
  const form = document.getElementById('resetPasswordForm');
  const result = document.getElementById('resetPasswordResult');
  const userId = document.getElementById('rpUserId').value.trim();
  const username = document.getElementById('rpUsername').value.trim();
  const password = document.getElementById('rpPassword').value;

  if (!userId) {
    setAdminMsg(msgEl, 'Usuario inválido.', 'error');
    return;
  }
  if (password.length < 8) {
    setAdminMsg(msgEl, 'La nueva contraseña debe tener al menos 8 caracteres.', 'error');
    return;
  }

  if (submitBtn) submitBtn.disabled = true;
  setAdminMsg(msgEl, 'Guardando nueva contraseña en Supabase...', 'info');

  try {
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const accessToken = sessionData?.session?.access_token;
    if (!accessToken) {
      redirectToLogin('sin sesión al cambiar contraseña');
      return;
    }

    const res = await fetch('/api/admin/reset-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`
      },
      body: JSON.stringify({ user_id: userId, password })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setAdminMsg(msgEl, data?.error || 'No se pudo cambiar la contraseña.', 'error');
      return;
    }

    const finalUser = data.username || username;
    const finalPw = data.new_password || password;
    const isSelf = currentAdminUserId && userId === currentAdminUserId;

    document.getElementById('rpResUsername').textContent = finalUser;
    document.getElementById('rpResPassword').textContent = finalPw;
    document.getElementById('rpResNote').textContent = isSelf
      ? 'Esta es tu propia cuenta: usa la nueva contraseña la próxima vez que inicies sesión. No se vuelve a mostrar al cerrar esta ventana.'
      : 'Comparte la nueva contraseña por un canal seguro con el empleado. No se vuelve a mostrar al cerrar esta ventana.';

    lastResetCredentialsText =
      `Acceso IT-Core AI (${window.location.origin}/login)\n` +
      `Usuario: ${finalUser}\n` +
      `Nueva contraseña: ${finalPw}`;

    form.classList.add('is-hidden');
    result.classList.remove('is-hidden');
  } catch (err) {
    setAdminMsg(msgEl, 'Error de red cambiando la contraseña. Intenta de nuevo.', 'error');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

function bindResetPasswordModal() {
  if (resetPasswordModalBound) return;
  const modal = document.getElementById('resetPasswordModal');
  if (!modal) return;

  document.getElementById('closeResetPwBtn')?.addEventListener('click', closeResetPasswordModal);
  document.getElementById('closeResetPwXBtn')?.addEventListener('click', closeResetPasswordModal);
  document.getElementById('rpDoneBtn')?.addEventListener('click', closeResetPasswordModal);

  const pwInput = document.getElementById('rpPassword');
  const toggleBtn = document.getElementById('rpToggleBtn');
  toggleBtn?.addEventListener('click', () => {
    const showing = pwInput.type === 'text';
    pwInput.type = showing ? 'password' : 'text';
    toggleBtn.textContent = showing ? 'Mostrar' : 'Ocultar';
    toggleBtn.setAttribute('aria-label', showing ? 'Mostrar contraseña' : 'Ocultar contraseña');
    toggleBtn.setAttribute('aria-pressed', showing ? 'false' : 'true');
    pwInput.focus();
  });

  document.getElementById('rpGenerateBtn')?.addEventListener('click', () => {
    pwInput.value = generateAdminTempPassword(14);
    pwInput.type = 'text';
    if (toggleBtn) {
      toggleBtn.textContent = 'Ocultar';
      toggleBtn.setAttribute('aria-label', 'Ocultar contraseña');
      toggleBtn.setAttribute('aria-pressed', 'true');
    }
  });

  document.getElementById('rpCopyCredsBtn')?.addEventListener('click', async () => {
    const copyMsg = document.getElementById('rpCopyMsg');
    if (!lastResetCredentialsText) return;
    try {
      await navigator.clipboard.writeText(lastResetCredentialsText);
      setAdminMsg(copyMsg, 'Credenciales copiadas al portapapeles.', 'success');
    } catch {
      setAdminMsg(copyMsg, 'No se pudo copiar automáticamente; selecciona y copia los valores.', 'error');
    }
  });

  document.getElementById('resetPasswordForm')?.addEventListener('submit', handleResetPasswordSubmit);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeResetPasswordModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.classList.contains('open')) {
      closeResetPasswordModal();
    }
  });

  resetPasswordModalBound = true;
}

/* ================= MIS TICKETS (EMPLEADO) ================= */
let lastFocusedBeforeMyTickets = null;

function openMyTicketsModal() {
  const modal = document.getElementById('myTicketsModal');
  if (!modal) return;
  lastFocusedBeforeMyTickets = document.activeElement;
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  loadMyTickets();
  setTimeout(() => document.getElementById('closeMyTicketsBtn')?.focus(), 0);
}

function closeMyTicketsModal() {
  const modal = document.getElementById('myTicketsModal');
  if (!modal || !modal.classList.contains('open')) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  if (lastFocusedBeforeMyTickets && typeof lastFocusedBeforeMyTickets.focus === 'function') {
    lastFocusedBeforeMyTickets.focus();
  }
}

function ticketSummaryText(diagnosis) {
  const firstLine = String(diagnosis || '').split('\n')[0].replace(/^Resumen:\s*/i, '').trim();
  return firstLine.length > 160 ? `${firstLine.slice(0, 157)}...` : firstLine || 'Sin resumen';
}

async function loadMyTickets() {
  const list = document.getElementById('myTicketsList');
  if (!list) return;
  list.innerHTML = '<p class="my-tickets-empty">Cargando tus tickets...</p>';

  if (!currentUserId) {
    list.innerHTML = '<p class="my-tickets-empty">No se pudo identificar tu sesión.</p>';
    return;
  }

  const { data: tickets, error } = await supabaseClient
    .from('tickets')
    .select('id, created_at, status, priority, area, diagnosis, resolved_at')
    .eq('user_id', currentUserId)
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    list.innerHTML = `<p class="my-tickets-empty">Error cargando tus tickets: ${escapeHtml(error.message)}</p>`;
    return;
  }

  if (!tickets || tickets.length === 0) {
    list.innerHTML =
      '<p class="my-tickets-empty">Aún no has enviado tickets. Cuando escales un caso a Sistemas, lo verás aquí.</p>';
    return;
  }

  const hints = {
    Pendiente: 'En cola: Sistemas aún no lo ha tomado.',
    'En proceso': 'Sistemas lo está atendiendo.'
  };

  list.innerHTML = tickets
    .map((t) => {
      const badge = TICKET_STATUS_BADGE[t.status] || 'badge-warn';
      const created = t.created_at ? new Date(t.created_at).toLocaleString() : '';
      const resolved = t.resolved_at ? new Date(t.resolved_at).toLocaleString() : '';
      const hint = t.status === 'Resuelto' ? `Resuelto el ${resolved}.` : hints[t.status] || '';
      return `
    <article class="my-ticket">
      <div class="my-ticket-head">
        <strong>Ticket #${escapeHtml(t.id)}</strong>
        <span class="badge-status ${badge}">${escapeHtml(t.status)}</span>
      </div>
      <p class="my-ticket-summary">${escapeHtml(ticketSummaryText(t.diagnosis))}</p>
      <small class="my-ticket-meta">${escapeHtml(created)} • Prioridad ${escapeHtml(t.priority)} • ${escapeHtml(t.area)}${
        hint ? `<br>${escapeHtml(hint)}` : ''
      }</small>
    </article>
  `;
    })
    .join('');
}

function bindMyTicketsModal() {
  const modal = document.getElementById('myTicketsModal');
  if (!modal) return;
  document.getElementById('myTicketsBtn')?.addEventListener('click', openMyTicketsModal);
  document.getElementById('closeMyTicketsBtn')?.addEventListener('click', closeMyTicketsModal);
  document.getElementById('closeMyTicketsXBtn')?.addEventListener('click', closeMyTicketsModal);
  document.getElementById('refreshMyTicketsBtn')?.addEventListener('click', loadMyTickets);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeMyTicketsModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.classList.contains('open')) closeMyTicketsModal();
  });
}

function bindIndexEvents() {
  bindMyTicketsModal();
  document.getElementById('logoutBtn')?.addEventListener('click', handleLogout);
  document.getElementById('focusChatBtn')?.addEventListener('click', () => {
    document.getElementById('userInput')?.focus();
  });
  document.getElementById('resetChatBtn')?.addEventListener('click', resetChat);
  document.getElementById('openTicketModalBtn')?.addEventListener('click', openTicketModal);
  document.getElementById('closeTicketModalBtn')?.addEventListener('click', closeTicketModal);
  document.getElementById('chatForm')?.addEventListener('submit', handleSendMessage);
  document.getElementById('ticketForm')?.addEventListener('submit', submitTicket);
  document.querySelectorAll('[data-quick-prompt]').forEach((card) => {
    card.addEventListener('click', () => quickPrompt(card.dataset.quickPrompt));
  });
}

function bindAdminEvents() {
  bindTicketFilters();
  document.getElementById('logoutBtn')?.addEventListener('click', adminLogout);
  document.getElementById('toggleRulesPanelBtn')?.addEventListener('click', toggleRulesPanel);
  document.getElementById('saveAiRulesBtn')?.addEventListener('click', saveAiRules);
}

// Mantener sesión activa según la vista
window.addEventListener('DOMContentLoaded', async () => {
  if (document.getElementById('dashboardSection')) {
    bindAdminEvents();
    const ok = await guardAdminSession();
    if (ok) await showAdminDashboard();
    return;
  }

  if (document.getElementById('chatMessages')) {
    bindIndexEvents();
    await guardIndexSession();
  }
});
