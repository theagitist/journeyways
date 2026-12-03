/**
 * Session heartbeat: redirect to login when any fetch returns 401 Unauthorized.
 */
(function () {
  if (typeof window.fetch !== 'function') return;
  var origFetch = window.fetch;
  window.fetch = function () {
    return origFetch.apply(this, arguments).then(function (res) {
      if (res && res.status === 401) {
        window.location.href = '/auth/login?error=session_expired';
        return res;
      }
      return res;
    });
  };
})();
