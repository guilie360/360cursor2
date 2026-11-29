/**
 * Chat de equipo en vivo (Supabase) + canal "Clave dinámica" (OTP Pagos).
 */
(function () {
  var DB_THREAD = 'team';
  var POLL_MS = 4000;
  var KEY_KINDS = {
    payments_key_request: 1,
    payments_key_info: 1,
    payments_key: 1
  };

  var state = {
    messages: [],
    clientMessages: [],
    ready: false,
    channel: null,
    pollTimer: null,
    userId: null,
    userName: '',
    userRol: '',
    activeView: 'team', // team | privados | dm | clients | client | clave | accounts | vault
    vaultItems: [],
    clientId: null,
    clientName: '',
    clientContacts: {}, // id -> { id, name, lastAt }
    teamPeers: [], // { id, name, rol }
    dmPeerId: null,
    dmPeerName: '',
    dmMessages: [],
    dmMeta: {}, // peerId -> { lastAt, lastBody, fromPeer }
    teamAccounts: [],
    awaitingPaymentsGate: false,
    clearedAt: { team: 0, clave: 0 }, // per-account watermarks (ms)
    reads: {}, // thread -> seen_at ms (synced across devices)
    clientThreadsDenied: false
  };

  function dmThreadId(a, b) {
    var ids = [String(a || ''), String(b || '')].filter(Boolean).sort();
    if (ids.length !== 2) return '';
    return 'dm:' + ids[0] + '|' + ids[1];
  }

  function peerFromDmThread(thread) {
    var raw = String(thread || '');
    if (raw.indexOf('dm:') !== 0) return null;
    var parts = raw.slice(3).split('|');
    if (parts.length !== 2) return null;
    if (parts[0] === state.userId) return parts[1];
    if (parts[1] === state.userId) return parts[0];
    return null;
  }

  function readCacheKey(thread) {
    return 'boxiesChatRead:' + String(thread || '');
  }

  function getThreadSeenAt(thread) {
    if (!thread) return 0;
    var server = Number(state.reads[thread] || 0);
    var local = 0;
    try { local = Number(localStorage.getItem(readCacheKey(thread)) || 0); } catch (e) {}
    return Math.max(server, local) || 0;
  }

  function cacheThreadSeen(thread, ts) {
    if (!thread) return 0;
    var n = Number(ts || Date.now()) || Date.now();
    var prev = getThreadSeenAt(thread);
    if (n < prev) n = prev;
    state.reads[thread] = n;
    try { localStorage.setItem(readCacheKey(thread), String(n)); } catch (e) {}
    return n;
  }

  function persistThreadRead(thread, ts) {
    var n = cacheThreadSeen(thread, ts);
    updateBadge();
    var client = getClient();
    if (!client || !thread) return Promise.resolve(n);
    var iso = new Date(n).toISOString();
    return client.rpc('panel_chat_mark_read', { p_thread: thread, p_seen_at: iso }).then(function (res) {
      if (res && res.error) throw res.error;
      if (res && res.data) cacheThreadSeen(thread, new Date(res.data).getTime());
      updateBadge();
      return n;
    }).catch(function (err) {
      console.warn('[TeamChat] mark read', err);
      return n;
    });
  }

  async function loadReads() {
    var client = getClient();
    if (!client || !state.userId) return;
    try {
      var result = await client
        .from('panel_chat_reads')
        .select('thread,seen_at')
        .eq('user_id', state.userId);
      if (result.error) throw result.error;
      (result.data || []).forEach(function (row) {
        cacheThreadSeen(row.thread, new Date(row.seen_at).getTime() || 0);
      });
    } catch (err) {
      console.warn('[TeamChat] reads', err);
    }
  }

  function getDmSeenAt(peerId) {
    return getThreadSeenAt(dmThreadId(state.userId, peerId));
  }

  function isDmUnread(peerId) {
    var meta = state.dmMeta[peerId];
    if (!meta || !meta.fromPeer || !meta.lastAt) return false;
    return Number(meta.lastAt) > getDmSeenAt(peerId);
  }

  function countDmUnreadPeers() {
    var n = 0;
    Object.keys(state.dmMeta || {}).forEach(function (id) {
      if (isDmUnread(id)) n += 1;
    });
    return n;
  }

  function markDmRead(peerId) {
    if (!peerId) return;
    var meta = state.dmMeta[peerId];
    var last = meta && meta.lastAt ? Number(meta.lastAt) : Date.now();
    if (state.dmMessages && state.dmMessages.length) {
      last = state.dmMessages.reduce(function (max, m) {
        var t = new Date(m.created_at).getTime();
        return t > max ? t : max;
      }, last);
    }
    persistThreadRead(dmThreadId(state.userId, peerId), last || Date.now());
  }

  function getClientSeenAt(clientId) {
    return getThreadSeenAt('client:' + String(clientId || ''));
  }

  function isClientUnread(contact) {
    if (!contact || !contact.id) return false;
    var lastAt = new Date(contact.lastAt || 0).getTime() || 0;
    if (!lastAt) return false;
    var rol = String(contact.lastSenderRol || '').toLowerCase();
    var fromClient = contact.fromClient === true || rol === 'cliente' || !!contact.unreadHint;
    if (!fromClient) return false;
    return lastAt > getClientSeenAt(contact.id);
  }

  function countClientUnread() {
    return Object.keys(state.clientContacts || {}).filter(function (id) {
      return isClientUnread(state.clientContacts[id]);
    }).length;
  }

  function markClientRead(clientId) {
    if (!clientId) return;
    var contact = state.clientContacts[clientId] || {};
    var last = new Date(contact.lastAt || 0).getTime() || 0;
    if (state.clientMessages && state.clientMessages.length) {
      last = state.clientMessages.reduce(function (max, m) {
        var t = new Date(m.created_at).getTime();
        return t > max ? t : max;
      }, last);
    }
    persistThreadRead('client:' + String(clientId), last || Date.now());
  }

  async function syncDmActivity() {
    var client = getClient();
    if (!client || !state.userId) return;
    try {
      var result = await client
        .from('panel_team_messages')
        .select('thread,sender_id,sender_name,body,created_at')
        .like('thread', 'dm:%')
        .order('created_at', { ascending: false })
        .limit(120);
      if (result.error) throw result.error;
      var next = {};
      (result.data || []).forEach(function (m) {
        var peerId = peerFromDmThread(m.thread);
        if (!peerId || next[peerId]) return;
        var t = new Date(m.created_at).getTime() || 0;
        next[peerId] = {
          lastAt: t,
          lastBody: m.body || '',
          fromPeer: String(m.sender_id || '') === String(peerId),
          peerName: m.sender_id === peerId ? (m.sender_name || '') : ''
        };
      });
      state.dmMeta = next;
      /* Asegura que quien escribió aparezca en la lista Privados */
      Object.keys(next).forEach(function (peerId) {
        var exists = (state.teamPeers || []).some(function (p) { return p.id === peerId; });
        if (exists) return;
        state.teamPeers.push({
          id: peerId,
          name: next[peerId].peerName || 'Equipo',
          rol: '',
          email: ''
        });
      });
    } catch (err) {
      console.warn('[TeamChat] dm activity', err);
    }
  }

  function hidePaymentsGate() {
    var gate = $('paymentsGateBackdrop');
    if (gate) gate.classList.add('portal-hidden');
  }

  function openPaymentsGateWithCode(code) {
    var gate = $('paymentsGateBackdrop');
    var input = $('paymentsDynamicKey');
    var errEl = $('paymentsGateError');
    if (gate) gate.classList.remove('portal-hidden');
    if (input) {
      input.value = String(code || '').replace(/\D/g, '');
      setTimeout(function () {
        try { input.focus(); input.select(); } catch (e) {}
      }, 40);
    }
    if (errEl) {
      errEl.textContent = code
        ? 'Clave copiada. Confirma para entrar a Pagos.'
        : '';
    }
  }

  function closeChatPopup() {
    var popup = $('teamChatPopup');
    if (popup) popup.classList.add('portal-hidden');
  }

  function openChatPopup() {
    var popup = $('teamChatPopup');
    if (popup) popup.classList.remove('portal-hidden');
  }

  function finishPaymentsKeyCopy(code) {
    // Copiar clave = ya vio Clave dinámica
    markRead('clave');
    if (!state.awaitingPaymentsGate) return false;
    state.awaitingPaymentsGate = false;
    closeChatPopup();
    openPaymentsGateWithCode(code);
    return true;
  }

  function getClient() {
    try {
      if (window.PlatformAuth && typeof window.PlatformAuth.getClient === 'function') {
        return window.PlatformAuth.getClient();
      }
    } catch (e) {}
    return null;
  }

  function panelRole() {
    try {
      return String(document.body.dataset.panelRole || sessionStorage.getItem('boxiesPanelRole') || '').toLowerCase();
    } catch (e) {
      return '';
    }
  }

  function isAdmin() {
    var r = panelRole();
    return r === 'admin' || r === 'super_admin';
  }

  function canSeeClients() {
    return isAdmin() || Object.keys(state.clientContacts || {}).length > 0;
  }

  function syncClientsTabVisibility() {
    var tab = $('chatClientsTab');
    var popup = $('teamChatPopup');
    var show = canSeeClients();
    if (tab) tab.classList.toggle('portal-hidden', !show);
    if (popup) popup.classList.toggle('has-clients-tab', show);
  }

  function escapeHtml(v) {
    return String(v || '').replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function $(id) { return document.getElementById(id); }

  function isKeyKind(kind) {
    return !!KEY_KINDS[kind];
  }

  function scopeForMessage(m) {
    return isKeyKind(m.kind) ? 'clave' : 'team';
  }

  function isClearedForMe(m) {
    var scope = scopeForMessage(m);
    var cut = Number((state.clearedAt && state.clearedAt[scope]) || 0);
    if (!cut) return false;
    return new Date(m.created_at).getTime() <= cut;
  }

  function visibleMessages() {
    return (state.messages || []).filter(function (m) {
      if (isClearedForMe(m)) return false;
      /* Equipo = comunicados; nunca tarjetas client_chat */
      if (m.kind === 'client_chat') return false;
      var key = isKeyKind(m.kind);
      return state.activeView === 'clave' ? key : !key;
    });
  }

  async function loadClears() {
    var client = getClient();
    if (!client || !state.userId) return;
    try {
      var result = await client
        .from('panel_chat_clears')
        .select('scope,cleared_at')
        .eq('user_id', state.userId);
      var next = { team: 0, clave: 0 };
      (result.data || []).forEach(function (row) {
        if (row.scope === 'team' || row.scope === 'clave') {
          next[row.scope] = new Date(row.cleared_at).getTime() || 0;
        }
      });
      state.clearedAt = next;
    } catch (e) {
      console.warn('[TeamChat] clears', e);
    }
  }

  async function refreshIdentity() {
    var client = getClient();
    if (!client) return false;
    var session = await client.auth.getSession();
    var user = session && session.data && session.data.session && session.data.session.user;
    if (!user) return false;
    state.userId = user.id;
    var prof = await client.from('profiles').select('nombre_visible,nombre,rol').eq('id', user.id).maybeSingle();
    var p = (prof && prof.data) || {};
    state.userName = String(p.nombre_visible || p.nombre || user.email || 'Equipo').trim();
    state.userRol = String(p.rol || panelRole() || 'usuario').toLowerCase();
    try {
      document.body.dataset.panelRole = state.userRol;
      sessionStorage.setItem('boxiesPanelRole', state.userRol);
    } catch (e) {}
    return true;
  }

  async function fetchMessages() {
    var client = getClient();
    if (!client) return [];
    var result = await client
      .from('panel_team_messages')
      .select('*')
      .eq('thread', DB_THREAD)
      .order('created_at', { ascending: true })
      .limit(200);
    if (result.error) throw new Error(result.error.message || 'No se pudo cargar el chat');
    return result.data || [];
  }

  async function fetchClientMessages(clientId) {
    var client = getClient();
    if (!client || !clientId) return [];
    var result = await client
      .from('panel_team_messages')
      .select('*')
      .eq('thread', 'client:' + clientId)
      .order('created_at', { ascending: true })
      .limit(200);
    if (result.error) throw new Error(result.error.message || 'No se pudo cargar el chat del cliente');
    return result.data || [];
  }

  function getSeenAt(scope) {
    var sc = scope === 'clave' ? 'clave' : 'team';
    var n = getThreadSeenAt(sc);
    if (n) return n;
    try {
      n = Number(localStorage.getItem('boxiesChatSeenAt:' + sc) || 0);
      if (!n) n = Number(localStorage.getItem('boxiesChatSeenAt') || 0);
      if (n) cacheThreadSeen(sc, n);
    } catch (e) {}
    return n || 0;
  }

  function countUnread(scope) {
    var lastSeen = getSeenAt(scope);
    return (state.messages || []).filter(function (m) {
      if (isClearedForMe(m)) return false;
      if (m.kind === 'client_chat') return false;
      if (scopeForMessage(m) !== scope) return false;
      if (m.sender_id === state.userId) return false;
      return new Date(m.created_at).getTime() > lastSeen;
    }).length;
  }

  function updateBadge() {
    var badge = $('chatUnreadBadge');
    var team = $('teamChatUnread');
    var clave = $('claveChatUnread');
    var clients = $('clientsChatUnread');
    var privados = $('privadosChatUnread');
    var teamN = countUnread('team');
    var claveN = countUnread('clave');
    var dmN = countDmUnreadPeers();
    var clientsN = countClientUnread();
    var total = teamN + claveN + dmN + clientsN;

    if (badge) {
      badge.textContent = total > 99 ? '99+' : String(total);
      badge.style.display = total ? 'block' : 'none';
    }
    if (team) {
      team.textContent = String(teamN);
      team.style.display = teamN ? 'inline-block' : 'none';
    }
    if (clave) {
      clave.textContent = String(claveN);
      clave.style.display = claveN ? 'inline-block' : 'none';
    }
    if (privados) {
      privados.textContent = String(dmN);
      privados.style.display = dmN ? 'inline-block' : 'none';
    }
    if (clients) {
      clients.textContent = String(clientsN);
      clients.style.display = clientsN ? 'inline-block' : 'none';
    }
    updateClaveBadges(claveN);
  }

  function updateClaveBadges(claveN) {
    var n = typeof claveN === 'number' ? claveN : countUnread('clave');
    var label = n > 99 ? '99+' : String(n);
    var option = document.querySelector('#chatMemberList [data-chat-clave]');
    if (option) {
      var chip = option.querySelector('.chat-unread-inline');
      if (!chip) {
        chip = document.createElement('span');
        chip.className = 'chat-unread-inline';
        option.appendChild(chip);
      }
      chip.textContent = label;
      chip.style.display = n ? 'inline-block' : 'none';
    }
    var btn = $('chatRequestPayKey');
    if (btn) {
      var btnChip = btn.querySelector('.chat-unread-inline');
      if (!btnChip) {
        btnChip = document.createElement('span');
        btnChip.className = 'chat-unread-inline';
        btn.appendChild(btnChip);
      }
      btnChip.textContent = label;
      btnChip.style.display = n ? 'inline-block' : 'none';
    }
  }

  function markRead(scope) {
    var sc = scope || (state.activeView === 'clave' ? 'clave' : 'team');
    if (sc !== 'clave' && sc !== 'team') sc = 'team';
    var msgs = (state.messages || []).filter(function (m) {
      return scopeForMessage(m) === sc;
    });
    var last = Date.now();
    if (msgs.length) {
      last = msgs.reduce(function (max, m) {
        var t = new Date(m.created_at).getTime();
        return t > max ? t : max;
      }, 0);
    }
    persistThreadRead(sc, last || Date.now());
  }

  function formatBytes(n) {
    var b = Number(n) || 0;
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function currentAttachThread() {
    if (state.activeView === 'client' && state.clientId) return 'client:' + state.clientId;
    if (state.activeView === 'dm' && state.dmPeerId) return dmThreadId(state.userId, state.dmPeerId);
    return '';
  }

  function canAttach() {
    return !!currentAttachThread();
  }

  function setAttachStatus(text, isError) {
    var el = $('teamChatAttachStatus');
    if (!el) return;
    if (!text) {
      el.textContent = '';
      el.classList.add('portal-hidden');
      el.classList.remove('is-error');
      return;
    }
    el.textContent = text;
    el.classList.toggle('is-error', !!isError);
    el.classList.remove('portal-hidden');
  }

  async function authHeaders() {
    var client = getClient();
    var headers = { apikey: (typeof SUPABASE_ANON_KEY !== 'undefined' && SUPABASE_ANON_KEY) || '' };
    if (!client) return headers;
    var session = await client.auth.getSession();
    var token = session && session.data && session.data.session && session.data.session.access_token;
    if (token) headers.Authorization = 'Bearer ' + token;
    return headers;
  }

  function attachApiUrl() {
    var base = (typeof SUPABASE_URL !== 'undefined' && SUPABASE_URL) || '';
    return base.replace(/\/$/, '') + '/functions/v1/panel-chat-attach';
  }

  async function uploadAttachment(file) {
    var thread = currentAttachThread();
    if (!thread) throw new Error('Abre un chat de cliente o privado para adjuntar');
    if (!file) throw new Error('Selecciona un archivo');
    var mime = String(file.type || '').toLowerCase();
    var max = mime === 'application/pdf' ? 12 * 1024 * 1024 : 8 * 1024 * 1024;
    if (file.size > max) {
      throw new Error('Archivo demasiado grande (máx ' + (max / (1024 * 1024)) + ' MB)');
    }
    var headers = await authHeaders();
    delete headers['Content-Type'];
    var fd = new FormData();
    fd.append('file', file);
    fd.append('thread', thread);
    var caption = ($('teamChatInput') && $('teamChatInput').value.trim()) || '';
    if (caption) fd.append('caption', caption);
    setAttachStatus('Subiendo…');
    var res = await fetch(attachApiUrl(), { method: 'POST', headers: headers, body: fd });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok || !data.ok) {
      throw new Error((data && data.error) || ('No se pudo subir (' + res.status + ')'));
    }
    if ($('teamChatInput')) $('teamChatInput').value = '';
    setAttachStatus('');
    return data;
  }

  async function deleteAttachment(attachmentId) {
    if (!attachmentId) throw new Error('Archivo inválido');
    var headers = await authHeaders();
    headers['Content-Type'] = 'application/json';
    var res = await fetch(attachApiUrl(), {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ action: 'delete', attachment_id: attachmentId })
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok || !data.ok) {
      throw new Error((data && data.error) || 'No se pudo eliminar');
    }
    return data;
  }

  async function listAttachments() {
    var headers = await authHeaders();
    headers['Content-Type'] = 'application/json';
    var res = await fetch(attachApiUrl(), {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ action: 'list', limit: 80 })
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok || !data.ok) {
      throw new Error((data && data.error) || 'No se pudieron listar archivos');
    }
    return data.items || [];
  }

  function renderMessage(m) {
    var meta = m.meta || {};
    var status = meta.status || '';
    var isMine = m.sender_id === state.userId;
    var cls = 'team-chat-message' + (isMine ? ' is-mine' : '');
    var actions = '';
    var bodyHtml = '<p>' + escapeHtml(m.body || '') + '</p>';

    if (m.kind === 'attachment' || meta.url || meta.attachment_id) {
      cls += ' is-attachment';
      if (meta.deleted) {
        bodyHtml = '<p class="desc">Archivo eliminado' +
          (meta.file_name ? (' · ' + escapeHtml(meta.file_name)) : '') + '</p>';
      } else {
        var mime = String(meta.mime || '').toLowerCase();
        var url = String(meta.url || '');
        var name = String(meta.file_name || 'archivo');
        var preview = '';
        if (url && mime.indexOf('image/') === 0) {
          preview =
            '<a class="chat-attach-preview" href="' + escapeHtml(url) + '" target="_blank" rel="noopener">' +
              '<img src="' + escapeHtml(url) + '" alt="' + escapeHtml(name) + '">' +
            '</a>';
        } else if (url) {
          preview =
            '<a class="chat-attach-file" href="' + escapeHtml(url) + '" target="_blank" rel="noopener">' +
              'PDF · ' + escapeHtml(name) +
              (meta.bytes ? ' · ' + escapeHtml(formatBytes(meta.bytes)) : '') +
            '</a>';
        }
        bodyHtml =
          (m.body ? '<p>' + escapeHtml(m.body) + '</p>' : '') +
          preview;
        if ((isAdmin() || isMine) && meta.attachment_id) {
          actions =
            '<div class="chat-msg-actions">' +
              '<button type="button" class="btn" data-delete-attach="' +
                escapeHtml(meta.attachment_id) + '">Eliminar archivo</button>' +
            '</div>';
        }
      }
    }

    if (m.kind === 'payments_key_request') {
      cls += ' is-pay-request';
      if (isAdmin() && status !== 'approved' && status !== 'rejected') {
        actions =
          '<div class="chat-msg-actions">' +
            '<button type="button" class="btn" data-pay-approve="' + escapeHtml(meta.request_id || '') + '">Aceptar</button>' +
            '<button type="button" class="btn" data-pay-reject="' + escapeHtml(meta.request_id || '') + '">Rechazar</button>' +
          '</div>';
      } else if (status === 'approved') {
        actions = '<p class="chat-msg-status">Aprobada · clave enviada</p>';
      } else if (status === 'rejected') {
        actions = '<p class="chat-msg-status">Rechazada</p>';
      }
    }

    if (m.kind === 'payments_key_info') cls += ' is-pay-key-info';

    if (m.kind === 'payments_key') {
      cls += ' is-pay-key';
      var otp = String(meta.otp || m.body || '').replace(/\D/g, '');
      bodyHtml = '<div class="chat-otp-code" data-otp-value="' + escapeHtml(otp) + '">' + escapeHtml(otp) + '</div>';
      actions =
        '<div class="chat-msg-actions">' +
          '<button type="button" class="btn" data-copy-otp="' + escapeHtml(otp) + '">Copiar código</button>' +
        '</div>';
    }

    /* kind client_chat ya no se muestra en Equipo (filtrado en visibleMessages) */

    return (
      '<div class="' + cls + '" data-msg-id="' + escapeHtml(m.id) + '">' +
        '<strong>' + escapeHtml(m.sender_name || 'Equipo') +
          (m.sender_rol ? ' · ' + escapeHtml(m.sender_rol) : '') +
        '</strong>' +
        bodyHtml +
        actions +
        '<time>' + new Date(m.created_at).toLocaleString('es-ES') + '</time>' +
      '</div>'
    );
  }

  function setChrome() {
    var title = $('chatPopupTitle');
    var input = $('teamChatInput');
    var form = $('teamChatForm');
    var teamTab = $('chatTeamTab');
    var privadosTab = $('chatPrivadosTab');
    var clientsTab = $('chatClientsTab');
    var claveTab = $('chatClaveTab');
    var onClave = state.activeView === 'clave';
    var onClient = state.activeView === 'client';
    var onClientsInbox = state.activeView === 'clients';
    var onPrivados = state.activeView === 'privados';
    var onDm = state.activeView === 'dm';
    var onAccounts = state.activeView === 'accounts';
    var onVault = state.activeView === 'vault';
    var hideComposer = onClientsInbox || onPrivados || onAccounts || onVault;
    var attachBtn = $('teamChatAttachBtn');

    if (title) {
      if (onClient) title.textContent = state.clientName ? ('Cliente · ' + state.clientName) : 'Chat cliente';
      else if (onClientsInbox) title.textContent = 'Clientes';
      else if (onDm) title.textContent = state.dmPeerName ? ('Privado · ' + state.dmPeerName) : 'Chat privado';
      else if (onPrivados) title.textContent = 'Privados';
      else if (onAccounts) title.textContent = 'Cuentas equipo';
      else if (onVault) title.textContent = 'Archivos del chat';
      else if (onClave) title.textContent = 'Clave dinámica';
      else title.textContent = 'Equipo';
    }
    if (form) form.style.display = hideComposer ? 'none' : '';
    if (attachBtn) attachBtn.classList.toggle('portal-hidden', !canAttach() || !!hideComposer);
    if (!canAttach()) setAttachStatus('');
    if (input) {
      input.placeholder = onClient
        ? 'Responder al cliente…'
        : onDm
          ? 'Mensaje privado…'
          : onClave
            ? 'Mensajes de Clave dinámica…'
            : 'Escribe un comunicado al equipo…';
      input.disabled = !!hideComposer;
    }
    if (teamTab) teamTab.classList.toggle('active', state.activeView === 'team');
    if (privadosTab) privadosTab.classList.toggle('active', onPrivados || onDm);
    if (clientsTab) clientsTab.classList.toggle('active', onClient || onClientsInbox);
    if (claveTab) claveTab.classList.toggle('active', onClave);
    ensureAccountsButton();
    ensureFilesButton();
    ensureClientToolbar();
    ensureRequestButton();
    syncClientsTabVisibility();
  }

  function renderClientsInbox() {
    var box = $('teamChatMessages');
    if (!box) return;
    var contacts = collectClientContacts().slice().sort(function (a, b) {
      var ua = isClientUnread(a) ? 1 : 0;
      var ub = isClientUnread(b) ? 1 : 0;
      if (ua !== ub) return ub - ua;
      return String(b.lastAt || '').localeCompare(String(a.lastAt || ''));
    });
    if (!contacts.length) {
      box.innerHTML = '<p class="desc">Cuando un cliente escriba desde Mi perfil, aparecerá aquí para ti.</p>';
      return;
    }
    box.innerHTML =
      '<div class="chat-clients-inbox">' +
      contacts.map(function (c) {
        var unread = isClientUnread(c);
        var active = state.activeView === 'client' && state.clientId === c.id ? ' active' : '';
        var unreadCls = unread ? ' is-unread' : '';
        return (
          '<button type="button" class="chat-client-row' + active + unreadCls + '" data-open-client-chat="' +
            escapeHtml(c.id) + '" data-client-name="' + escapeHtml(c.name || 'Cliente') + '">' +
            '<b>' + escapeHtml(c.name || 'Cliente') + '</b>' +
            '<small>' + escapeHtml(c.lastBody || 'Abrir conversación') + '</small>' +
          '</button>'
        );
      }).join('') +
      '</div>';
  }

  function renderPrivadosInbox() {
    var box = $('teamChatMessages');
    if (!box) return;
    var peers = (state.teamPeers || []).slice().sort(function (a, b) {
      var ua = isDmUnread(a.id) ? 1 : 0;
      var ub = isDmUnread(b.id) ? 1 : 0;
      if (ua !== ub) return ub - ua;
      var ta = (state.dmMeta[a.id] && state.dmMeta[a.id].lastAt) || 0;
      var tb = (state.dmMeta[b.id] && state.dmMeta[b.id].lastAt) || 0;
      return tb - ta;
    });
    if (!peers.length) {
      box.innerHTML = '<p class="desc">No hay otras cuentas de equipo. El admin puede crearlas en Cuentas.</p>';
      return;
    }
    box.innerHTML =
      '<div class="chat-clients-inbox">' +
      peers.map(function (p) {
        var unread = isDmUnread(p.id);
        var meta = state.dmMeta[p.id] || {};
        var active = state.activeView === 'dm' && state.dmPeerId === p.id ? ' active' : '';
        var unreadCls = unread ? ' is-unread' : '';
        var preview = meta.lastBody
          ? meta.lastBody
          : ((p.rol || '') + (p.email ? ' · ' + p.email : '') || 'Abrir conversación');
        return (
          '<button type="button" class="chat-client-row' + active + unreadCls + '" data-open-dm="' +
            escapeHtml(p.id) + '" data-peer-name="' + escapeHtml(p.name || 'Equipo') + '">' +
            '<b>' + escapeHtml(p.name || 'Equipo') + '</b>' +
            '<small>' + escapeHtml(preview) + '</small>' +
          '</button>'
        );
      }).join('') +
      '</div>';
  }

  function renderAccounts() {
    var box = $('teamChatMessages');
    if (!box) return;
    if (!isAdmin()) {
      box.innerHTML = '<p class="desc">Solo admin puede gestionar cuentas.</p>';
      return;
    }
    var rows = state.teamAccounts || [];
    var list = rows.length
      ? rows.map(function (a) {
          return (
            '<div class="chat-account-card" data-account-id="' + escapeHtml(a.id) + '">' +
              '<div class="chat-account-main">' +
                '<b>' + escapeHtml(a.name || '—') + '</b>' +
                '<small>' + escapeHtml(a.rol || '') + '</small>' +
              '</div>' +
              '<div class="chat-account-fields">' +
                '<div><small>Correo</small><b>' + escapeHtml(a.email || '—') + '</b></div>' +
                '<div><small>Contraseña</small><b>' + escapeHtml(a.password_hint || '— (no visible / cámbiala abajo)') + '</b></div>' +
              '</div>' +
              '<div class="chat-account-actions">' +
                '<button type="button" class="btn" data-edit-account="' + escapeHtml(a.id) + '">Editar</button>' +
                '<button type="button" class="btn" data-delete-account="' + escapeHtml(a.id) + '">Borrar</button>' +
              '</div>' +
            '</div>'
          );
        }).join('')
      : '<p class="desc">No hay cuentas de equipo todavía.</p>';

    box.innerHTML =
      '<div class="chat-accounts">' +
        '<p class="desc">Cuentas hunter/admin. La contraseña real no se puede leer de Auth; aquí ves la última que guardaste al crear/cambiar.</p>' +
        '<form id="chatAccountForm" class="chat-account-form" autocomplete="off">' +
          '<input type="hidden" id="chatAccountId" value="">' +
          '<div class="field"><label>Nombre</label><input id="chatAccountName" required maxlength="120"></div>' +
          '<div class="field"><label>Correo</label><input id="chatAccountEmail" type="email" required></div>' +
          '<div class="field"><label>Rol</label><select id="chatAccountRol">' +
            '<option value="hunter">hunter</option>' +
            '<option value="asesor">asesor</option>' +
            '<option value="admin">admin</option>' +
          '</select></div>' +
          '<div class="field"><label>Contraseña</label><input id="chatAccountPass" type="password" minlength="6" placeholder="Obligatoria al crear"></div>' +
          '<div class="actions summary-actions">' +
            '<button class="btn primary" type="submit">Guardar cuenta</button>' +
            '<button class="btn" type="button" id="chatAccountReset">Nueva</button>' +
          '</div>' +
          '<p class="desc" id="chatAccountStatus" aria-live="polite"></p>' +
        '</form>' +
        '<div class="chat-accounts-list">' + list + '</div>' +
      '</div>';
  }

  function renderAttachmentsVault() {
    var box = $('teamChatMessages');
    if (!box) return;
    var items = state.vaultItems || [];
    if (!items.length) {
      box.innerHTML = '<p class="desc">No hay archivos guardados en el chat.</p>';
      return;
    }
    box.innerHTML =
      '<div class="chat-files-vault">' +
      items.map(function (it) {
        var when = it.created_at ? new Date(it.created_at).toLocaleString('es-ES') : '';
        var threadLabel = String(it.thread || '');
        if (threadLabel.indexOf('client:') === 0) threadLabel = 'Cliente';
        else if (threadLabel.indexOf('dm:') === 0) threadLabel = 'Privado';
        return (
          '<div class="chat-files-row" data-attach-id="' + escapeHtml(it.id) + '">' +
            '<div>' +
              '<b>' + escapeHtml(it.file_name || 'archivo') + '</b>' +
              '<small>' + escapeHtml(threadLabel) +
                (it.uploader_rol ? ' · ' + escapeHtml(it.uploader_rol) : '') +
                (when ? ' · ' + escapeHtml(when) : '') +
                (it.bytes ? ' · ' + escapeHtml(formatBytes(it.bytes)) : '') +
              '</small>' +
            '</div>' +
            '<div class="chat-msg-actions">' +
              (it.public_url
                ? '<a class="btn" href="' + escapeHtml(it.public_url) + '" target="_blank" rel="noopener">Abrir</a>'
                : '') +
              '<button type="button" class="btn" data-delete-attach="' + escapeHtml(it.id) + '">Eliminar</button>' +
            '</div>' +
          '</div>'
        );
      }).join('') +
      '</div>';
  }

  async function openAttachmentsVault() {
    if (!isAdmin()) {
      alert('Solo el admin puede gestionar el archivo de adjuntos.');
      return;
    }
    state.activeView = 'vault';
    state.clientId = null;
    state.dmPeerId = null;
    hideInvitePanel();
    render();
    openChatPopup();
    try {
      state.vaultItems = await listAttachments();
      render();
    } catch (err) {
      var box = $('teamChatMessages');
      if (box) box.innerHTML = '<p class="desc">' + escapeHtml(err.message || 'No se pudieron cargar archivos') + '</p>';
    }
  }

  function render() {
    var box = $('teamChatMessages');
    if (!box) return;
    if (state.activeView === 'vault') {
      renderAttachmentsVault();
      setChrome();
      updateBadge();
      return;
    }
    if (state.activeView === 'accounts') {
      renderAccounts();
      setChrome();
      updateBadge();
      return;
    }
    if (state.activeView === 'privados') {
      renderPrivadosInbox();
      setChrome();
      updateBadge();
      return;
    }
    if (state.activeView === 'dm') {
      if (!state.dmPeerId) {
        /* DM local legacy (app.js) */
        ensureRequestButton();
        return;
      }
      var dmList = state.dmMessages || [];
      var toolbar =
        '<div class="chat-client-toolbar">' +
          '<button type="button" class="btn" id="chatPrivadosBack">← Privados</button>' +
        '</div>';
      if (!dmList.length) {
        box.innerHTML = toolbar + '<p class="desc">Todavía no hay mensajes privados.</p>';
      } else {
        box.innerHTML = toolbar + dmList.map(renderMessage).join('');
        box.scrollTop = box.scrollHeight;
      }
      setChrome();
      updateBadge();
      return;
    }
    if (state.activeView === 'clients') {
      renderClientsInbox();
      setChrome();
      updateBadge();
      return;
    }
    if (state.activeView === 'client') {
      var clientList = state.clientMessages || [];
      var toolbar =
        '<div class="chat-client-toolbar">' +
          '<button type="button" class="btn" id="chatClientsBack">← Clientes</button>' +
          (isAdmin()
            ? '<button type="button" class="btn" id="chatInviteOpen">Invitar</button>'
            : '') +
        '</div>';
      if (!clientList.length) {
        box.innerHTML = toolbar + '<p class="desc">Todavía no hay mensajes con este cliente.</p>';
      } else {
        box.innerHTML = toolbar + clientList.map(renderMessage).join('');
        box.scrollTop = box.scrollHeight;
      }
      setChrome();
      updateBadge();
      return;
    }
    var list = visibleMessages();
    if (!list.length) {
      box.innerHTML = state.activeView === 'clave'
        ? '<p class="desc">Todavía no hay solicitudes de Clave dinámica.</p>'
        : '<p class="desc">Comunicados del equipo. Los chats de clientes están en la pestaña Clientes.</p>';
    } else {
      box.innerHTML = list.map(renderMessage).join('');
      box.scrollTop = box.scrollHeight;
    }
    setChrome();
    updateBadge();
  }

  function openDmMode() {
    state.activeView = 'dm';
    state.clientId = null;
    ensureRequestButton();
  }

  function loadClientContacts() {
    try {
      var raw = localStorage.getItem('boxiesClientChatContacts');
      var parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object') state.clientContacts = parsed;
    } catch (e) {}
  }

  function saveClientContacts() {
    try {
      localStorage.setItem('boxiesClientChatContacts', JSON.stringify(state.clientContacts || {}));
    } catch (e) {}
  }

  function rememberClientContact(clientId, clientName, lastAt, lastBody, extra) {
    if (!clientId) return;
    var prev = state.clientContacts[clientId] || {};
    var more = extra || {};
    state.clientContacts[clientId] = {
      id: clientId,
      name: clientName || prev.name || 'Cliente',
      lastAt: lastAt || prev.lastAt || new Date().toISOString(),
      lastBody: lastBody != null ? lastBody : (prev.lastBody || ''),
      lastSenderId: more.lastSenderId != null ? more.lastSenderId : prev.lastSenderId,
      lastSenderRol: more.lastSenderRol != null ? more.lastSenderRol : prev.lastSenderRol,
      fromClient: more.fromClient != null ? more.fromClient : prev.fromClient,
      unreadHint: more.unreadHint != null ? more.unreadHint : prev.unreadHint
    };
    saveClientContacts();
  }

  function collectClientContacts() {
    if (state.clientId) {
      rememberClientContact(state.clientId, state.clientName, new Date().toISOString());
    }
    return Object.keys(state.clientContacts).map(function (k) {
      return state.clientContacts[k];
    }).sort(function (a, b) {
      return String(b.lastAt || '').localeCompare(String(a.lastAt || ''));
    });
  }

  /** Carga hilos client:* (admin u miembro invitado). */
  async function syncClientThreadsFromDb() {
    var client = getClient();
    if (!client) return;
    if (state.clientThreadsDenied) return;
    try {
      var result = await client.rpc('panel_client_chat_threads', { p_limit: 40 });
      if (result.error) throw result.error;
      (result.data || []).forEach(function (row) {
        var id = String(row.client_id || '');
        if (!id) return;
        var prev = state.clientContacts[id] || {};
        var rol = String(row.last_sender_rol || prev.lastSenderRol || '').toLowerCase();
        state.clientContacts[id] = {
          id: id,
          name: row.client_name || prev.name || 'Cliente',
          lastAt: row.last_at || prev.lastAt || new Date().toISOString(),
          lastBody: row.last_body || prev.lastBody || '',
          lastSenderId: row.last_sender_id || prev.lastSenderId || null,
          lastSenderRol: rol,
          fromClient: rol === 'cliente' || Number(row.unread_hint || 0) > 0,
          unreadHint: Number(row.unread_hint || 0) > 0
        };
      });
      saveClientContacts();
      syncClientsTabVisibility();
      updateBadge();
    } catch (err) {
      var msg = String((err && (err.message || err.error_description)) || err || '').toLowerCase();
      if (
        msg.indexOf('permiso') !== -1 ||
        msg.indexOf('sesión') !== -1 ||
        msg.indexOf('sesion') !== -1 ||
        msg.indexOf('login') !== -1 ||
        msg.indexOf('jwt') !== -1
      ) {
        state.clientThreadsDenied = true;
      }
      console.warn('[TeamChat] client threads', err);
    }
  }

  function openClientsInbox() {
    state.activeView = 'clients';
    state.clientId = null;
    state.clientName = '';
    state.dmPeerId = null;
    hideInvitePanel();
    var panel = $('chatRecipientPanel');
    if (panel) panel.classList.add('portal-hidden');
    render();
    openChatPopup();
    syncClientThreadsFromDb().then(function () {
      render();
      updateBadge();
    });
  }

  async function loadTeamPeers() {
    var client = getClient();
    if (!client || !state.userId) return;
    try {
      var result = await client.rpc('panel_client_chat_team_directory');
      if (result.error) throw result.error;
      state.teamPeers = (result.data || []).map(function (r) {
        return {
          id: String(r.user_id || ''),
          name: r.nombre || 'Equipo',
          rol: r.rol || '',
          email: ''
        };
      }).filter(function (p) { return p.id && p.id !== state.userId; });
    } catch (err) {
      /* hunters también necesitan ver peers: fallback profiles */
      try {
        var prof = await client
          .from('profiles')
          .select('id,nombre_visible,nombre,rol')
          .neq('id', state.userId)
          .in('rol', ['hunter', 'admin', 'super_admin', 'asesor'])
          .limit(80);
        state.teamPeers = (prof.data || []).map(function (p) {
          return {
            id: String(p.id),
            name: p.nombre_visible || p.nombre || 'Equipo',
            rol: String(p.rol || '').toLowerCase(),
            email: ''
          };
        });
      } catch (e2) {
        console.warn('[TeamChat] peers', err);
      }
    }
  }

  function openPrivadosInbox() {
    state.activeView = 'privados';
    state.dmPeerId = null;
    state.dmPeerName = '';
    state.clientId = null;
    hideInvitePanel();
    render();
    openChatPopup();
    Promise.all([loadTeamPeers(), syncDmActivity()]).then(function () {
      render();
      updateBadge();
    });
  }

  async function fetchDmMessages(peerId) {
    var client = getClient();
    var thread = dmThreadId(state.userId, peerId);
    if (!client || !thread) return [];
    var result = await client
      .from('panel_team_messages')
      .select('*')
      .eq('thread', thread)
      .order('created_at', { ascending: true })
      .limit(200);
    if (result.error) throw new Error(result.error.message || 'No se pudo cargar el privado');
    return result.data || [];
  }

  async function openDmChat(peerId, peerName) {
    if (!peerId || !state.userId) return;
    state.activeView = 'dm';
    state.dmPeerId = peerId;
    state.dmPeerName = peerName || 'Equipo';
    state.clientId = null;
    hideInvitePanel();
    try {
      state.dmMessages = await fetchDmMessages(peerId);
    } catch (e) {
      state.dmMessages = [];
      console.warn('[TeamChat] dm', e);
    }
    markDmRead(peerId);
    render();
    openChatPopup();
    setTimeout(function () {
      try { $('teamChatInput') && $('teamChatInput').focus(); } catch (err) {}
    }, 40);
  }

  async function teamAccountsApi(payload) {
    var client = getClient();
    if (!client) throw new Error('Sin sesión');
    var session = await client.auth.getSession();
    var token = session && session.data && session.data.session && session.data.session.access_token;
    if (!token) throw new Error('Sesión admin requerida');
    var base = (typeof SUPABASE_URL !== 'undefined' && SUPABASE_URL) || '';
    var anon = (typeof SUPABASE_ANON_KEY !== 'undefined' && SUPABASE_ANON_KEY) || '';
    var res = await fetch(base.replace(/\/$/, '') + '/functions/v1/admin-clients', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: anon,
        Authorization: 'Bearer ' + token
      },
      body: JSON.stringify(payload || {})
    });
    var data = {};
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) throw new Error(data.error || data.message || ('Error ' + res.status));
    return data;
  }

  async function loadTeamAccounts() {
    if (!isAdmin()) return;
    var data = await teamAccountsApi({ action: 'list_team' });
    state.teamAccounts = data.team || [];
  }

  async function openAccountsView() {
    if (!isAdmin()) return;
    state.activeView = 'accounts';
    state.clientId = null;
    state.dmPeerId = null;
    hideInvitePanel();
    render();
    openChatPopup();
    try {
      await loadTeamAccounts();
      render();
    } catch (err) {
      var box = $('teamChatMessages');
      if (box) box.innerHTML = '<p class="desc">' + escapeHtml(err.message || 'No se pudieron cargar cuentas') + '</p>';
    }
  }

  function closeChatToolsMenu() {
    var menu = $('chatToolsMenu');
    var toggle = $('chatToolsToggle');
    if (menu) menu.classList.add('portal-hidden');
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
  }

  function ensureChatToolsMenu() {
    var toggle = $('chatToolsToggle');
    var menu = $('chatToolsMenu');
    if (!toggle || !menu || toggle.dataset.bound === '1') return;
    toggle.dataset.bound = '1';
    toggle.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var open = menu.classList.contains('portal-hidden');
      menu.classList.toggle('portal-hidden', !open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.addEventListener('click', function (e) {
      var tools = $('chatTools');
      if (!tools || tools.contains(e.target)) return;
      closeChatToolsMenu();
    });
  }

  function ensureAccountsButton() {
    ensureChatToolsMenu();
    var btn = $('chatAccountsBtn');
    if (!btn) return;
    if (!isAdmin()) {
      btn.classList.add('portal-hidden');
      return;
    }
    btn.classList.remove('portal-hidden');
    btn.classList.toggle('is-on', state.activeView === 'accounts');
    if (btn.dataset.bound === '1') return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', function () {
      closeChatToolsMenu();
      openAccountsView();
    });
  }

  function ensureFilesButton() {
    ensureChatToolsMenu();
    var btn = $('chatFilesBtn');
    if (!btn) return;
    if (!isAdmin()) {
      btn.classList.add('portal-hidden');
      return;
    }
    btn.classList.remove('portal-hidden');
    btn.classList.toggle('is-on', state.activeView === 'vault');
    if (btn.dataset.bound === '1') return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', function () {
      closeChatToolsMenu();
      openAttachmentsVault();
    });
  }

  async function openClientChat(clientId, clientName) {
    if (!clientId) return;
    state.activeView = 'client';
    state.clientId = clientId;
    state.clientName = clientName || 'Cliente';
    rememberClientContact(clientId, state.clientName, new Date().toISOString());
    hideInvitePanel();
    var panel = $('chatRecipientPanel');
    if (panel) panel.classList.add('portal-hidden');
    try {
      state.clientMessages = await fetchClientMessages(clientId);
    } catch (e) {
      state.clientMessages = [];
      console.warn('[TeamChat] client thread', e);
    }
    markClientRead(clientId);
    render();
    openChatPopup();
    setTimeout(function () {
      try { $('teamChatInput') && $('teamChatInput').focus(); } catch (err) {}
    }, 40);
  }

  function hideInvitePanel() {
    var panel = $('chatInvitePanel');
    if (panel) panel.classList.add('portal-hidden');
  }

  function ensureClientToolbar() {
    /* botones se recrean en render(); listeners vía delegation en bindUi */
  }

  async function openInvitePanel() {
    if (!isAdmin() || !state.clientId) return;
    var panel = $('chatInvitePanel');
    var list = $('chatInviteList');
    if (!panel || !list) return;
    list.innerHTML = '<p class="desc">Cargando equipo…</p>';
    panel.classList.remove('portal-hidden');
    var client = getClient();
    if (!client) return;
    try {
      var dir = await client.rpc('panel_client_chat_team_directory');
      if (dir.error) throw dir.error;
      var members = await client.rpc('panel_client_chat_members_list', { p_client_id: state.clientId });
      var memberIds = {};
      (members.data || []).forEach(function (m) {
        memberIds[String(m.user_id)] = true;
      });
      var rows = dir.data || [];
      if (!rows.length) {
        list.innerHTML = '<p class="desc">No hay otros miembros del equipo para invitar.</p>';
        return;
      }
      list.innerHTML = rows.map(function (r) {
        var id = String(r.user_id || '');
        var already = !!memberIds[id];
        return (
          '<button type="button" class="chat-member-option" data-invite-user="' + escapeHtml(id) + '"' +
            (already ? ' disabled' : '') + '>' +
            escapeHtml(r.nombre || 'Equipo') +
            ' · ' + escapeHtml(r.rol || '') +
            (already ? ' · ya está' : '') +
          '</button>'
        );
      }).join('');
    } catch (err) {
      list.innerHTML = '<p class="desc">' + escapeHtml(err.message || 'No se pudo cargar') + '</p>';
    }
  }

  async function inviteUser(userId) {
    if (!isAdmin() || !state.clientId || !userId) return;
    var client = getClient();
    if (!client) return;
    var result = await client.rpc('panel_client_chat_invite', {
      p_client_id: state.clientId,
      p_user_id: userId
    });
    if (result.error) throw new Error(result.error.message || 'No se pudo invitar');
    await openInvitePanel();
  }

  function ensureRequestButton() {
    /* Clave dinámica vive solo en la pestaña Clave — no botón extra en Equipo */
    var btn = $('chatRequestPayKey');
    if (btn) btn.style.display = 'none';
  }

  function syncAppThread(thread) {
    try {
      if (typeof window.setActiveChatThread === 'function') {
        window.setActiveChatThread(thread);
      }
    } catch (e) {}
    var title = $('chatPopupTitle');
    if (title) {
      if (thread === 'clave') title.textContent = 'Clave dinámica';
      else if (thread === 'team') title.textContent = 'Equipo';
    }
  }

  function openClaveView() {
    state.activeView = 'clave';
    state.clientId = null;
    state.clientName = '';
    hideInvitePanel();
    syncAppThread('clave');
    var panel = $('chatRecipientPanel');
    if (panel) panel.classList.add('portal-hidden');
    render();
    markRead('clave');
  }

  function openTeamView() {
    state.activeView = 'team';
    state.clientId = null;
    state.clientName = '';
    hideInvitePanel();
    syncAppThread('team');
    var panel = $('chatRecipientPanel');
    if (panel) panel.classList.add('portal-hidden');
    render();
    markRead('team');
  }

  function injectClaveInMemberList() {
    /* compat: Clave ya es pestaña; no inyectar en Seleccionar */
  }

  async function reload() {
    try {
      await loadClears();
      await loadReads();
      state.messages = await fetchMessages();
      await syncClientThreadsFromDb();
      await syncDmActivity();
      if (state.activeView === 'client' && state.clientId) {
        try {
          state.clientMessages = await fetchClientMessages(state.clientId);
          markClientRead(state.clientId);
        } catch (e) {}
      }
      if (state.activeView === 'dm' && state.dmPeerId) {
        try {
          state.dmMessages = await fetchDmMessages(state.dmPeerId);
          markDmRead(state.dmPeerId);
        } catch (eDm) {}
      }
      state.ready = true;
      render();
      updateBadge();
      injectClaveInMemberList();
    } catch (err) {
      var box = $('teamChatMessages');
      if (box) box.innerHTML = '<p class="desc">No se pudo sincronizar el chat: ' + escapeHtml(err.message) + '</p>';
    }
  }

  function applyRemoteRead(row) {
    if (!row || !row.thread) return;
    cacheThreadSeen(row.thread, new Date(row.seen_at).getTime() || Date.now());
    updateBadge();
    if (state.activeView === 'privados' || state.activeView === 'clients' || state.activeView === 'dm' || state.activeView === 'client') {
      try { render(); } catch (e) {}
    }
  }

  function subscribe() {
    var client = getClient();
    if (!client || state.channel) return;
    try {
      var channel = client.channel('panel-team-chat');
      channel.on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'panel_team_messages'
      }, function () {
        reload();
      });
      channel.on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'panel_team_messages',
        filter: 'thread=eq.team'
      }, function () {
        reload();
      });
      if (state.userId) {
        channel.on('postgres_changes', {
          event: '*',
          schema: 'public',
          table: 'panel_chat_reads',
          filter: 'user_id=eq.' + state.userId
        }, function (payload) {
          applyRemoteRead(payload && payload.new);
        });
      }
      state.channel = channel.subscribe();
    } catch (e) {
      console.warn('[TeamChat] realtime', e);
    }
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(function () { reload(); }, POLL_MS);
    if (!window.__boxiesChatVisBound) {
      window.__boxiesChatVisBound = true;
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') reload();
      });
    }
  }

  async function sendText(text) {
    var client = getClient();
    if (!client) throw new Error('Sin sesión');
    if (state.activeView === 'client' && state.clientId) {
      var reply = await client.rpc('panel_client_chat_post', {
        p_body: text,
        p_client_id: state.clientId,
        p_kind: 'text',
        p_meta: {},
        p_notify_admin: false
      });
      if (reply.error) throw new Error(reply.error.message || 'No se pudo enviar');
      state.clientMessages = await fetchClientMessages(state.clientId);
      render();
      return;
    }
    if (state.activeView === 'dm' && state.dmPeerId) {
      var thread = dmThreadId(state.userId, state.dmPeerId);
      var dm = await client.rpc('panel_chat_post', {
        p_body: text,
        p_thread: thread,
        p_kind: 'text',
        p_meta: { peer_id: state.dmPeerId }
      });
      if (dm.error) throw new Error(dm.error.message || 'No se pudo enviar');
      state.dmMessages = await fetchDmMessages(state.dmPeerId);
      render();
      return;
    }
    var result = await client.rpc('panel_chat_post', {
      p_body: text,
      p_thread: DB_THREAD,
      p_kind: 'text',
      p_meta: {}
    });
    if (result.error) throw new Error(result.error.message || 'No se pudo enviar');
    state.activeView = 'team';
    await reload();
  }

  function currentChatLabel() {
    if (state.activeView === 'client') return state.clientName ? ('Cliente · ' + state.clientName) : 'Chat cliente';
    if (state.activeView === 'clave') return 'Clave dinámica';
    if (state.activeView === 'dm') {
      var title = $('chatPopupTitle');
      return (title && title.textContent) || 'este chat privado';
    }
    return 'Equipo';
  }

  async function clearCurrentChat() {
    var label = currentChatLabel();
    var onClave = state.activeView === 'clave';
    var ok = window.confirm(
      '¿Borrar el chat “' + label + '” solo en tu cuenta?\n\n' +
      'Los mensajes desaparecen para ti. El resto del equipo sigue viéndolos.\n' +
      'Los mensajes nuevos sí te llegarán.'
    );
    if (!ok) return;

    // DMs locales: limpia solo ese hilo en localStorage (app.js).
    if (state.activeView === 'dm') {
      if (typeof window.clearActiveLocalChat === 'function') {
        window.clearActiveLocalChat();
      }
      return;
    }
    if (state.activeView === 'client') {
      state.clientMessages = [];
      render();
      return;
    }
    if (state.activeView === 'dm' && state.dmPeerId) {
      state.dmMessages = [];
      render();
      return;
    }

    var client = getClient();
    if (!client) {
      alert('Entra con tu cuenta de equipo para borrar el chat.');
      return;
    }
    var scope = onClave ? 'clave' : 'team';
    var result = await client.rpc('panel_chat_mark_cleared', { p_scope: scope });
    if (result.error) throw new Error(result.error.message || 'No se pudo borrar el chat');
    var at = result.data ? new Date(result.data).getTime() : Date.now();
    state.clearedAt = state.clearedAt || { team: 0, clave: 0 };
    state.clearedAt[scope] = at || Date.now();
    render();
  }

  async function requestPaymentsKey() {
    if (isAdmin()) {
      window.boxiesPaymentsUnlocked = true;
      hidePaymentsGate();
      return;
    }
    // Ya desbloqueó Pagos en esta sesión: no generar otra solicitud
    if (window.boxiesPaymentsUnlocked) {
      hidePaymentsGate();
      return;
    }
    var client = getClient();
    if (!client) {
      alert('Entra con tu cuenta de equipo para solicitar la clave.');
      return;
    }
    var errEl = $('paymentsGateError');
    var gate = $('paymentsGateBackdrop');
    var fromGate = !!(gate && !gate.classList.contains('portal-hidden'));
    try {
      var result = await client.rpc('panel_payments_request_access');
      if (result.error) throw result.error;
      var data = result.data || {};
      // Clave ya aprobada vigente: solo abrir chat, sin nueva petición
      if (data.already_approved) {
        state.awaitingPaymentsGate = fromGate || state.awaitingPaymentsGate;
        hidePaymentsGate();
        openChatPopup();
        openClaveView();
        await reload();
        markRead('clave');
        if (errEl) errEl.textContent = 'Ya tienes una clave vigente. Cópiala en Clave dinámica.';
        return;
      }
      // Desde Verificar acceso: cierra el popup y abre Clave dinámica a la espera
      state.awaitingPaymentsGate = fromGate || state.awaitingPaymentsGate;
      hidePaymentsGate();
      openChatPopup();
      openClaveView();
      await reload();
      markRead('clave');
      if (errEl) {
        if (data.restored) {
          errEl.textContent = 'Solicitud restaurada en Clave dinámica. Espera la clave del admin.';
        } else if (data.reused) {
          errEl.textContent = 'Ya hay una solicitud pendiente. Cuando te den la clave, cópiala aquí.';
        } else {
          errEl.textContent = 'Solicitud enviada. Cuando te den la clave, cópiala para volver al acceso.';
        }
      }
    } catch (err) {
      if (fromGate) state.awaitingPaymentsGate = false;
      if (errEl) errEl.textContent = err.message || 'No se pudo solicitar la clave.';
      else alert(err.message || 'No se pudo solicitar la clave.');
      if (fromGate) openPaymentsGateWithCode('');
    }
  }

  async function approveRequest(requestId) {
    var client = getClient();
    if (!client || !requestId) return;
    var result = await client.rpc('panel_payments_approve_access', { p_request_id: requestId });
    if (result.error) throw new Error(result.error.message || 'No se pudo aprobar');
    openClaveView();
    await reload();
  }

  async function rejectRequest(requestId) {
    var client = getClient();
    if (!client || !requestId) return;
    var result = await client.rpc('panel_payments_reject_access', { p_request_id: requestId });
    if (result.error) throw new Error(result.error.message || 'No se pudo rechazar');
    openClaveView();
    await reload();
  }

  async function verifyOtp(code) {
    if (isAdmin()) {
      markRead('clave');
      return true;
    }
    var client = getClient();
    if (!client) return false;
    var result = await client.rpc('panel_payments_verify_otp', { p_code: String(code || '').trim() });
    if (result.error) throw new Error(result.error.message || 'Clave inválida');
    var ok = !!result.data;
    if (ok) markRead('clave');
    return ok;
  }

  function bindUi() {
    var form = $('teamChatForm');
    if (form && !form.dataset.liveBound) {
      form.dataset.liveBound = '1';
      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        e.stopImmediatePropagation();
        var input = $('teamChatInput');
        var text = input && input.value.trim();
        if (!text) return;
        try {
          input.disabled = true;
          await sendText(text);
          input.value = '';
        } catch (err) {
          alert(err.message || 'No se pudo enviar');
        } finally {
          if (input) input.disabled = false;
        }
      }, true);
    }

    var attachBtn = $('teamChatAttachBtn');
    var attachInput = $('teamChatAttachInput');
    if (attachBtn && attachInput && !attachBtn.dataset.liveBound) {
      attachBtn.dataset.liveBound = '1';
      attachBtn.addEventListener('click', function () {
        if (!canAttach()) {
          alert('Abre un chat de Clientes o Privados para adjuntar.');
          return;
        }
        attachInput.click();
      });
      attachInput.addEventListener('change', async function () {
        var file = attachInput.files && attachInput.files[0];
        attachInput.value = '';
        if (!file) return;
        try {
          attachBtn.disabled = true;
          await uploadAttachment(file);
          await reload();
        } catch (err) {
          setAttachStatus(err.message || 'No se pudo subir', true);
          alert(err.message || 'No se pudo subir');
        } finally {
          attachBtn.disabled = false;
        }
      });
    }

    var box = $('teamChatMessages');
    if (box && !box.dataset.liveBound) {
      box.dataset.liveBound = '1';
      box.addEventListener('click', async function (e) {
        var delAttach = e.target.closest('[data-delete-attach]');
        if (delAttach) {
          e.preventDefault();
          var aid = delAttach.getAttribute('data-delete-attach');
          if (!aid) return;
          if (!window.confirm('¿Eliminar este archivo de Bunny y del chat?')) return;
          try {
            delAttach.disabled = true;
            await deleteAttachment(aid);
            if (state.activeView === 'vault') {
              state.vaultItems = await listAttachments();
              render();
            } else {
              await reload();
            }
          } catch (err) {
            alert(err.message || 'No se pudo eliminar');
          } finally {
            delAttach.disabled = false;
          }
          return;
        }
        var copyBtn = e.target.closest('[data-copy-otp]');
        if (copyBtn) {
          e.preventDefault();
          var code = copyBtn.getAttribute('data-copy-otp') || '';
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              await navigator.clipboard.writeText(code);
            } else {
              var ta = document.createElement('textarea');
              ta.value = code;
              document.body.appendChild(ta);
              ta.select();
              document.execCommand('copy');
              ta.remove();
            }
            copyBtn.textContent = 'Copiado';
            // Desde el flujo de Pagos: cierra chat y reabre Verificar acceso con la clave
            if (finishPaymentsKeyCopy(code)) return;
            setTimeout(function () { copyBtn.textContent = 'Copiar código'; }, 1400);
          } catch (err) {
            alert('No se pudo copiar. Código: ' + code);
          }
          return;
        }
        var openClient = e.target.closest('[data-open-client-chat]');
        if (openClient) {
          e.preventDefault();
          openClientChat(
            openClient.getAttribute('data-open-client-chat'),
            openClient.getAttribute('data-client-name') || 'Cliente'
          );
          return;
        }
        var approve = e.target.closest('[data-pay-approve]');
        var reject = e.target.closest('[data-pay-reject]');
        if (!approve && !reject) return;
        e.preventDefault();
        try {
          if (approve) await approveRequest(approve.getAttribute('data-pay-approve'));
          else await rejectRequest(reject.getAttribute('data-pay-reject'));
        } catch (err) {
          alert(err.message || 'Error al resolver la solicitud');
        }
      });
    }

    var floatBtn = $('teamChatFloat');
    if (floatBtn && !floatBtn.dataset.liveBound) {
      floatBtn.dataset.liveBound = '1';
      floatBtn.addEventListener('click', function () {
        setTimeout(function () {
          var popup = $('teamChatPopup');
          if (!popup || popup.classList.contains('portal-hidden')) return;
          /* No marcar todo leído al abrir: solo refrescar y abrir inbox con unread */
          if (countClientUnread() > 0 && state.activeView !== 'client') {
            openClientsInbox();
            return;
          }
          if (countDmUnreadPeers() > 0 && state.activeView !== 'dm') {
            openPrivadosInbox();
            return;
          }
          if (state.activeView === 'team') markRead('team');
          else if (state.activeView === 'clave') markRead('clave');
          reload();
        }, 50);
      });
    }

    var closeBtn = $('teamChatPopupClose');
    if (closeBtn && !closeBtn.dataset.liveBound) {
      closeBtn.dataset.liveBound = '1';
      closeBtn.addEventListener('click', function () {
        // Si venía del gate de Pagos y cierra sin copiar, recupera Verificar acceso
        if (state.awaitingPaymentsGate) {
          state.awaitingPaymentsGate = false;
          openPaymentsGateWithCode('');
        }
      });
    }

    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || !state.awaitingPaymentsGate) return;
      var popup = $('teamChatPopup');
      if (!popup || popup.classList.contains('portal-hidden')) return;
      state.awaitingPaymentsGate = false;
      openPaymentsGateWithCode('');
    });

    var teamTab = $('chatTeamTab');
    if (teamTab && !teamTab.dataset.liveBound) {
      teamTab.dataset.liveBound = '1';
      teamTab.addEventListener('click', function () {
        openTeamView();
      }, true);
    }

    var privadosTab = $('chatPrivadosTab');
    if (privadosTab && !privadosTab.dataset.liveBound) {
      privadosTab.dataset.liveBound = '1';
      privadosTab.addEventListener('click', function () {
        openPrivadosInbox();
      }, true);
    }

    var clientsTab = $('chatClientsTab');
    if (clientsTab && !clientsTab.dataset.liveBound) {
      clientsTab.dataset.liveBound = '1';
      clientsTab.addEventListener('click', function () {
        openClientsInbox();
      }, true);
    }

    var claveTab = $('chatClaveTab');
    if (claveTab && !claveTab.dataset.liveBound) {
      claveTab.dataset.liveBound = '1';
      claveTab.addEventListener('click', function () {
        openClaveView();
      }, true);
    }

    var inviteClose = $('chatInviteClose');
    if (inviteClose && !inviteClose.dataset.liveBound) {
      inviteClose.dataset.liveBound = '1';
      inviteClose.addEventListener('click', hideInvitePanel);
    }

    /* Delegación: volver / invitar / filas inbox / cuentas */
    var messagesBox = $('teamChatMessages');
    if (messagesBox && !messagesBox.dataset.clientsBound) {
      messagesBox.dataset.clientsBound = '1';
      messagesBox.addEventListener('click', async function (e) {
        var back = e.target.closest('#chatClientsBack');
        if (back) {
          e.preventDefault();
          openClientsInbox();
          return;
        }
        var backP = e.target.closest('#chatPrivadosBack');
        if (backP) {
          e.preventDefault();
          openPrivadosInbox();
          return;
        }
        var inviteBtn = e.target.closest('#chatInviteOpen');
        if (inviteBtn) {
          e.preventDefault();
          try { await openInvitePanel(); } catch (err) { alert(err.message || 'No se pudo abrir invitar'); }
          return;
        }
        var openDm = e.target.closest('[data-open-dm]');
        if (openDm) {
          e.preventDefault();
          openDmChat(
            openDm.getAttribute('data-open-dm'),
            openDm.getAttribute('data-peer-name') || 'Equipo'
          );
          return;
        }
        var editAcc = e.target.closest('[data-edit-account]');
        if (editAcc) {
          e.preventDefault();
          var id = editAcc.getAttribute('data-edit-account');
          var acc = (state.teamAccounts || []).find(function (a) { return a.id === id; });
          if (!acc) return;
          if ($('chatAccountId')) $('chatAccountId').value = acc.id;
          if ($('chatAccountName')) $('chatAccountName').value = acc.name || '';
          if ($('chatAccountEmail')) $('chatAccountEmail').value = acc.email || '';
          if ($('chatAccountRol')) $('chatAccountRol').value = acc.rol || 'hunter';
          if ($('chatAccountPass')) $('chatAccountPass').value = '';
          if ($('chatAccountStatus')) $('chatAccountStatus').textContent = 'Editando · deja contraseña vacía para no cambiarla.';
          return;
        }
        var delAcc = e.target.closest('[data-delete-account]');
        if (delAcc) {
          e.preventDefault();
          var delId = delAcc.getAttribute('data-delete-account');
          if (!delId || !window.confirm('¿Eliminar esta cuenta de equipo?')) return;
          try {
            await teamAccountsApi({ action: 'delete_team', user_id: delId });
            await loadTeamAccounts();
            await loadTeamPeers();
            render();
          } catch (err) {
            alert(err.message || 'No se pudo borrar');
          }
          return;
        }
        var resetAcc = e.target.closest('#chatAccountReset');
        if (resetAcc) {
          e.preventDefault();
          if ($('chatAccountForm')) $('chatAccountForm').reset();
          if ($('chatAccountId')) $('chatAccountId').value = '';
          if ($('chatAccountStatus')) $('chatAccountStatus').textContent = '';
          return;
        }
      });

      messagesBox.addEventListener('submit', async function (e) {
        if (!e.target || e.target.id !== 'chatAccountForm') return;
        e.preventDefault();
        e.stopPropagation();
        var status = $('chatAccountStatus');
        try {
          var payload = {
            action: 'upsert_team',
            user_id: ($('chatAccountId') && $('chatAccountId').value) || '',
            name: ($('chatAccountName') && $('chatAccountName').value) || '',
            email: ($('chatAccountEmail') && $('chatAccountEmail').value) || '',
            rol: ($('chatAccountRol') && $('chatAccountRol').value) || 'hunter',
            password: ($('chatAccountPass') && $('chatAccountPass').value) || ''
          };
          if (status) status.textContent = 'Guardando…';
          await teamAccountsApi(payload);
          if (status) status.textContent = 'Cuenta guardada.';
          if ($('chatAccountForm')) $('chatAccountForm').reset();
          if ($('chatAccountId')) $('chatAccountId').value = '';
          await loadTeamAccounts();
          await loadTeamPeers();
          render();
        } catch (err) {
          if (status) status.textContent = err.message || 'Error al guardar';
        }
      }, true);
    }

    var inviteList = $('chatInviteList');
    if (inviteList && !inviteList.dataset.liveBound) {
      inviteList.dataset.liveBound = '1';
      inviteList.addEventListener('click', async function (e) {
        var btn = e.target.closest('[data-invite-user]');
        if (!btn || btn.disabled) return;
        e.preventDefault();
        try {
          await inviteUser(btn.getAttribute('data-invite-user'));
        } catch (err) {
          alert(err.message || 'No se pudo invitar');
        }
      });
    }

    var clearBtn = $('teamChatClearBtn');
    if (clearBtn && !clearBtn.dataset.liveBound) {
      clearBtn.dataset.liveBound = '1';
      clearBtn.addEventListener('click', async function () {
        try {
          clearBtn.disabled = true;
          closeChatToolsMenu();
          await clearCurrentChat();
        } catch (err) {
          alert(err.message || 'No se pudo borrar el chat');
        } finally {
          clearBtn.disabled = false;
        }
      });
    }
  }

  function consumeOpenClientChatQuery() {
    try {
      var params = new URLSearchParams(location.search || '');
      var id = params.get('openClientChat');
      if (!id) return;
      if (!isAdmin() && !state.clientContacts[id]) {
        /* miembros invitados tras sync; admin siempre */
        if (!canSeeClients()) return;
      }
      var name = params.get('clientName') || 'Cliente';
      rememberClientContact(id, name, new Date().toISOString());
      openClientChat(id, name);
      params.delete('openClientChat');
      params.delete('clientName');
      var next = location.pathname + (params.toString() ? '?' + params.toString() : '') + (location.hash || '');
      history.replaceState({}, '', next);
    } catch (e) {
      console.warn('[TeamChat] openClientChat query', e);
    }
  }

  async function start() {
    bindUi();
    loadClientContacts();
    var ok = await refreshIdentity();
    if (!ok) return;
    syncClientsTabVisibility();
    await reload();
    subscribe();
    consumeOpenClientChatQuery();
  }

  window.BoxiesTeamChat = {
    start: start,
    reload: reload,
    requestPaymentsKey: requestPaymentsKey,
    openClaveView: openClaveView,
    openTeamView: openTeamView,
    openClientsInbox: openClientsInbox,
    openPrivadosInbox: openPrivadosInbox,
    openAccountsView: openAccountsView,
    openAttachmentsVault: openAttachmentsVault,
    openDmMode: openDmMode,
    openClientChat: openClientChat,
    refreshMemberList: injectClaveInMemberList,
    clearCurrentChat: clearCurrentChat,
    finishPaymentsKeyCopy: finishPaymentsKeyCopy,
    verifyOtp: verifyOtp,
    isAdmin: isAdmin,
    markRead: markRead,
    updateBadge: updateBadge
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      setTimeout(start, 400);
    });
  } else {
    setTimeout(start, 400);
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) reload();
  });
})();
