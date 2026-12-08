// The plugin's safety stage against Chrome's own: a gain of 0.5 into the page's WaveShaperNode.
//   node test/safety_test.mjs <port_test.exe> <scratch folder>
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';

const [exe, scratch] = process.argv.slice(2);
if (!scratch) { console.error('usage: node test/safety_test.mjs <port_test.exe> <scratch folder>'); process.exit(2); }
fs.mkdirSync(scratch, { recursive: true });
// a slow ramp from -2.5 to 2.5, then loud noise
const N = 96000, x = new Float32Array(N);
let s = 1; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
for (let i = 0; i < N; i++) x[i] = i < N / 2 ? -2.5 + 5 * i / (N / 2) : (rnd() * 2 - 1) * 1.6;
fs.writeFileSync(path.join(scratch, 'safety_in.f32'), Buffer.from(x.buffer));
execFileSync(exe, ['safety', path.join(scratch, 'safety_in.f32'), path.join(scratch, 'safety_cpp.f32')]);

const server = http.createServer((req, res) => {
  if (req.url === '/') { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>safety</title>'); return; }
  const f = path.join(scratch, path.basename(req.url));
  if (req.method === 'PUT') { const parts = []; req.on('data', c => parts.push(c)); req.on('end', () => { fs.writeFileSync(f, Buffer.concat(parts)); res.end('ok'); }); return; }
  if (!fs.existsSync(f)) { res.statusCode = 404; res.end(); return; } res.end(fs.readFileSync(f));
}).listen(0, '127.0.0.1');
await new Promise(r => server.on('listening', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'knifty-safety-'));
const DEBUG = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(browser, ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${profile}`, '--no-first-run', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let code = 0;
try {
  let target;
  for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).find(t => t.type === 'page'); } catch {} }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params) => new Promise(res => { pending.set(++id, res); ws.send(JSON.stringify({ id, method, params })); });
  await send('Page.enable', {}); await send('Page.navigate', { url: base }); await sleep(800);
  const run = `(async () => {
    const x = new Float32Array(await (await fetch('${base}safety_in.f32')).arrayBuffer());
    const ctx = new OfflineAudioContext(1, x.length, 48000);
    const b = ctx.createBuffer(1, x.length, 48000); b.copyToChannel(x, 0);
    const src = ctx.createBufferSource(); src.buffer = b;
    // as engine.js builds it
    const safety = ctx.createWaveShaper();
    const curve = new Float32Array(2049);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / 1024 - 1) * 2, a = Math.abs(x);
      curve[i] = Math.sign(x) * (a < 0.6 ? a : 0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4));
    }
    safety.curve = curve;
    const pre = ctx.createGain(); pre.gain.value = 0.5;
    src.connect(pre); pre.connect(safety); safety.connect(ctx.destination); src.start(0);
    const out = (await ctx.startRendering()).getChannelData(0);
    await fetch('${base}safety_chrome.f32', { method: 'PUT', body: out.slice().buffer });
    return navigator.userAgent;
  })()`;
  const r = await send('Runtime.evaluate', { expression: run, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description);
  console.log('browser:', r.result.result.value.match(/(Chrome|Edg)\/[\d.]+/g).join(' '));
  ws.close();
  const rd = f => { const b = fs.readFileSync(path.join(scratch, f)); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); };
  const c = rd('safety_cpp.f32'), g = rd('safety_chrome.f32');
  let worst = 0, at = 0;
  for (let i = 0; i < N; i++) { const d = Math.abs(c[i] - g[i]); if (d > worst) { worst = d; at = i; } }
  console.log(`largest difference ${worst.toExponential(2)} (input ${x[at].toFixed(4)}: chrome ${g[at]}, plugin ${c[at]})`);
  if (worst > 1e-5) { console.log('FAIL'); code = 1; } else console.log('ok');
} catch (e) { console.error(e.stack || e); code = 2; }
finally { chrome.kill(); server.close(); await sleep(400); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} }
process.exit(code);
