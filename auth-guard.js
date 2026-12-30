(function () {
  document.documentElement.classList.add('auth-pending');

  function clearMarker() {
    var secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = 'itcore_session=; Path=/; Max-Age=0; SameSite=Lax' + secure;
  }

  function hasSupabaseToken() {
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var key = localStorage.key(i);
        if (!key || !/^sb-.*-auth-token$/.test(key)) continue;
        var raw = localStorage.getItem(key);
        var parsed = raw ? JSON.parse(raw) : null;
        if (parsed && parsed.access_token) return true;
      }
    } catch (_) {}
    return false;
  }

  if (!hasSupabaseToken()) {
    clearMarker();
    window.location.replace('/login');
  }
})();
