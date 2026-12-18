// Configuración de Supabase (URL raíz del proyecto, sin /rest/v1 ni barra final)
const SUPABASE_URL = 'https://dszuvjxxostyvpsfgken.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_0RFW1eVMDejk838QDzj0GQ_iO7Q3AT_';
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
window.sb = supabaseClient;

let conversationHistory = [];
let isRedirectingToLogin = false;

/* ================= SESIÓN / NAVEGACIÓN ================= */
async function handleLogout() {
  try {
    await supabaseClient.auth.signOut();
  } finally {
    window.location.replace('login.html');
  }
}

function redirectToLogin(reason, details) {
  console.warn('[IT-Core Guard] Redirigiendo a login.html:', reason, details || '');
  if (isRedirectingToLogin) return;
  isRedirectingToLogin = true;
  window.location.replace('login.html');
}

async function getSessionWithAuthFallback(timeoutMs = 1800) {
  const { data, error } = await supabaseClient.auth.getSession();
  if (error) return { session: null, error };
  if (data?.session) return { session: data.session, error: null };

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

async function guardIndexSession() {
  const { session, error: sessionError } = await getSessionWithAuthFallback();

  if (sessionError || !session?.user) {
    redirectToLogin('sin sesión activa', sessionError);
    return;
  }

  const { data: profile, error: profileError } = await supabaseClient
    .from('profiles')
    .select('role, active, full_name, username')
    .eq('id', session.user.id)
    .maybeSingle();

  if (profileError) {
    redirectToLogin('error consultando profiles (revisar RLS)', profileError);
    return;
  }

  if (!profile) {
    redirectToLogin('no existe fila en profiles para este UID', { uid: session.user.id });
    return;
  }

  if (profile.active !== true) {
    redirectToLogin('perfil con active != true', profile);
    return;
  }

  // Ocultar "Acceso Sistemas" si no es admin
  const adminLink = document.querySelector('.btn-admin-link');
  if (adminLink && profile.role !== 'admin') {
    adminLink.style.display = 'none';
  }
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
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: conversationHistory })
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Error de servidor');

    updateMessage(typingId, data.reply);
    conversationHistory.push({ role: 'assistant', content: data.reply });
  } catch (err) {
    updateMessage(
      typingId,
      '⚠️ Aún no estoy conectado a Cloudflare Functions (si estás probando en local, súbelo a Cloudflare Pages para activar la IA real). Mientras tanto, puedes escalar tu ticket abajo.'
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
  const shortIssue = document.getElementById('empIssue').value.trim();

  const chatLog = conversationHistory
    .map((m) => `${m.role === 'user' ? 'Usuario' : 'IA'}: ${m.content}`)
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
    status: 'Pendiente'
  };

  const { error } = await supabaseClient.from('tickets').insert([payload]);

  if (error) {
    alert('Error al guardar el ticket: ' + error.message);
    return;
  }

  // Enviar notificación por correo a Sistemas vía Cloudflare Function -> n8n
  let mailSent = false;
  try {
    const notifyRes = await fetch('/api/notify-ticket', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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

  appendMessage(
    mailSent
      ? `✅ Ticket registrado en la base de datos de Sistemas para ${name} y notificación enviada.`
      : `✅ Ticket registrado en la base de datos de Sistemas para ${name}, pero la notificación por correo quedó pendiente.`,
    'bot'
  );
  document.getElementById('escalationBar').style.display = 'none';
}

/* ================= PANEL ADMIN (SUPABASE AUTH + RLS) ================= */
async function handleAdminLogin(e) {
  if (e) e.preventDefault();
  const email = document.getElementById('adminEmail').value.trim();
  const password = document.getElementById('adminPass').value;

  const { error } = await supabaseClient.auth.signInWithPassword({ email, password });

  if (error) {
    console.error('Error al iniciar sesión en Supabase:', error);
    alert('Acceso denegado: Credenciales incorrectas o usuario no autorizado.');
    return;
  }

  showAdminDashboard();
}

async function showAdminDashboard() {
  document.getElementById('loginSection').style.display = 'none';
  document.getElementById('dashboardSection').style.display = 'block';
  document.getElementById('logoutBtn').style.display = 'inline-block';
  await loadAiRules();
  await loadAdminTickets();
}

async function adminLogout() {
  await supabaseClient.auth.signOut();
  document.getElementById('loginSection').style.display = 'block';
  document.getElementById('dashboardSection').style.display = 'none';
  document.getElementById('logoutBtn').style.display = 'none';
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

async function loadAdminTickets() {
  const tbody = document.getElementById('ticketsTableBody');
  if (!tbody) return;

  const { data: tickets, error } = await supabaseClient
    .from('tickets')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    tbody.innerHTML = `<tr><td colspan="6">Error cargando tickets: ${error.message}</td></tr>`;
    return;
  }

  if (!tickets || tickets.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="6" style="text-align:center; color: var(--text-muted);">No hay tickets escalados todavía.</td></tr>';
    return;
  }

  tbody.innerHTML = tickets
    .map(
      (t) => `
    <tr>
      <td>${new Date(t.created_at).toLocaleString()}</td>
      <td><strong>${t.employee_name}</strong><br><small style="color:var(--text-muted)">${t.area} • ${t.extension}</small></td>
      <td style="max-width:340px; white-space:pre-line; font-size:0.84rem;">${t.diagnosis}</td>
      <td><span class="badge-priority ${t.priority === 'Alta' ? 'prio-alta' : 'prio-media'}">${t.priority}</span></td>
      <td>${t.status}</td>
      <td>
        ${
          t.status !== 'Resuelto'
            ? `<button class="btn-outline" onclick="markResolved(${t.id})">Marcar Resuelto</button>`
            : '✅ Cerrado'
        }
      </td>
    </tr>
  `
    )
    .join('');
}

async function markResolved(id) {
  const { error } = await supabaseClient
    .from('tickets')
    .update({ status: 'Resuelto' })
    .eq('id', id);

  if (!error) loadAdminTickets();
}

// Mantener sesión activa según la vista
window.addEventListener('DOMContentLoaded', async () => {
  if (document.getElementById('loginSection')) {
    const { session } = await getSessionWithAuthFallback(900);
    if (session) showAdminDashboard();
    return;
  }

  if (document.getElementById('chatMessages')) {
    await guardIndexSession();
  }
});
