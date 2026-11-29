try{if(typeof BootDebug!=='undefined')BootDebug.log('ENTER file-eval js/supabase-client.js');}catch(_e){}
/* Public site — read-only Supabase REST client (no auth session) */
/* getProjectSlugFromUrl: defined in js/shared/config.js */

function supabaseFetch(path) {
  console.log('[BOOT] supabaseFetch START');
  if (typeof BootDebug !== 'undefined') {
    BootDebug.log('supabaseFetch', path.slice(0, 120) + (path.length > 120 ? '…' : ''));
  }
  if (typeof SUPABASE_URL === 'undefined' || typeof SUPABASE_ANON_KEY === 'undefined') {
    console.log('[BOOT] supabaseFetch ERROR');
    console.log('[BOOT] supabaseFetch END');
    return Promise.reject(new Error('SUPABASE_URL / SUPABASE_ANON_KEY no definidos'));
  }

  var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  var timedOut = false;
  var timer = setTimeout(function () {
    timedOut = true;
    if (controller) controller.abort();
  }, 15000);

  var fetchOpts = {
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
      Accept: 'application/json'
    }
  };
  if (controller) fetchOpts.signal = controller.signal;

  return fetch(SUPABASE_URL + path, fetchOpts)
    .then(function (response) {
      clearTimeout(timer);
      console.log('[BOOT] supabaseFetch RESPONSE');
      if (typeof BootDebug !== 'undefined') BootDebug.log('supabaseFetch status', response.status);
      if (!response.ok) throw new Error('Supabase request failed: ' + response.status);
      return response.json();
    })
    .then(function (data) {
      console.log('[BOOT] supabaseFetch END');
      return data;
    })
    .catch(function (err) {
      clearTimeout(timer);
      console.log('[BOOT] supabaseFetch ERROR');
      console.log('[BOOT] supabaseFetch END');
      if (timedOut || (err && err.name === 'AbortError')) {
        throw new Error('Supabase request timeout');
      }
      throw err;
    });
}

/**
 * Apply Open Graph / document meta from proyecto_config for public slug pages.
 * Crawlers (WhatsApp) still need og-preview.php; this keeps in-browser meta aligned.
 */
function applyPublicShareMeta(project) {
  project = project || {};
  var cfg = project.proyecto_config;
  if (Array.isArray(cfg)) cfg = cfg[0] || {};
  cfg = cfg || {};

  var title = String(
    cfg.page_title || cfg.og_title || project.nombre || project.slug || '360Preventa'
  ).trim();
  var description = String(cfg.og_description || project.descripcion || '').trim();
  var image = String(cfg.og_image || '').trim();
  var url = '';
  try {
    url = window.location.origin + '/' + encodeURIComponent(String(project.slug || '').trim());
  } catch (_eUrl) {
    url = '';
  }

  function upsertMeta(attr, key, content) {
    if (!content) return;
    var sel = 'meta[' + attr + '="' + key + '"]';
    var el = document.head.querySelector(sel);
    if (!el) {
      el = document.createElement('meta');
      el.setAttribute(attr, key);
      document.head.appendChild(el);
    }
    el.setAttribute('content', content);
  }

  function applyFavicon(href) {
    if (!href) return;
    var absolute = String(href).trim();
    if (!absolute) return;
    if (absolute.indexOf('http') !== 0 && absolute.indexOf('//') !== 0) {
      try {
        absolute = new URL(absolute, window.location.origin).href;
      } catch (_eAbs) {}
    }
    if (absolute.indexOf('?') < 0) absolute += '?v=ws7300';

    var stale = document.head.querySelectorAll(
      'link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]'
    );
    Array.prototype.forEach.call(stale, function (node) {
      if (node && node.parentNode) node.parentNode.removeChild(node);
    });

    function addLink(rel, sizes) {
      var link = document.createElement('link');
      link.rel = rel;
      if (/\.svg(\?|$)/i.test(absolute)) link.type = 'image/svg+xml';
      else if (/\.jpe?g(\?|$)/i.test(absolute)) link.type = 'image/jpeg';
      else if (/\.webp(\?|$)/i.test(absolute)) link.type = 'image/webp';
      else if (/\.ico(\?|$)/i.test(absolute)) link.type = 'image/x-icon';
      else link.type = 'image/png';
      if (sizes) link.setAttribute('sizes', sizes);
      link.href = absolute;
      document.head.appendChild(link);
    }

    addLink('icon', '32x32');
    addLink('icon', '192x192');
    addLink('apple-touch-icon', '180x180');
  }

  if (title) {
    document.title = title;
    upsertMeta('property', 'og:title', title);
    upsertMeta('name', 'twitter:title', title);
  }
  if (description) {
    upsertMeta('name', 'description', description);
    upsertMeta('property', 'og:description', description);
    upsertMeta('name', 'twitter:description', description);
  }
  if (image) {
    upsertMeta('property', 'og:image', image);
    upsertMeta('property', 'og:image:secure_url', image);
    upsertMeta('name', 'twitter:image', image);
    upsertMeta('name', 'twitter:card', 'summary_large_image');
  }
  if (url) {
    upsertMeta('property', 'og:url', url);
  }
  upsertMeta('property', 'og:type', 'website');
  upsertMeta('property', 'og:site_name', '360Preventa');

  var favicon = String(cfg.favicon_url || cfg.logo_url || '').trim();
  var slug = String(project.slug || '').toLowerCase();
  var pid = String(project.id || '').toLowerCase();
  if (slug === 'miralago-propuesta' || pid === '9b804c82-58a4-4f22-a921-ebf215bb7285') {
    title = 'M I R A L A G O';
    document.title = title;
    upsertMeta('property', 'og:title', title);
    upsertMeta('name', 'twitter:title', title);
    try {
      var br = cfg.hero_quotation && cfg.hero_quotation.branding;
      var heroLogo = br && br.logo && (br.logo.uploadedUrl || br.logo.previewUrl);
      if (!favicon && heroLogo) favicon = String(heroLogo).trim();
    } catch (eMl) { /* keep favicon */ }
  }
  if (!favicon && (slug === 'taroa' || slug === 'taroa-propuesta' || slug.indexOf('taroa') === 0)) {
    favicon = '/assets/taroa/favicon.png';
  }
  applyFavicon(favicon);
}

