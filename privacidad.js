(() => {
  const params = new URLSearchParams(window.location.search);
  const from = params.get('from');
  const hasSessionCookie = document.cookie
    .split(';')
    .some((part) => part.trim() === 'itcore_session=1');

  let target = hasSessionCookie ? '/' : '/login';

  if (from === 'login') {
    target = '/login';
  } else if (from === 'admin' && hasSessionCookie) {
    target = '/admin';
  } else if (document.referrer) {
    try {
      const ref = new URL(document.referrer);
      if (ref.origin === window.location.origin) {
        if (/\/login(?:\.html)?\/?$/i.test(ref.pathname)) {
          target = '/login';
        } else if (/\/admin(?:\.html)?\/?$/i.test(ref.pathname) && hasSessionCookie) {
          target = '/admin';
        } else if (hasSessionCookie) {
          target = '/';
        }
      }
    } catch (_) {}
  }

  const brandLink = document.getElementById('brandBackLink');
  const backBtn = document.getElementById('backBtn');
  if (brandLink) brandLink.href = target;
  if (backBtn) {
    backBtn.href = target;
    backBtn.addEventListener('click', (e) => {
      if (!from && window.history.length > 1 && document.referrer.startsWith(window.location.origin)) {
        e.preventDefault();
        window.history.back();
      }
    });
  }
})();
