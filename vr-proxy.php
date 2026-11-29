<?php
/**
 * Same-origin ViewRoom proxy for hosted showrooms.
 * Tour URL: https://360preventa.com/{slug}/tour/…
 *
 * Critical: ViewRoom boots with fetch(Accept: application/json) against its host,
 * then loads contenido_url / api/*. We must forward Accept/method and rewrite
 * absolute ViewRoom URLs back onto this proxy.
 */
if (!function_exists('curl_init')) {
  http_response_code(500);
  header('Content-Type: text/plain; charset=UTF-8');
  echo 'Proxy unavailable';
  exit;
}

$slug = isset($_GET['slug']) ? strtolower(trim((string) $_GET['slug'])) : '';
$slug = preg_replace('/[^a-z0-9-]/', '', $slug);
$path = isset($_GET['path']) ? (string) $_GET['path'] : '';
$path = str_replace('\\', '/', rawurldecode($path));
if ($path === '') {
  $path = '/';
}
if ($path[0] !== '/') {
  $path = '/' . $path;
}
if (strpos($path, "\0") !== false || strpos($path, '..') !== false) {
  http_response_code(400);
  exit;
}

if ($slug === '') {
  http_response_code(404);
  exit;
}

$supabaseUrl = 'https://emefdwzdfnqgjohbtvvn.supabase.co';
$anonKey = 'sb_publishable_GmJNU3DZQqPgNBi6QVa5bA_2h--bgKz';

$row = fetchHostedShowroom($supabaseUrl, $anonKey, $slug);
if (!$row || empty($row['embed_url'])) {
  http_response_code(404);
  header('Content-Type: text/plain; charset=UTF-8');
  echo 'Showroom no encontrado';
  exit;
}

$embed = trim((string) $row['embed_url']);
$parts = parse_url($embed);
if (!$parts || empty($parts['scheme']) || empty($parts['host']) || strtolower($parts['scheme']) !== 'https') {
  http_response_code(502);
  exit;
}
$originHost = strtolower($parts['host']);
$originBase = 'https://' . $originHost;
$prefix = '/' . $slug . '/tour/';
$publicOrigin = 'https://360preventa.com/' . $slug . '/tour';

/* Free-plan fallback host viewroom3d.com/s/<slug> → same showroom as embed. */
$targetHost = $originHost;
$targetPath = $path;
if (isset($_GET['vr_host']) && $_GET['vr_host'] === 'site' && strpos($path, '/s/') === 0) {
  $targetHost = 'viewroom3d.com';
}

$target = 'https://' . $targetHost . $targetPath;
if (!empty($_SERVER['QUERY_STRING'])) {
  parse_str($_SERVER['QUERY_STRING'], $qs);
  unset($qs['slug'], $qs['path'], $qs['vr_host']);
  if (!empty($qs)) {
    $target .= (strpos($target, '?') === false ? '?' : '&') . http_build_query($qs);
  }
}

$allowedHosts = array($originHost => true, 'viewroom3d.com' => true);
$resp = proxyRequest($target, $allowedHosts);
if ($resp === null) {
  http_response_code(502);
  header('Content-Type: text/plain; charset=UTF-8');
  echo 'No se pudo cargar el showroom';
  exit;
}

$status = isset($resp['status']) ? (int) $resp['status'] : 502;
$body = isset($resp['body']) ? $resp['body'] : '';
$contentType = isset($resp['content_type']) ? $resp['content_type'] : 'application/octet-stream';

$isHtml = stripos($contentType, 'text/html') !== false;
$isJson = stripos($contentType, 'json') !== false;
$isJs = stripos($contentType, 'javascript') !== false || preg_match('/\.js(\?|$)/i', $path);
$isCss = stripos($contentType, 'text/css') !== false || preg_match('/\.css(\?|$)/i', $path);
$isText = $isHtml || $isJs || $isCss || $isJson
  || stripos($contentType, 'text/') !== false
  || stripos($contentType, 'xml') !== false
  || stripos($contentType, 'svg') !== false;

$title = trim((string) (isset($row['title']) ? $row['title'] : ''));
if ($title === '') {
  $title = $slug;
}

if ($isText) {
  $body = rewriteViewRoomPayload(
    $body,
    $originBase,
    $originHost,
    $prefix,
    $publicOrigin,
    $isHtml ? $title : '',
    $isJson || $isJs || $isHtml
  );
}