/**
 * Keep the public /{slug} address bar; paint Quotation Runtime full-viewport.
 * Runtime still loads by projectId internally (iframe) — visitor never sees that URL.
 */
function handoffQuotationPublicExperience(project) {
  project = project || {};
  var id = String(project.id || '').trim();
  if (!id) {
    return Promise.reject(new Error('Cotización sin projectId'));
  }

  try {
    var hq = project.proyecto_config && (
      Array.isArray(project.proyecto_config)
        ? project.proyecto_config[0]
        : project.proyecto_config
    );
    var hero = hq && hq.hero_quotation ? hq.hero_quotation : null;
    console.groupCollapsed('[QE-AUDIT V7.2.27] G.public-slug-handoff');
    console.log({
      projectId: id,
      slug: project.slug || null,
      source: 'fetchPublishedProject → handoffQuotationPublicExperience → iframe /quotation/?projectId=',
      experience_type: project.experience_type || null,
      hero_quotation_canvas: hero && hero.canvas ? hero.canvas : null,
      timestamp: new Date().toISOString()
    });
    console.log('[QE-AUDIT] hero_quotation.canvas JSON ↓');
    console.log(JSON.stringify(hero && hero.canvas ? hero.canvas : null, null, 2));
    console.groupEnd();
  } catch (eAudH) {}

  var runtimeSrc;
  try {
    var handoffParams = new URLSearchParams(window.location.search || '');
    var u = new URL('/quotation/', window.location.origin);
    u.searchParams.set('projectId', id);
    u.searchParams.set('experience_type', 'quotation');
    u.searchParams.set('build', 'ws7981');
    if (handoffParams.get('live') === '1' || handoffParams.get('live') === 'true') {
      u.searchParams.set('live', '1');
    }
    if (handoffParams.get('preview') === '1' || handoffParams.get('preview') === 'true') {
      u.searchParams.set('preview', '1');
    }
    runtimeSrc = u.href;
  } catch (e) {
    runtimeSrc = '/quotation/?projectId=' + encodeURIComponent(id) +
      '&experience_type=quotation&build=ws7981';
    try {
      var hp = new URLSearchParams(window.location.search || '');
      if (hp.get('live') === '1' || hp.get('live') === 'true') {
        runtimeSrc += '&live=1';
      }
      if (hp.get('preview') === '1' || hp.get('preview') === 'true') {
        runtimeSrc += '&preview=1';
      }
    } catch (eHp) { /* ignore */ }
  }

  try {
    document.title = String(
      (String(project.slug || '').toLowerCase() === 'miralago-propuesta' ||
        String(project.id || '').toLowerCase() === '9b804c82-58a4-4f22-a921-ebf215bb7285')
        ? 'M I R A L A G O'
        : (
      (project.proyecto_config && (
        Array.isArray(project.proyecto_config)
          ? (project.proyecto_config[0] && project.proyecto_config[0].page_title)
          : project.proyecto_config.page_title
      )) ||
      project.nombre ||
      project.slug ||
      'Cotización'
        )
    ).trim();
    try {
      applyPublicShareMeta(project);
    } catch (_eShare) {}
  } catch (eTitle) {}

  try {
    document.documentElement.classList.remove('slug-boot-pending');
    document.documentElement.classList.add('qr-public-handoff');
    document.documentElement.style.background = '#000';
    document.documentElement.style.height = '100%';
    document.body.className = 'qr-host qr-public-handoff-body';
    var shellCss =
      'margin:0;padding:0;overflow:hidden;background:#000;width:100%;height:100%;min-height:100vh;';
    document.body.style.cssText = shellCss;
    while (document.body.firstChild) {
      document.body.removeChild(document.body.firstChild);
    }
    document.body.style.cssText = shellCss;
    var frame = document.createElement('iframe');
    frame.className = 'qr-public-handoff-frame';
    frame.title = (String(project.slug || '').toLowerCase() === 'miralago-propuesta' ||
      String(project.id || '').toLowerCase() === '9b804c82-58a4-4f22-a921-ebf215bb7285')
      ? 'M I R A L A G O'
      : (project.nombre || 'Cotización');
    frame.setAttribute('allow', 'fullscreen; autoplay; encrypted-media');
    frame.style.cssText =
      'position:fixed;top:0;right:0;bottom:0;left:0;width:100%;height:100%;' +
      'border:0;margin:0;padding:0;background:#000;z-index:2147483000;display:block;';
    frame.src = runtimeSrc;
    document.body.appendChild(frame);
    try { applyPublicShareMeta(project); } catch (_eFav) {}
  } catch (eMount) {
    console.error('[handoffQuotationPublicExperience]', eMount);
    return Promise.reject(eMount);
  }

  /* Never resolve — showroom boot must not continue after handoff. */
  return new Promise(function () {});
}

