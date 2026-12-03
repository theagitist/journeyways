# Vendored client JS

Static drops of third-party libraries served from `'self'` so the CSP
(`script-src 'self' ...`) does not have to allow external CDNs. The
project's stance is local-builds-only (see `tests/integration/security.test.js`,
which asserts the CSP excludes `cdn.jsdelivr.net`); these files honour that.

| File | Version | License | Source |
|---|---|---|---|
| `fabric.min.js` | 5.3.0 | MIT | `https://cdn.jsdelivr.net/npm/fabric@5.3.0/dist/fabric.min.js` |
| `jspdf.umd.min.js` | 2.5.1 | MIT | `https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js` |

## Updating a version

```sh
cd public/js/vendor
curl -sLfo fabric.min.js https://cdn.jsdelivr.net/npm/fabric@<NEW>/dist/fabric.min.js
curl -sLfo jspdf.umd.min.js https://cdn.jsdelivr.net/npm/jspdf@<NEW>/dist/jspdf.umd.min.js
```

Update the table above. Smoke-test `/play/<roomCode>` (sketchpad + PDF
export) before committing: these aren't covered by automated tests.

We deliberately do **not** `npm install` fabric or jspdf: fabric pulls
in the native `canvas` module which carries multiple CVEs and isn't
needed for client-only use of `dist/`.