http_response_code($status > 0 ? $status : 502);
header('X-Frame-Options: SAMEORIGIN');
header('Referrer-Policy: no-referrer-when-downgrade');
header('Access-Control-Allow-Origin: https://360preventa.com');
header('Cache-Control: ' . ($isHtml || $isJson ? 'no-store, no-cache, must-revalidate' : 'public, max-age=300'));
header('Content-Type: ' . ($contentType !== '' ? $contentType : 'application/octet-stream'));
echo $body;
exit;

function fetchHostedShowroom($supabaseUrl, $anonKey, $slug) {
  $url = rtrim($supabaseUrl, '/') . '/rest/v1/rpc/panel_hosted_showroom_by_slug';
  $ch = curl_init($url);
  curl_setopt_array($ch, array(
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_POST => true,
    CURLOPT_HTTPHEADER => array(
      'apikey: ' . $anonKey,
      'Authorization: Bearer ' . $anonKey,
      'Content-Type: application/json',
      'Accept: application/json'
    ),
    CURLOPT_POSTFIELDS => json_encode(array('p_slug' => $slug)),
    CURLOPT_TIMEOUT => 8,
    CURLOPT_CONNECTTIMEOUT => 4
  ));
  $raw = curl_exec($ch);
  $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
  curl_close($ch);
  if ($code < 200 || $code >= 300 || !is_string($raw)) {
    return null;
  }
  $data = json_decode($raw, true);
  if (is_array($data) && isset($data[0]) && is_array($data[0])) {
    return $data[0];
  }
  if (is_array($data) && isset($data['embed_url'])) {
    return $data;
  }
  return null;
}

function proxyRequest($target, $allowedHosts) {
  $method = isset($_SERVER['REQUEST_METHOD']) ? strtoupper($_SERVER['REQUEST_METHOD']) : 'GET';
  if ($method === 'OPTIONS') {
    return array(
      'status' => 204,
      'body' => '',
      'content_type' => 'text/plain'
    );
  }

  $accept = isset($_SERVER['HTTP_ACCEPT']) ? $_SERVER['HTTP_ACCEPT'] : '*/*';
  $contentTypeIn = isset($_SERVER['CONTENT_TYPE']) ? $_SERVER['CONTENT_TYPE'] : '';
  $headers = array(
    'Accept: ' . $accept,
    'Accept-Language: es-ES,es;q=0.9,en;q=0.8',
    'User-Agent: Mozilla/5.0 (compatible; 360PreventaProxy/1.1)'
  );
  if ($contentTypeIn !== '') {
    $headers[] = 'Content-Type: ' . $contentTypeIn;
  }

  $ch = curl_init($target);
  $opts = array(
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_FOLLOWLOCATION => true,
    CURLOPT_MAXREDIRS => 3,
    CURLOPT_TIMEOUT => 45,
    CURLOPT_CONNECTTIMEOUT => 8,
    CURLOPT_ENCODING => '',
    CURLOPT_HTTPHEADER => $headers,
    CURLOPT_HEADER => true,
    CURLOPT_SSL_VERIFYPEER => true,
    CURLOPT_SSL_VERIFYHOST => 2,
    CURLOPT_CUSTOMREQUEST => $method
  );

  if ($method !== 'GET' && $method !== 'HEAD') {
    $rawBody = file_get_contents('php://input');
    $opts[CURLOPT_POSTFIELDS] = ($rawBody === false) ? '' : $rawBody;
  }

  curl_setopt_array($ch, $opts);
  $raw = curl_exec($ch);
  if ($raw === false) {
    curl_close($ch);
    return null;
  }
  $headerSize = (int) curl_getinfo($ch, CURLINFO_HEADER_SIZE);
  $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
  $contentType = (string) curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
  $finalUrl = (string) curl_getinfo($ch, CURLINFO_EFFECTIVE_URL);
  curl_close($ch);

  $finalHost = strtolower((string) parse_url($finalUrl, PHP_URL_HOST));
  if ($finalHost && empty($allowedHosts[$finalHost])) {
    return null;
  }

  return array(
    'status' => $status,
    'body' => substr($raw, $headerSize),
    'content_type' => $contentType
  );
}

