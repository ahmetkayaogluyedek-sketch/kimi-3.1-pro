// Kimi web sitesi + NVIDIA proxy. NVIDIA anahtarı sadece burada (ortam değişkeninde) durur.
const http = require('http');
const crypto = require('crypto');
const { Readable } = require('stream');
const fs = require('fs');
const path = require('path');
const PAGE = fs.readFileSync(path.join(__dirname, 'index.html'));

const NVIDIA_KEY = process.env.NVIDIA_API_KEY;
const APP_PASSWORD = process.env.APP_PASSWORD;
const UPSTREAM = 'https://integrate.api.nvidia.com';
const PORT = process.env.PORT || 3000;
if (!NVIDIA_KEY) { console.error('NVIDIA_API_KEY gerekli'); process.exit(1); }
// APP_PASSWORD isteğe bağlı: tanımlarsan siteyi sadece şifreyi bilenler kullanabilir.

const ALLOWED = new Set(['/v1/chat/completions', '/v1/models']);
const MAX_BODY = 2 * 1024 * 1024;
const fails = new Map(); // ip -> {n, until}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
};
const safeEq = (a, b) => {
  const x = crypto.createHash('sha256').update(a).digest();
  const y = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(x, y);
};
const send = (res, code, obj) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(PAGE);
  }
  if (url.pathname === '/healthz') return send(res, 200, { ok: true });
  if (!ALLOWED.has(url.pathname)) return send(res, 404, { error: { message: 'Bulunamadı' } });

  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const f = fails.get(ip);
  if (f && f.until > Date.now()) return send(res, 429, { error: { message: 'Çok fazla yanlış deneme. Sonra tekrar dene.' } });

  const given = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (APP_PASSWORD && !safeEq(given, APP_PASSWORD)) {
    const n = ((f && f.n) || 0) + 1;
    fails.set(ip, { n, until: n >= 8 ? Date.now() + 15 * 60 * 1000 : 0 });
    if (n >= 8) fails.set(ip, { n: 0, until: Date.now() + 15 * 60 * 1000 });
    return send(res, 401, { error: { message: 'Şifre yanlış' } });
  }
  fails.delete(ip);

  try {
    let body;
    if (req.method === 'POST') {
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > MAX_BODY) return send(res, 413, { error: { message: 'İstek çok büyük' } }); chunks.push(c); }
      body = Buffer.concat(chunks);
    }
    const up = await fetch(UPSTREAM + url.pathname, {
      method: req.method,
      headers: { 'Authorization': 'Bearer ' + NVIDIA_KEY, 'Content-Type': 'application/json', 'Accept': req.headers.accept || '*/*' },
      body
    });
    res.writeHead(up.status, { ...cors, 'Content-Type': up.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    if (!up.body) return res.end();
    Readable.fromWeb(up.body).on('error', () => res.end()).pipe(res);
    req.on('close', () => res.destroy());
  } catch (e) {
    send(res, 502, { error: { message: 'Üst sunucuya ulaşılamadı' } });
  }
}).listen(PORT, () => console.log('Proxy hazır:', 
                  PORT));
