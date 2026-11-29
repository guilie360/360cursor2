/**
 * Panel admin — Showrooms hospedados (ViewRoom en 360preventa.com/{slug}).
 */
(function () {
  var state = { items: [], clients: [], editingId: null, query: '', openId: null };

  function $(id) { return document.getElementById(id); }

  function escapeHtml(v) {
    return String(v || '').replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function getClient() {
    try {
      if (window.PlatformAuth && typeof window.PlatformAuth.getClient === 'function') {
        return window.PlatformAuth.getClient();
      }
    } catch (e) {}
    return null;
  }

  function isAdmin() {
    var rol = '';
    try {
      rol = String(document.body.dataset.panelRole || sessionStorage.getItem('boxiesPanelRole') || '').toLowerCase();
    } catch (e) {}
    return rol === 'admin' || rol === 'super_admin' ||
      !!(window.BoxiesTeamChat && window.BoxiesTeamChat.isAdmin && window.BoxiesTeamChat.isAdmin());
  }

  function slugify(raw) {
    return String(raw || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);
  }

  function publicUrl(slug) {
    var s = String(slug || '').replace(/^\/+/, '');
    return 'https://360preventa.com/' + s;
  }

  function playUrl(slug) {
    var s = String(slug || '').replace(/^\/+|\/+$/g, '');
    return 'https://360preventa.com/' + s + '/tour/';
  }

  function setStatus(msg, isError) {
    var el = $('hostedShowroomStatus');
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('is-error', !!isError);
  }

  async function loadClients() {
    var client = getClient();
    if (!client) throw new Error('Sin sesión');
    var result = await client.rpc('panel_hosted_showroom_client_options');
    if (result.error) throw new Error(result.error.message || 'No se pudieron cargar clientes');
    state.clients = result.data || [];
  }

  function clientLabel(clientId) {
    if (!clientId) return '';
    var hit = (state.clients || []).find(function (c) { return c.id === clientId; });
    if (!hit) return 'Cliente asignado';
    var name = String(hit.name || '').trim();
    var email = String(hit.email || '').trim();
    if (name && email) return name + ' · ' + email;
    return name || email || 'Cliente';
  }

  function clientOptionsHtml(selectedId) {
    var opts = '<option value="">Sin cliente</option>';
    (state.clients || []).forEach(function (c) {
      var id = String(c.id || '');
      var label = escapeHtml(clientLabel(id) || id);
      var sel = selectedId && id === String(selectedId) ? ' selected' : '';
      opts += '<option value="' + escapeHtml(id) + '"' + sel + '>' + label + '</option>';
    });
    return opts;
  }

  async function loadItems() {
    var client = getClient();
    if (!client) throw new Error('Sin sesión');
    var result = await client
      .from('panel_hosted_showrooms')
      .select('id,title,slug,embed_url,kind,published,client_id,updated_at,created_at')
      .order('updated_at', { ascending: false });
    if (result.error) throw new Error(result.error.message || 'No se pudo cargar');
    state.items = result.data || [];
  }

  async function checkSlug(slug, excludeId) {
    var client = getClient();
    if (!client) throw new Error('Sin sesión');
    var result = await client.rpc('panel_hosted_showroom_slug_available', {
      p_slug: slug,
      p_exclude_id: excludeId || null
    });
    if (result.error) throw new Error(result.error.message || 'No se pudo validar el slug');
    return result.data || { available: false, reason: 'error' };
  }

  function reasonLabel(reason) {
    if (reason === 'reserved') return 'Slug reservado por el sistema';
    if (reason === 'hosted') return 'Ya existe otro showroom hospedado con ese slug';
    if (reason === 'boxies') return 'Ese slug ya lo usa un proyecto BOXIES';
    if (reason === 'invalid') return 'Slug inválido (usa letras, números y guiones)';
    return 'Slug no disponible';
  }

  function fillForm(item) {
    state.editingId = item ? item.id : null;
    var title = $('hostedShowroomTitle');
    var slug = $('hostedShowroomSlug');
    var url = $('hostedShowroomUrl');
    var kind = $('hostedShowroomKind');
    var published = $('hostedShowroomPublished');
    var clientSel = $('hostedShowroomClient');
    var formTitle = $('hostedShowroomFormTitle');
    if (formTitle) formTitle.textContent = item ? 'Editar showroom' : 'Nuevo showroom';
    if (title) title.value = item ? (item.title || '') : '';
    if (slug) slug.value = item ? (item.slug || '') : '';
    if (url) {
      var eu = item ? String(item.embed_url || '') : '';
      if (/pending\.invalid|example\.invalid/i.test(eu)) eu = '';
      url.value = eu;
    }
    if (kind) kind.value = item ? (item.kind || 'showroom') : 'showroom';
    if (published) {
      var readyEmbed = !!(item && item.embed_url && /^https?:\/\//i.test(item.embed_url) &&
        !/pending\.invalid|example\.invalid/i.test(item.embed_url));
      published.checked = !!(item && (item.published || (item.kind === 'demo' && readyEmbed)));
    }
    if (clientSel) {
      clientSel.innerHTML = clientOptionsHtml(item && item.client_id ? item.client_id : '');
      clientSel.value = item && item.client_id ? String(item.client_id) : '';
    }
    updatePreview();
    setStatus('');
  }

  function updatePreview() {
    var slug = ($('hostedShowroomSlug') && $('hostedShowroomSlug').value.trim()) || '';
    var preview = $('hostedShowroomPreview');
    if (!preview) return;
    if (!slug) {
      preview.textContent = 'https://360preventa.com/…';
      return;
    }
    preview.textContent = publicUrl(slug);
  }

  function filteredItems() {
    var q = String(state.query || '').trim().toLowerCase();
    var items = state.items || [];
    if (!q) return items;
    return items.filter(function (it) {
      var blob = [
        it.title,
        it.slug,
        it.kind,
        it.embed_url,
        clientLabel(it.client_id)
      ].join(' ').toLowerCase();
      return blob.indexOf(q) !== -1;
    });
  }

  function renderList() {
    var box = $('hostedShowroomList');
    if (!box) return;
    var items = filteredItems();
    if (!(state.items || []).length) {
      box.innerHTML = '<p class="desc">Todavía no hay showrooms hospedados. Crea el primero con un slug limpio.</p>';
      return;
    }
    if (!items.length) {
      box.innerHTML = '<p class="desc">Ningún showroom coincide con la búsqueda.</p>';
      return;
    }
    box.innerHTML = items.map(function (it) {
      var link = publicUrl(it.slug);
      var tour = playUrl(it.slug);
      var open = state.openId && String(state.openId) === String(it.id);
      var missingUrl = /pending\.invalid|example\.invalid/i.test(String(it.embed_url || ''));
      return (
        '<details class="hosted-showroom-card' + (it.published ? ' is-on' : '') + '"' +
          ' data-hosted-id="' + escapeHtml(it.id) + '"' +
          (open ? ' open' : '') + '>' +
          '<summary class="hosted-showroom-card__summary">' +
            '<span class="hosted-showroom-card__name">' + escapeHtml(it.title || 'Sin título') + '</span>' +
            '<span class="hosted-showroom-card__chev" aria-hidden="true"></span>' +
          '</summary>' +
          '<div class="hosted-showroom-card__body">' +
            '<small>' +
              escapeHtml(it.kind || 'showroom') +
              (it.published ? ' · publicado' : ' · borrador') +
              (missingUrl ? ' · falta URL ViewRoom' : ' · URL ok') +
              (it.client_id
                ? (' · cliente: ' + escapeHtml(clientLabel(it.client_id)))
                : ' · sin cliente') +
            '</small>' +
            '<p class="hosted-showroom-card__links">' +
              '<a href="' + escapeHtml(link) + '" target="_blank" rel="noopener">' + escapeHtml(link) + '</a><br>' +
              '<a href="' + escapeHtml(tour) + '" target="_blank" rel="noopener">' + escapeHtml(tour) + '</a>' +
            '</p>' +
            '<div class="hosted-showroom-card__actions">' +
              '<button type="button" class="btn" data-hosted-copy="' + escapeHtml(link) + '">Copiar</button>' +
              '<button type="button" class="btn" data-hosted-edit="' + escapeHtml(it.id) + '">Editar</button>' +
              '<button type="button" class="btn" data-hosted-delete="' + escapeHtml(it.id) + '">Borrar</button>' +
            '</div>' +
          '</div>' +
        '</details>'
      );
    }).join('');
  }

  async function saveForm(e) {
    if (e) e.preventDefault();
    var client = getClient();
    if (!client) {
      setStatus('Sin sesión admin', true);
      return;
    }
    var title = ($('hostedShowroomTitle') && $('hostedShowroomTitle').value.trim()) || '';
    var slug = slugify(($('hostedShowroomSlug') && $('hostedShowroomSlug').value) || '');
    var embedUrl = ($('hostedShowroomUrl') && $('hostedShowroomUrl').value.trim()) || '';
    var kind = ($('hostedShowroomKind') && $('hostedShowroomKind').value) || 'showroom';
    var published = !!($('hostedShowroomPublished') && $('hostedShowroomPublished').checked);
    var clientId = ($('hostedShowroomClient') && $('hostedShowroomClient').value) || '';
    clientId = String(clientId || '').trim() || null;
    if ($('hostedShowroomSlug')) $('hostedShowroomSlug').value = slug;
    updatePreview();

    if (!title) {
      setStatus('Pon un nombre de proyecto', true);
      return;
    }
    if (!slug) {
      setStatus('Pon un slug válido', true);
      return;
    }
    if (!/^https?:\/\//i.test(embedUrl) || /pending\.invalid|example\.invalid/i.test(embedUrl)) {
      setStatus('Pon la URL real de ViewRoom (https://….viewroom3d.com/…)', true);
      return;
    }

    /* Demos de landing: al guardar un link real se publican solos (si no, la web dice Próximamente). */
    if (kind === 'demo') {
      published = true;
      if ($('hostedShowroomPublished')) $('hostedShowroomPublished').checked = true;
    }

    try {
      setStatus('Validando slug…');
      var avail = await checkSlug(slug, state.editingId);
      if (!avail.available) {
        setStatus(reasonLabel(avail.reason), true);
        return;
      }

      var session = await client.auth.getSession();
      var uid = session && session.data && session.data.session && session.data.session.user &&
        session.data.session.user.id;
      var payload = {
        title: title,
        slug: slug,
        embed_url: embedUrl,
        kind: kind === 'demo' ? 'demo' : 'showroom',
        published: published,
        client_id: clientId
      };

      setStatus('Guardando…');
      var result;
      if (state.editingId) {
        result = await client
          .from('panel_hosted_showrooms')
          .update(payload)
          .eq('id', state.editingId)
          .select('*')
          .single();
      } else {
        payload.created_by = uid || null;
        result = await client
          .from('panel_hosted_showrooms')
          .insert(payload)
          .select('*')
          .single();
      }
      if (result.error) throw new Error(result.error.message || 'No se pudo guardar');
      await loadItems();
      renderList();
      fillForm(null);
      setStatus('Guardado. Link: ' + publicUrl(slug));
    } catch (err) {
      setStatus(err.message || 'Error al guardar', true);
    }
  }

  async function removeItem(id) {
    if (!id) return;
    if (!window.confirm('¿Borrar este showroom hospedado? El slug quedará libre.')) return;
    var client = getClient();
    if (!client) return;
    try {
      var result = await client.from('panel_hosted_showrooms').delete().eq('id', id);
      if (result.error) throw new Error(result.error.message || 'No se pudo borrar');
      if (state.editingId === id) fillForm(null);
      await loadItems();
      renderList();
      setStatus('Eliminado');
    } catch (err) {
      setStatus(err.message || 'Error al borrar', true);
    }
  }

  function bind(root) {
    if (!root || root.dataset.hostedBound === '1') return;
    root.dataset.hostedBound = '1';
    var form = $('hostedShowroomForm');
    if (form) form.addEventListener('submit', saveForm);
    var slug = $('hostedShowroomSlug');
    if (slug) {
      slug.addEventListener('input', function () {
        slug.value = slugify(slug.value);
        updatePreview();
      });
      slug.addEventListener('blur', async function () {
        var s = slugify(slug.value);
        slug.value = s;
        updatePreview();
        if (!s) return;
        try {
          var avail = await checkSlug(s, state.editingId);
          if (!avail.available) setStatus(reasonLabel(avail.reason), true);
          else setStatus('Slug disponible');
        } catch (e) {}
      });
    }
    var title = $('hostedShowroomTitle');
    if (title) {
      title.addEventListener('blur', function () {
        if (slug && !slug.value.trim() && title.value.trim()) {
          slug.value = slugify(title.value);
          updatePreview();
        }
      });
    }
    var reset = $('hostedShowroomReset');
    if (reset) reset.addEventListener('click', function () { fillForm(null); });
    var search = $('hostedShowroomSearch');
    if (search) {
      search.addEventListener('input', function () {
        state.query = search.value || '';
        renderList();
      });
    }
    var list = $('hostedShowroomList');
    if (list) {
      list.addEventListener('toggle', function (e) {
        var card = e.target.closest('details.hosted-showroom-card');
        if (!card || e.target !== card) return;
        state.openId = card.open ? card.getAttribute('data-hosted-id') : null;
        if (card.open) {
          Array.prototype.forEach.call(list.querySelectorAll('details.hosted-showroom-card[open]'), function (other) {
            if (other !== card) other.open = false;
          });
        }
      }, true);
      list.addEventListener('click', async function (e) {
        var copy = e.target.closest('[data-hosted-copy]');
        if (copy) {
          e.preventDefault();
          e.stopPropagation();
          var link = copy.getAttribute('data-hosted-copy') || '';
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              await navigator.clipboard.writeText(link);
            }
            setStatus('Link copiado');
          } catch (err) {
            setStatus(link);
          }
          return;
        }
        var edit = e.target.closest('[data-hosted-edit]');
        if (edit) {
          e.preventDefault();
          e.stopPropagation();
          var id = edit.getAttribute('data-hosted-edit');
          var item = (state.items || []).find(function (x) { return x.id === id; });
          if (item) fillForm(item);
          return;
        }
        var del = e.target.closest('[data-hosted-delete]');
        if (del) {
          e.preventDefault();
          e.stopPropagation();
          await removeItem(del.getAttribute('data-hosted-delete'));
        }
      });
    }
  }

  function mount(root) {
    if (!root) return;
    if (!isAdmin()) {
      root.innerHTML = '<p class="desc">Solo admin puede gestionar showrooms hospedados.</p>';
      return;
    }
    root.innerHTML =
      '<div class="hosted-showrooms">' +
        '<p class="desc">Demos landing: edita <b>apartamento</b>, <b>estudio</b> o <b>coliving</b>, pega la URL ViewRoom y Guarda — se publican solos y aparece EXPLORAR. Showrooms de cliente: mismo formulario; puedes asignar cliente para Mi perfil.</p>' +
        '<form id="hostedShowroomForm" class="hosted-showroom-form" autocomplete="off">' +
          '<h3 id="hostedShowroomFormTitle">Nuevo showroom</h3>' +
          '<div class="field"><label for="hostedShowroomTitle">Nombre del proyecto</label>' +
            '<input id="hostedShowroomTitle" required maxlength="160" placeholder="Proyecto 1"></div>' +
          '<div class="field"><label for="hostedShowroomSlug">Slug (URL)</label>' +
            '<input id="hostedShowroomSlug" required maxlength="64" placeholder="proyecto1" pattern="[a-z0-9]+(?:-[a-z0-9]+)*">' +
            '<small id="hostedShowroomPreview" class="muted">https://360preventa.com/…</small></div>' +
          '<div class="field"><label for="hostedShowroomUrl">URL ViewRoom</label>' +
            '<input id="hostedShowroomUrl" type="text" inputmode="url" required maxlength="2000" placeholder="https://….viewroom3d.com/…"></div>' +
          '<div class="field"><label for="hostedShowroomClient">Cliente (Mi perfil)</label>' +
            '<select id="hostedShowroomClient">' +
              '<option value="">Sin cliente</option>' +
            '</select>' +
            '<small class="muted">Puedes cambiarlo o quitarlo cuando quieras.</small></div>' +
          '<div class="field"><label for="hostedShowroomKind">Tipo</label>' +
            '<select id="hostedShowroomKind">' +
              '<option value="showroom">Showroom</option>' +
              '<option value="demo">Demo</option>' +
            '</select></div>' +
          '<label class="choice"><input type="checkbox" id="hostedShowroomPublished"><span>Publicado</span></label>' +
          '<small class="muted">En demos, al guardar un link real se marca solo.</small>' +
          '<div class="actions summary-actions">' +
            '<button class="btn primary" type="submit">Guardar</button>' +
            '<button class="btn" type="button" id="hostedShowroomReset">Nuevo</button>' +
          '</div>' +
          '<p class="desc" id="hostedShowroomStatus" aria-live="polite"></p>' +
        '</form>' +
        '<div class="hosted-showroom-toolbar">' +
          '<label class="hosted-showroom-search" for="hostedShowroomSearch">' +
            '<span class="sr-only">Buscar showrooms</span>' +
            '<input id="hostedShowroomSearch" type="search" placeholder="Buscar showroom…" autocomplete="off">' +
          '</label>' +
        '</div>' +
        '<div id="hostedShowroomList" class="hosted-showroom-list"></div>' +
      '</div>';
    bind(root);
    fillForm(null);
    Promise.all([loadClients(), loadItems()])
      .then(function () {
        fillForm(null);
        renderList();
      })
      .catch(function (err) {
        setStatus(err.message || 'No se pudo cargar', true);
      });
  }

  function unlockCard() {
    var card = document.querySelector('[data-page="showrooms"]');
    if (!card) return;
    if (isAdmin()) {
      card.classList.remove('portal-card--locked', 'portal-card--secondary');
      card.classList.add('portal-card--primary');
      card.removeAttribute('data-portal-locked');
      card.removeAttribute('aria-disabled');
      var badge = card.querySelector('.portal-lock-badge');
      if (badge) badge.remove();
    }
  }

  window.PanelHostedShowrooms = {
    mount: mount,
    unlockForAdmin: unlockCard
  };

  /* Only watch body role/class — never subtree. Observing every class change
   * in the document froze the panel after this module shipped. */
  function scheduleUnlock() {
    try { unlockCard(); } catch (eUnlock) {}
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scheduleUnlock);
  } else {
    scheduleUnlock();
  }
  try {
    var mo = new MutationObserver(scheduleUnlock);
    mo.observe(document.body, { attributes: true, attributeFilter: ['data-panel-role', 'class'] });
  } catch (eMo) {
    scheduleUnlock();
  }
})();
