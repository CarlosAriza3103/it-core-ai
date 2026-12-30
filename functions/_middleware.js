function hasSessionCookie(cookieHeader) {
  if (!cookieHeader) return false;
  return cookieHeader
    .split(';')
    .some((part) => part.trim() === 'itcore_session=1');
}

export async function onRequest(context) {
  const { request } = context;

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return context.next();
  }

  const url = new URL(request.url);
  const rawPath = url.pathname;
  const path = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;

  // Archivos de documentación/infraestructura que no deben servirse públicamente
  const isPrivateFile =
    /^\/(supabase|docs|functions)(\/|$)/i.test(path) || /^\/(README\.md|schema\.sql)$/i.test(path);
  if (isPrivateFile) {
    const notFound = await context.env.ASSETS.fetch(new Request(`${url.origin}/__not_found__`));
    return new Response(notFound.body, { status: 404, headers: notFound.headers });
  }

  const isProtectedPage =
    path === '/' ||
    path === '/index' ||
    path === '/index.html' ||
    path === '/admin' ||
    path === '/admin.html';

  if (isProtectedPage && !hasSessionCookie(request.headers.get('Cookie'))) {
    const loginUrl = new URL('/login', url.origin);
    return new Response(null, {
      status: 302,
      headers: {
        Location: loginUrl.toString(),
        'Cache-Control': 'no-store, private',
      },
    });
  }

  return context.next();
}