function hostedEmbedReady(url) {
  var u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) return false;
  if (/pending\.invalid|example\.invalid|localhost\/pending/i.test(u)) return false;
  return true;
}

function handoffHostedShowroomGate(row) {
  /* Heavy BOXIES index steals CPU from ViewRoom — jump to a thin host shell. */
  if (!window.__SHOWROOM_HOST_SHELL__) {
    try {
      sessionStorage.setItem(
        'boxiesHostedShowroom',
        JSON.stringify({
          id: row && row.id,
          title: row && row.title,
          slug: row && row.slug,
          embed_url: row && row.embed_url,
          kind: row && row.kind,
          published: row && row.published
        })
      );
    } catch (_eCache) {}
    var jumpSlug = encodeURIComponent(String((row && row.slug) || '').trim());
    try {
      window.location.replace('/showroom-host.html?slug=' + jumpSlug);
    } catch (_eJump) {
      window.location.href = '/showroom-host.html?slug=' + jumpSlug;
    }
    return new Promise(function () {});
  }

  var title = String((row && row.title) || 'Showroom').trim() || 'Showroom';
  var embedUrl = String((row && row.embed_url) || '').trim();
  var kind = String((row && row.kind) || 'showroom').toLowerCase();
  var isDemo = kind === 'demo';
  var published = row && row.published !== false && row.published !== 'false';
  var tourReady = !!(published && hostedEmbedReady(embedUrl));
  var moChrome = null;
  try {
    window.__boxiesHostedShowroomGate = true;
  } catch (_eFlag) {}
  try {
    if (typeof OAuthApi !== 'undefined' && typeof OAuthApi.clearReturnState === 'function') {
      OAuthApi.clearReturnState();
    }
  } catch (_eOauth) {}
  try {
    document.title = title;
  } catch (eTitle) {}
  try {
    document.documentElement.classList.remove('slug-boot-pending');
    document.documentElement.classList.add('hosted-showroom-gate');
    document.documentElement.style.background = '#050505';
    document.body.className = 'hosted-showroom-gate-body';
    document.body.style.cssText =
      'margin:0;padding:0;min-height:100vh;background:#050505;color:#f2f2f2;' +
      'font-family:Manrope,Arial,sans-serif;overflow:hidden';
    while (document.body.firstChild) document.body.removeChild(document.body.firstChild);

    var style = document.createElement('style');
    style.textContent =
      '@import url("https://fonts.googleapis.com/css2?family=Italiana&family=Manrope:wght@400;500;600;700&display=swap");' +
      'html.hosted-showroom-gate .global-fullscreen-btn,' +
      'html.hosted-showroom-gate .fullscreen-toggle,' +
      'html.hosted-showroom-gate .menu-toggle,' +
      'html.hosted-showroom-gate .menu-overlay,' +
      'html.hosted-showroom-gate .menu-panel,' +
      'html.hosted-showroom-gate .global-menu-tools,' +
      'html.hosted-showroom-gate .global-action-stack,' +
      'html.hosted-showroom-gate #globalFullscreenBtn,' +
      'html.hosted-showroom-gate [data-nav-fullscreen]{' +
      'display:none!important;visibility:hidden!important;opacity:0!important;pointer-events:none!important}' +
      '.hsg-root{position:fixed;inset:0;z-index:1;display:flex;align-items:center;justify-content:center;' +
      'overflow:hidden;background:radial-gradient(ellipse at 50% 42%,rgba(255,255,255,.055),transparent 48%),#0b0b0b}' +
      '.hsg-root::before{content:"";position:absolute;inset:0;' +
      'background:linear-gradient(115deg,rgba(0,0,0,.68),transparent 55%,rgba(0,0,0,.4));pointer-events:none}' +
      '.hsg-inner{position:relative;z-index:1;width:min(1100px,84vw);text-align:center;padding:30px;' +
      'display:flex;flex-direction:column;align-items:center}' +
      '.hsg-eyebrow{margin:0 0 28px;color:rgba(190,174,151,.95);font:500 10px/1 Manrope,Arial,sans-serif;' +
      'letter-spacing:4px;text-transform:uppercase}' +
      '.hsg-title{margin:0;font:400 clamp(52px,9vw,112px)/1.02 Italiana,Georgia,serif;color:#f5f2ec;' +
      'letter-spacing:.01em}' +
      '.hsg-soon{margin:clamp(28px,5vw,44px) 0 0;color:rgba(245,242,236,.55);font:500 13px/1.45 Manrope,Arial,sans-serif}' +
      '.hsg-explore{appearance:none;-webkit-appearance:none;margin-top:clamp(36px,6vw,56px);' +
      'min-width:150px;display:inline-flex;align-items:center;justify-content:center;' +
      'padding:16px 21px;border:1px solid rgba(190,174,151,.55);background:rgba(10,10,10,.45);' +
      'color:#f5f2ec;border-radius:13px;font:500 10px/1 Manrope,Arial,sans-serif;' +
      'letter-spacing:2.5px;text-transform:uppercase;cursor:pointer;' +
      'transition:background .25s,border-color .25s,color .25s}' +
      '.hsg-back{position:absolute;z-index:2;left:clamp(22px,4vw,48px);bottom:clamp(22px,4vw,48px);' +
      'width:52px;height:52px;display:grid;place-items:center;border:1px solid rgba(190,174,151,.35);' +
      'background:rgba(10,10,10,.35);color:#f5f2ec;border-radius:13px;cursor:pointer;' +
      'transition:background .25s,border-color .25s,transform .25s}' +
      '.hsg-back svg{width:21px;height:21px;fill:none;stroke:currentColor;stroke-width:1.4;' +
      'stroke-linecap:round;stroke-linejoin:round}' +
      '@media(hover:hover){.hsg-explore:hover{background:#fff;color:#111;border-color:#fff}' +
      '.hsg-back:hover{background:rgba(255,255,255,.08);border-color:#fff;transform:translateX(-3px)}}' +
      '@media(max-width:600px){.hsg-inner{width:92vw;padding:20px}' +
      '.hsg-title{font-size:clamp(44px,12vw,72px)}.hsg-eyebrow{font-size:9px;letter-spacing:3px}' +
      '.hsg-explore{min-width:132px;padding:15px 17px;margin-top:32px}' +
      '.hsg-back{width:48px;height:48px;left:20px;bottom:20px}}' +
      '.hsg-loader{position:fixed;inset:0;display:none;align-items:center;justify-content:center;' +
      'flex-direction:column;gap:18px;background:#050505;z-index:6}' +
      '.hsg-loader.is-on{display:flex}' +
      '.hsg-spinner{width:42px;height:42px;border-radius:50%;border:2px solid rgba(255,255,255,.15);' +
      'border-top-color:#fff;animation:hsgspin .8s linear infinite}' +
      '@keyframes hsgspin{to{transform:rotate(360deg)}}' +
      '.hsg-loader p{margin:0;color:rgba(255,255,255,.55);font:500 13px/1.4 Manrope,Arial,sans-serif}' +
      /* Keep iframe fully painted under the loader (no opacity:0) so ViewRoom is not throttled. */
      '.hsg-stage{position:fixed;inset:0;display:none;background:#000;z-index:4;' +
      'contain:strict;isolation:isolate}' +
      '.hsg-stage.is-on{display:block}' +
      '.hsg-stage.is-live{z-index:5}' +
      '.hsg-stage iframe{position:absolute;inset:0;width:100%;height:100%;border:0;background:#000;' +
      'display:block}' +
      '.hsg-fallback{display:none;position:absolute;z-index:3;left:50%;bottom:110px;transform:translateX(-50%);' +
      'text-align:center;width:min(420px,90vw)}' +
      '.hsg-fallback.is-on{display:block}' +
      '.hsg-fallback a{color:#fff;font:600 13px Manrope,Arial,sans-serif}';
    document.head.appendChild(style);

    var root = document.createElement('div');
    root.className = 'hsg-root';
    root.innerHTML =
      '<div class="hsg-inner">' +
        '<p class="hsg-eyebrow">' + (isDemo ? '360PREVENTA · SHOWROOM VIRTUAL' : 'SHOWROOM VIRTUAL') + '</p>' +
        '<h1 class="hsg-title"></h1>' +
        (tourReady
          ? '<button type="button" class="hsg-explore" id="hsgStart">EXPLORAR</button>'
          : '<p class="hsg-soon" id="hsgSoon">Próximamente</p>') +
      '</div>' +
      (isDemo
        ? ('<button type="button" class="hsg-back" id="hsgBack" aria-label="Volver a demos" title="Volver">' +
            '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>' +
          '</button>')
        : '') +
      '<div class="hsg-fallback" id="hsgFallback">' +
        '<a id="hsgOpenLink" href="#" target="_blank" rel="noopener">Abrir showroom</a>' +
      '</div>';
    root.querySelector('.hsg-title').textContent = title;

    var loader = document.createElement('div');
    loader.className = 'hsg-loader';
    loader.innerHTML = '<div class="hsg-spinner" aria-hidden="true"></div><p>Cargando showroom…</p>';

    var stage = document.createElement('div');
    stage.className = 'hsg-stage';
    var frame = document.createElement('iframe');
    frame.title = 'Recorrido virtual de ' + title;
    frame.setAttribute('allowfullscreen', '');
    frame.setAttribute(
      'allow',
      'fullscreen; autoplay; encrypted-media; xr-spatial-tracking; gyroscope; accelerometer'
    );
    frame.setAttribute('referrerpolicy', 'no-referrer-when-downgrade');
    frame.setAttribute('loading', 'eager');
    frame.style.cssText = 'display:block;width:100%;height:100%;border:0;background:#000';
    stage.appendChild(frame);

    document.body.appendChild(root);
    document.body.appendChild(stage);
    document.body.appendChild(loader);

    var startBtn = document.getElementById('hsgStart');
    var backBtn = document.getElementById('hsgBack');
    var fallback = document.getElementById('hsgFallback');
    var openLink = document.getElementById('hsgOpenLink');
    if (openLink) openLink.href = tourReady ? (embedUrl || '#') : '/#demo';

    /* Opaque cover only — iframe stays fully active underneath to avoid VR UI stalls. */
    var VR_WARMUP_MS = 5200;
    var VR_FAILSAFE_MS = 45000;

    function nudgeFrameLayout() {
      try {
        window.dispatchEvent(new Event('resize'));
      } catch (_eResize) {}
      try {
        if (frame && typeof frame.focus === 'function') frame.focus();
      } catch (_eFocus) {}
    }

    function stopChromeWatch() {
      try {
        if (moChrome) moChrome.disconnect();
      } catch (_eMoStop) {}
      moChrome = null;
    }

    function showFallback(msg) {
      loader.classList.remove('is-on');
      stage.classList.remove('is-on', 'is-live');
      if (root && root.parentNode) root.style.display = 'flex';
      if (fallback) fallback.classList.add('is-on');
      if (msg && fallback) {
        var note = fallback.querySelector('.hsg-fallback-note');
        if (!note) {
          note = document.createElement('p');
          note.className = 'hsg-fallback-note';
          note.style.cssText = 'margin:0 0 10px;color:rgba(255,255,255,.55);font:500 13px Manrope,Arial,sans-serif';
          fallback.insertBefore(note, fallback.firstChild);
        }
        note.textContent = msg;
      }
    }

    function revealTour() {
      loader.classList.remove('is-on');
      stage.classList.add('is-live');
      if (loader && loader.parentNode) loader.parentNode.removeChild(loader);
      if (root && root.parentNode) root.parentNode.removeChild(root);
      stopChromeWatch();
      requestAnimationFrame(function () {
        nudgeFrameLayout();
        setTimeout(nudgeFrameLayout, 120);
        setTimeout(nudgeFrameLayout, 600);
      });
    }

    function startTour() {
      if (!tourReady) return;
      if (!embedUrl) {
        showFallback('Falta la URL del showroom');
        return;
      }
      if (root) root.style.display = 'none';
      if (fallback) fallback.classList.remove('is-on');
      loader.classList.add('is-on');
      stage.classList.add('is-on');
      stopChromeWatch();

      var settled = false;
      var warmupTimer = null;
      var failTimer = setTimeout(function () {
        if (settled) return;
        settled = true;
        if (warmupTimer) clearTimeout(warmupTimer);
        showFallback('El tour tarda en cargar. Ábrelo directamente:');
      }, VR_FAILSAFE_MS);

      frame.onload = function () {
        if (settled) return;
        if (warmupTimer) clearTimeout(warmupTimer);
        warmupTimer = setTimeout(function () {
          if (settled) return;
          settled = true;
          clearTimeout(failTimer);
          revealTour();
        }, VR_WARMUP_MS);
      };
      try {
        frame.src = embedUrl;
      } catch (eSrc) {
        clearTimeout(failTimer);
        if (warmupTimer) clearTimeout(warmupTimer);
        settled = true;
        showFallback('No se pudo embeber el showroom');
      }
    }

    if (startBtn) startBtn.addEventListener('click', startTour);
    if (backBtn) {
      backBtn.addEventListener('click', function () {
        try { window.location.href = '/#demo'; } catch (_eBack) { window.location.assign('/#demo'); }
      });
    }

    function stripChrome() {
      var kill = document.querySelectorAll(
        '.global-fullscreen-btn, .fullscreen-toggle, #globalFullscreenBtn, .menu-toggle, .menu-overlay, .menu-panel'
      );
      Array.prototype.forEach.call(kill, function (node) {
        if (node && node.parentNode) node.parentNode.removeChild(node);
      });
    }
    stripChrome();
    try {
      moChrome = new MutationObserver(stripChrome);
      moChrome.observe(document.body, { childList: true });
    } catch (_eMo) {}
  } catch (eMount) {
    console.error('[handoffHostedShowroomGate]', eMount);
    return Promise.reject(eMount);
  }
  return new Promise(function () {});
}