function rewriteViewRoomPayload($body, $originBase, $originHost, $prefix, $publicOrigin, $title, $rewriteHosts) {
  if ($rewriteHosts) {
    $body = str_replace('https://' . $originHost, $publicOrigin, $body);
    $body = str_replace('http://' . $originHost, $publicOrigin, $body);
    $body = str_replace($originBase, $publicOrigin, $body);
  }

  // Root-relative src/href/action/poster → /{slug}/tour/... (skip protocol-relative //)
  $body = preg_replace(
    '/\b(src|href|action|poster)\s*=\s*(["\'])\/(?!\/)/i',
    '$1=$2' . $prefix,
    $body
  );
  $body = preg_replace(
    '/url\(\s*(["\']?)\/(?!\/)/i',
    'url($1' . $prefix,
    $body
  );
  $body = preg_replace(
    '/([\"\'])\/(plantilla-propia|plantillas|assets|api)\//i',
    '$1' . $prefix . '$2/',
    $body
  );
  $body = str_replace($prefix . $prefix, $prefix, $body);

  if ($title !== '') {
    $safeTitle = htmlspecialchars($title, ENT_QUOTES, 'UTF-8');
    $jsTitle = json_encode($title, JSON_UNESCAPED_UNICODE);
    $jsPrefix = json_encode($prefix, JSON_UNESCAPED_UNICODE);
    $jsHost = json_encode($originHost, JSON_UNESCAPED_UNICODE);
    $body = preg_replace('/<title[^>]*>.*?<\/title>/is', '<title>' . $safeTitle . '</title>', $body, 1);

    $bridge =
      '<script id="boxies-vr-fetch-bridge">(function(){' .
      'var PREFIX=' . $jsPrefix . ';' .
      'var EMBED_HOST=' . $jsHost . ';' .
      'function mapUrl(url){try{' .
      'var u=new URL(String(url||""),location.href);' .
      'if(u.hostname==="cdn.viewroom3d.com")return url;' .
      'if(u.hostname===EMBED_HOST||/\\.viewroom3d\\.com$/i.test(u.hostname)){' .
      'return location.origin+PREFIX.replace(/\\/$/,"")+u.pathname+u.search+u.hash;' .
      '}' .
      'if(u.hostname==="viewroom3d.com"&&/^\\/s\\//i.test(u.pathname)){' .
      'return location.origin+PREFIX+u.search+u.hash;' .
      '}' .
      '}catch(e){}return url;}' .
      'var rawFetch=window.fetch;window.fetch=function(input,init){' .
      'try{if(typeof input==="string"){input=mapUrl(input);}' .
      'else if(input&&typeof Request!=="undefined"&&input instanceof Request){' .
      'var m=mapUrl(input.url);if(m!==input.url)input=new Request(m,input);}' .
      '}catch(e){}return rawFetch.call(this,input,init);};' .
      '})();</script>';

    $brand =
      '<meta name="referrer" content="no-referrer-when-downgrade">' .
      '<meta property="og:site_name" content="360Preventa">' .
      '<style id="boxies-vr-brand">' .
      'html,body{background:#050505!important}' .
      '#carga{background:#050505!important;gap:22px!important}' .
      '#carga-marca,#carga-logo,#carga-iniciales{display:none!important}' .
      '#carga strong{font-family:Georgia,"Times New Roman",serif!important;font-weight:400!important;' .
      'font-size:clamp(36px,7vw,72px)!important;letter-spacing:.01em!important;color:#f5f2ec!important;' .
      'max-width:90vw!important}' .
      '#carga .barra{background:rgba(255,255,255,.14)!important;height:2px!important}' .
      '#carga .barra i{background:#fff!important}' .
      '#carga-estado,#carga-etapa,#carga-numero{color:rgba(255,255,255,.55)!important;font-size:12px!important}' .
      '</style>' .
      '<script id="boxies-vr-brand-js">(function(){try{' .
      'document.title=' . $jsTitle . ';' .
      'var s=document.getElementById("carga");' .
      'if(s){var t=s.querySelector("strong");if(t)t.textContent=' . $jsTitle . ';}' .
      '}catch(e){}})();</script>';

    if (stripos($body, '<head') !== false) {
      $body = preg_replace('/<head([^>]*)>/i', '<head$1>' . $bridge, $body, 1);
    }
    if (stripos($body, '</head>') !== false) {
      $body = preg_replace('/<\/head>/i', $brand . '</head>', $body, 1);
    } else {
      $body = $bridge . $brand . $body;
    }
  }

  return $body;
}
