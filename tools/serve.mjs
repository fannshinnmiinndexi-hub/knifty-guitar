// Static server for the guitar toy.   node tools/serve.mjs [port]
// The page fetches its samples, which a browser refuses to do from file://.
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2] || process.env.PORT || 8830);
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.flac': 'audio/flac', '.opus': 'audio/ogg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.md': 'text/plain; charset=utf-8',
};

createServer((req, res) => {
  let rel;
  try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.join(root, rel);
  // only the page, its scripts and its bank are served; never the raw downloads or anything outside the folder
  const inside = file.startsWith(root + path.sep) && !/^[\\/](source|tools|\.claude)([\\/]|$)/.test(rel);
  let st;
  try { st = inside && statSync(file); } catch { st = null; }
  if (!st || !st.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }).end('not found'); return; }
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, {
    'content-type': types[ext] || 'application/octet-stream',
    'content-length': st.size,
    'cache-control': rel.startsWith('/bank/') && ext !== '.json' ? 'max-age=86400' : 'no-store',
  });
  createReadStream(file).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`guitar toy: http://127.0.0.1:${port}/`));