function fetchHostedShowroomBySlug(slug) {
  if (!slug) return Promise.resolve(null);
  if (typeof SUPABASE_URL === 'undefined' || typeof SUPABASE_ANON_KEY === 'undefined') {
    return Promise.resolve(null);
  }
  var path = '/rest/v1/rpc/panel_hosted_showroom_by_slug';
  var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  var timedOut = false;
  var timer = setTimeout(function () {
    timedOut = true;
    if (controller) controller.abort();
  }, 2500);
  var fetchOpts = {
    method: 'POST',
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ p_slug: slug })
  };
  if (controller) fetchOpts.signal = controller.signal;
  return fetch(SUPABASE_URL + path, fetchOpts)
    .then(function (res) {
      clearTimeout(timer);
      if (!res.ok) return null;
      return res.json();
    })
    .then(function (rows) {
      if (Array.isArray(rows) && rows.length) return rows[0];
      if (rows && rows.id) return rows;
      return null;
    })
    .catch(function () {
      clearTimeout(timer);
      if (timedOut) {
        try {
          document.documentElement.classList.remove('slug-boot-pending');
        } catch (_eTo) {}
      }
      return null;
    });
}

var __publishedProjectPromise = null;

function fetchPublishedProject() {
  if (__publishedProjectPromise) return __publishedProjectPromise;
  var slug = typeof getProjectSlugFromUrl === 'function' ? getProjectSlugFromUrl() : null;
  if (typeof BootDebug !== 'undefined') BootDebug.log('fetchPublishedProject slug', slug);
  if (!slug) {
    return Promise.reject(new Error('Sin proyecto en la URL'));
  }
  __publishedProjectPromise = fetchHostedShowroomBySlug(slug).then(function (hosted) {
    if (hosted && (hosted.embed_url || String(hosted.kind || '').toLowerCase() === 'demo')) {
      if (typeof BootDebug !== 'undefined') {
        BootDebug.log('hosted showroom gate', {
          slug: hosted.slug,
          title: hosted.title,
          kind: hosted.kind,
          published: hosted.published
        });
      }
      return handoffHostedShowroomGate(hosted);
    }
    return fetchPublishedBoxiesProject(slug);
  });
  return __publishedProjectPromise;
}

