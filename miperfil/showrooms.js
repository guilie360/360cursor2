/**
 * Mi perfil — Mis showrooms: pedidos (URL/Drive) + hosted asignados al cliente.
 */
(function () {
  var state = { pedidos: [], hosted: [] };

  function $(id) { return document.getElementById(id); }

  function escapeHtml(v) {
    return String(v || '').replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function client() {
    try {
      if (window.PlatformAuth && typeof PlatformAuth.createClient === 'function') {
        return PlatformAuth.createClient({ remember: true });
      }
    } catch (e) {}
    if (window.supabase && SUPABASE_URL && SUPABASE_ANON_KEY) {
      return window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    }
    throw new Error('No se pudo conectar.');
  }

  function publicHostedUrl(slug) {
    var s = String(slug || '').replace(/^\/+|\/+$/g, '');
    if (!s) return '';
    return 'https://360preventa.com/' + s;
  }

  function showroomCards() {
    var cards = [];

    (state.hosted || []).forEach(function (h) {
      var url = publicHostedUrl(h.slug);
      if (!url) return;
      cards.push({
        key: 'hosted:' + h.id,
        label: h.title || 'Showroom',
        url: url,
        thumb: '',
        hint: 'Abrir showroom'
      });
    });

    (state.pedidos || []).forEach(function (p) {
      var url = String(p.showroom_url || '').trim();
      if (!url) return;
      cards.push({
        key: 'pedido:' + p.id,
        label: p.proyecto_label || 'Showroom',
        url: url,
        thumb: String(p.showroom_thumb_url || '').trim(),
        hint: 'Abrir showroom'
      });
    });

    return cards;
  }

  function render() {
    var root = $('showroomsRoot');
    if (!root) return;
    var pedidos = state.pedidos || [];
    var cards = showroomCards();
    var withDrive = pedidos.filter(function (p) {
      return String(p.drive_folder_url || '').trim();
    });

    var showHtml = cards.length
      ? ('<div class="showroom-thumbs">' +
        cards.map(function (c) {
          var cover = c.thumb
            ? ('<img src="' + escapeHtml(c.thumb) + '" alt="" loading="lazy">')
            : '<span class="showroom-thumb-fallback" aria-hidden="true"></span>';
          return (
            '<a class="showroom-thumb-card" href="' + escapeHtml(c.url) + '" target="_blank" rel="noopener">' +
              '<span class="showroom-thumb-media">' + cover + '</span>' +
              '<span class="showroom-thumb-meta">' +
                '<strong>' + escapeHtml(c.label) + '</strong>' +
                '<small>' + escapeHtml(c.hint) + '</small>' +
              '</span>' +
            '</a>'
          );
        }).join('') +
        '</div>')
      : (
        '<article class="doc-card is-pending">' +
          '<div class="doc-card-top"><span class="doc-kind">Showrooms</span><span class="doc-status">Pendiente</span></div>' +
          '<h3>Aún no hay showrooms</h3>' +
          '<p class="desc">Cuando el equipo publique el enlace y la miniatura, aparecerán aquí.</p>' +
        '</article>'
      );

    var driveHtml = withDrive.length
      ? ('<div class="showroom-files">' +
        withDrive.map(function (p) {
          var label = p.proyecto_label || 'Proyecto';
          var url = String(p.drive_folder_url || '').trim();
          return (
            '<a class="showroom-file-card" href="' + escapeHtml(url) + '" target="_blank" rel="noopener">' +
              '<span class="showroom-file-icon" aria-hidden="true">' +
                '<svg viewBox="0 0 24 24"><path d="M3 8h6l2 2h10v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8z"/><path d="M3 8V6a1 1 0 0 1 1-1h5l2 2"/></svg>' +
              '</span>' +
              '<span class="showroom-file-meta">' +
                '<strong>' + escapeHtml(label) + '</strong>' +
                '<small>Abrir carpeta Drive</small>' +
              '</span>' +
            '</a>'
          );
        }).join('') +
        '</div>')
      : (
        '<article class="doc-card is-pending">' +
          '<div class="doc-card-top"><span class="doc-kind">Archivos</span><span class="doc-status">Pendiente</span></div>' +
          '<h3>Sin carpeta Drive</h3>' +
          '<p class="desc">El equipo añadirá el enlace de archivos de tu proyecto.</p>' +
        '</article>'
      );

    root.innerHTML =
      '<div class="showroom-block">' +
        '<div class="eyebrow">Showrooms</div>' +
        showHtml +
      '</div>' +
      '<div class="showroom-block">' +
        '<div class="eyebrow">Archivos</div>' +
        driveHtml +
      '</div>';
  }

  async function load() {
    var root = $('showroomsRoot');
    if (root) root.innerHTML = '<p class="desc">Cargando showrooms…</p>';
    try {
      var sb = client();
      var session = await sb.auth.getSession();
      var user = session && session.data && session.data.session && session.data.session.user;
      if (!user) throw new Error('Sesión expirada.');
      var email = String(user.email || '').toLowerCase();
      var pedidosRes = await sb
        .from('panel_pedidos')
        .select('id,proyecto_label,showroom_url,showroom_thumb_url,drive_folder_url,status,created_at')
        .eq('customer_email', email)
        .order('created_at', { ascending: false })
        .limit(20);
      if (pedidosRes.error) throw new Error(pedidosRes.error.message || 'No se pudieron cargar');

      var hostedRes = await sb
        .from('panel_hosted_showrooms')
        .select('id,title,slug,kind,updated_at')
        .eq('client_id', user.id)
        .eq('published', true)
        .order('updated_at', { ascending: false })
        .limit(40);
      if (hostedRes.error) throw new Error(hostedRes.error.message || 'No se pudieron cargar showrooms');

      state.pedidos = pedidosRes.data || [];
      state.hosted = hostedRes.data || [];
      render();
    } catch (err) {
      if (root) {
        root.innerHTML = '<p class="desc miperfil-error">' + escapeHtml(err.message || 'Error') + '</p>';
      }
    }
  }

  window.BoxiesMiPerfilShowrooms = {
    bind: function () {},
    load: load
  };
})();
