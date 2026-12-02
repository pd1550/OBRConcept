const upstreamOrigin = 'https://patrykdubaniewicz.com';
const hosts = new Set(['obrconcept.com', 'obrconcept.netlify.app']);
const previewHost = /^deploy-preview-[1-9]\d*--obrconcept\.netlify\.app$/;
const cookieNames = new Set(['__Secure-obr27_session', '__Secure-obr27_google']);
const controls = new Set([
  'animations', 'baseline', 'baseline-state', 'design-previews', 'designs', 'drive-reports',
  'google/config', 'google/connect', 'history', 'image', 'login', 'logout', 'row-add',
  'slices', 'tab-create', 'workbook-create', 'workbook-data', 'workbooks',
]);
const assetPath = /^\/obr27\/assets\/(?:[\w-]+\/)*[\w-][\w.-]*\.(?:css|js|mjs|woff2?|ttf|webp|png|jpe?g|svg|txt)$/;
const privateHeaders = {
  'Cache-Control':'private, no-store, max-age=0',
  'CDN-Cache-Control':'no-store',
  'Netlify-CDN-Cache-Control':'no-store',
  'X-Robots-Tag':'noindex, nofollow, noarchive',
  'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer',
};

function classify(path) {
  if (path === '/') return 'root';
  if (path === '/obr27' || path === '/obr27/') return 'alias';
  if (path === '/obr27/drive' || path === '/obr27/drive/') return 'drive';
  if (path === '/obr27/api/animation-media') return 'movie';
  if (path.startsWith('/obr27/api/') && controls.has(path.slice('/obr27/api/'.length))) return 'control';
  if (assetPath.test(path)) return 'asset';
  return null;
}

function error(status, message, extra = {}) {
  return Response.json({error:message}, {status, headers:{...privateHeaders,...extra}});
}

function selectedCookies(header) {
  const pairs = new Map();
  for (const value of (header || '').split(';')) {
    const start = value.trim(), split = start.indexOf('='), name = start.slice(0,split);
    if (split > 0 && cookieNames.has(name) && /^[\w.=-]+$/.test(start.slice(split+1))) pairs.set(name,start);
  }
  return [...pairs.values()].join('; ');
}

function copyCookies(source, target) {
  const combined = source.get('set-cookie') || '';
  const lines = typeof source.getSetCookie === 'function' ? source.getSetCookie() : [combined];
  for (const line of lines.flatMap(value=>value.split(/,(?=\s*[!#$%&'*+\-.^_`|~\w]+=)/))) {
    const parts = line.split(';').map(part=>part.trim()), name = parts[0].split('=')[0];
    const path = parts.findIndex(part=>/^path=\/obr27\/?$/i.test(part));
    if (!cookieNames.has(name) || path < 1 || parts.some(part=>/^domain=/i.test(part))) continue;
    parts[path] = 'Path=/';
    target.append('Set-Cookie',parts.join('; '));
  }
}

function copyHeaders(upstream, kind) {
  const output = new Headers();
  for (const name of ['Content-Type','Content-Language','Content-Range','Accept-Ranges','Vary','Allow','Retry-After',
    'Content-Security-Policy','Cross-Origin-Opener-Policy','Cross-Origin-Resource-Policy','Cross-Origin-Embedder-Policy',
    'Referrer-Policy','X-Content-Type-Options','X-Robots-Tag','Permissions-Policy','X-Frame-Options']) {
    if (upstream.has(name)) output.set(name,upstream.get(name));
  }
  if (!upstream.has('Content-Encoding') || upstream.get('Content-Encoding') === 'identity') {
    for (const name of ['Content-Length','ETag']) if (upstream.has(name)) output.set(name,upstream.get(name));
  }
  if (kind === 'asset') {
    for (const name of ['Cache-Control','Last-Modified']) if (upstream.has(name)) output.set(name,upstream.get(name));
  } else {
    for (const [name,value] of Object.entries(privateHeaders)) output.set(name,value);
    copyCookies(upstream,output);
  }
  return output;
}

export default async function obr27(request) {
  const incoming = new URL(request.url);
  if (incoming.protocol !== 'https:' || incoming.username || incoming.password || incoming.port ||
      !hosts.has(incoming.hostname) && !previewHost.test(incoming.hostname)) return error(404,'Site not found.');
  const kind = classify(incoming.pathname);
  if (!kind) return error(404,'Page not found.');
  const post = kind === 'control';
  if (post ? request.method !== 'POST' : !['GET','HEAD'].includes(request.method)) {
    return error(405,'This request method is unavailable.',{Allow:post?'POST':'GET, HEAD'});
  }
  const origin = request.headers.get('Origin');
  if ((post || origin !== null) && origin !== incoming.origin ||
      (post || kind === 'movie') && request.headers.get('Sec-Fetch-Site') === 'cross-site') {
    return error(403,'Invalid request origin.');
  }
  if (kind === 'alias') return new Response(null,{status:302,headers:{...privateHeaders,Location:'/'+incoming.search}});

  const upstream = new URL(upstreamOrigin);
  upstream.pathname = kind === 'root' ? '/obr27' : incoming.pathname;
  upstream.search = incoming.search;
  const headers = new Headers({'Accept-Encoding':'identity'});
  for (const name of ['Accept','Accept-Language']) if (request.headers.has(name)) headers.set(name,request.headers.get(name));
  if (post && request.headers.has('Content-Type')) headers.set('Content-Type',request.headers.get('Content-Type'));
  if (post || origin !== null) headers.set('Origin',upstreamOrigin);
  if (kind === 'movie' && request.headers.has('Range')) headers.set('Range',request.headers.get('Range'));
  if (kind === 'asset') {
    for (const name of ['If-None-Match','If-Modified-Since']) if (request.headers.has(name)) headers.set(name,request.headers.get(name));
  } else {
    const cookies = selectedCookies(request.headers.get('Cookie'));
    if (cookies) headers.set('Cookie',cookies);
  }
  try {
    const response = await fetch(upstream,{
      method:request.method,headers,redirect:'manual',credentials:'omit',signal:request.signal,
      ...(post && request.body ? {body:request.body,duplex:'half'} : {}),
    });
    const output = copyHeaders(response.headers,kind);
    if ([301,302,303,307,308].includes(response.status)) {
      const location = response.headers.get('Location');
      const dest = location ? new URL(location,upstream) : null;
      await response.body?.cancel();
      const target = dest && classify(dest.pathname);
      if (!dest || dest.origin !== upstreamOrigin || dest.username || dest.password || !target || target === 'root') return error(502,'The workspace returned an unexpected redirect.');
      output.delete('Content-Length');
      output.set('Location',(target === 'alias' ? '/' : dest.pathname)+dest.search+dest.hash);
      return new Response(null,{status:response.status,headers:output});
    }
    if (kind === 'asset' && (response.status >= 400 || /text\/html/i.test(response.headers.get('Content-Type') || ''))) {
      await response.body?.cancel();
      return error(response.status === 404 ? 404 : 502,'This workspace asset is unavailable.');
    }
    return new Response(request.method === 'HEAD' ? null : response.body,{status:response.status,headers:output});
  } catch {
    return error(502,'The OBR workspace is temporarily unavailable. Please try again.');
  }
}

export const config = {path:['/','/obr27','/obr27/*']};