function fetchPublishedBoxiesProject(slug) {
  var select = [
    'id',
    'nombre',
    'slug',
    'descripcion',
    'ciudad',
    'direccion',
    'latitud',
    'longitud',
    'whatsapp',
    'email',
    'sitio_web',
    'instagram_url',
    'estado',
    'experience_type',
    'proyecto_config(*)',
    'constructoras(id,nombre,descripcion,ciudad,direccion,telefono,email,sitio_web,logo_url)',
    'proyecto_amenidades(descripcion,imagen_url,amenidades(nombre,icono,categoria))',
    'proyecto_avances(etapa,porcentaje,estado,orden,fecha_entrega,updated_at)',
    'tipologias(id,nombre,habitaciones,banos,area_m2,precio,imagen_url,video_url,orden)',
    'viviendas(id,nombre,codigo,tipo,torre,piso,area_m2,habitaciones,banos,parqueaderos,precio,administracion,descripcion,estado,publicado,planos_modo,tour360_modo,archivos(id,nombre,url,tipo,miniatura_url,orden,extension))',
    'archivos(id,nombre,extension,url,tipo,orden,vivienda_id)'
  ].join(',');

  var path = '/rest/v1/proyectos?select=' + encodeURIComponent(select) +
    '&publicado=eq.true&slug=eq.' + encodeURIComponent(slug);

  return supabaseFetch(path).then(function (rows) {
    console.log('[FETCH PROJECT]', {
      slug: slug,
      rows: rows,
      length: Array.isArray(rows) ? rows.length : null,
      type: typeof rows
    });
    if (!rows || !rows.length) throw new Error('No hay proyectos publicados');
    var project = rows[0];
    /*
     * Quotation public URL must stay /{slug} (address bar = client URL).
     * Do NOT redirect to /quotation/?projectId=… — mount Runtime in-place instead.
     */
    if (String(project.experience_type || '').toLowerCase() === 'quotation' && project.id) {
      return handoffQuotationPublicExperience(project);
    }
    try {
      document.documentElement.classList.remove('slug-boot-pending');
    } catch (_eReady) {}
    try {
      applyPublicShareMeta(project);
    } catch (_eShare2) {}
    if (typeof BootDebug !== 'undefined') {
      BootDebug.log('proyecto cargado', { id: project.id, slug: project.slug, nombre: project.nombre });
    }
    return project;
  }).catch(function (err) {
    try {
      document.documentElement.classList.remove('slug-boot-pending');
    } catch (_eFail) {}
    throw err;
  });
}

try{if(typeof BootDebug!=='undefined')BootDebug.log('EXIT file-eval js/supabase-client.js');}catch(_e){}
