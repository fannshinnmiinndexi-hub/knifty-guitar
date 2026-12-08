// Drive the page in a headless browser, without touching your own browser profile.
//
//   node tools/headless.mjs selftest [bank]     run selftest.html on a bank (steel if none is named) and print its report
//   node tools/headless.mjs shot out.png [w h]  screenshot the toy
//   node tools/headless.mjs eval "<js>"         load the toy, run an expression, print the result
//
// Starts its own server on a spare port and its own browser with a throwaway profile.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [mode = 'selftest', ...rest] = process.argv.slice(2);
const PORT = 8831, DEBUG = 9333;
const browser = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);
if (!browser) { console.error('no Chrome or Edge found'); process.exit(2); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const server = spawn(process.execPath, [path.join(here, 'serve.mjs'), String(PORT)], { stdio: 'ignore' });
const profile = mkdtempSync(path.join(tmpdir(), 'guitar-headless-'));
const chrome = spawn(browser, [
  '--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${profile}`, '--no-first-run',
  '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' });

let exitCode = 0;
try {
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    await sleep(200);
    try { target = (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).find(t => t.type === 'page'); } catch { /* not up yet */ }
  }
  if (!target) throw new Error('browser did not start');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map(); const logs = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.consoleAPICalled') logs.push(m.params.type + ': ' + m.params.args.map(a => a.value ?? a.description ?? '').join(' '));
    if (m.method === 'Runtime.exceptionThrown') logs.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  };
  const send = (method, params = {}) => new Promise(res => { pending.set(++id, res); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result?.result?.value;
  };
  await send('Runtime.enable'); await send('Page.enable');
  const base = `http://127.0.0.1:${PORT}/`;

  if (mode === 'selftest') {
    await send('Page.navigate', { url: base + 'selftest.html' + (rest[0] ? '?bank=' + encodeURIComponent(rest[0]) : '') });
    let result;
    for (let i = 0; i < 600 && !result; i++) { await sleep(500); result = await evaluate('window.__result'); }
    if (!result) { console.log(await evaluate('document.getElementById("out")?.textContent')); throw new Error('self-test did not finish in 5 minutes'); }
    console.log(result.report);
    exitCode = result.failed ? 1 : 0;
  } else {
    const [w, h] = mode === 'shot' ? [Number(rest[1] || 1280), Number(rest[2] || 860)] : [1280, 860];
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: base + (process.env.PAGE || '') });
    await sleep(1500);
    if (mode === 'eval') {
      console.log(JSON.stringify(await evaluate(rest[0]), null, 1));
    } else {
      if (process.env.BEFORE) { console.log(JSON.stringify(await evaluate(process.env.BEFORE))); await sleep(Number(process.env.WAIT || 600)); }
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(rest[0], Buffer.from(shot.result.data, 'base64'));
      console.log('saved', rest[0]);
    }
  }
  if (logs.length) console.log('--- console\n' + logs.slice(0, 40).join('\n'));
  ws.close();
} catch (err) {
  console.error(String(err.stack || err)); exitCode = 2;
} finally {
  chrome.kill(); server.kill();
  await sleep(400);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* the browser may still hold a file */ }
}
process.exit(exitCode);
