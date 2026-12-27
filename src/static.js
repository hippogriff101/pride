// Serves everything in public/ from memory, compressed once at boot, with ETags so a repeat visit
// costs a 304 instead of the whole page. Outside production files are re-read on each request.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.svg': 'image/svg+xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const SQUASH = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.svg', '.txt']);
const LIVE = process.env.NODE_ENV !== 'production';

function load(file) {
  const ext = path.extname(file), body = fs.readFileSync(file), squash = SQUASH.has(ext);
  return { body, type: TYPES[ext] || 'application/octet-stream', etag: crypto.createHash('sha256').update(body).digest('base64url').slice(0, 20),
    br: squash ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: LIVE ? 4 : 11 } }) : null, gzip: squash ? zlib.gzipSync(body) : null,
    // Fonts never change under the same name. Everything else is checked with its ETag on each visit.
    cache: ext === '.woff2' ? 'public, max-age=31536000, immutable' : ext === '.png' ? 'public, max-age=86400' : 'no-cache' };
}

export function staticFiles(root) {
  const files = new Map();
  for (const e of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const full = path.join(e.parentPath, e.name);
    files.set('/' + path.relative(root, full).split(path.sep).join('/'), { full, ...load(full) });
  }
  // Pages are served without their .html: / , /admin, /privacy.
  for (const [k, f] of [...files]) if (k.endsWith('.html')) files.set(k === '/index.html' ? '/' : k.slice(0, -5), f);
  return async (c, next) => {
    let f = c.req.method === 'GET' || c.req.method === 'HEAD' ? files.get(c.req.path) : null;
    if (!f) return next();
    if (LIVE) f = { ...f, ...load(f.full) };
    const accept = c.req.header('accept-encoding') || '';
    const enc = f.br && /\bbr\b/.test(accept) ? 'br' : f.gzip && /\bgzip\b/.test(accept) ? 'gzip' : null;
    c.header('Cache-Control', f.cache); c.header('ETag', `W/"${f.etag}"`);
    if (f.br) c.header('Vary', 'Accept-Encoding');
    if ((c.req.header('if-none-match') || '').includes(f.etag)) return c.body(null, 304);
    c.header('Content-Type', f.type);
    if (enc) c.header('Content-Encoding', enc);
    return c.body(enc ? f[enc] : f.body);
  };
}
