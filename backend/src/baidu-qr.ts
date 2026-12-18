import { ApiError } from './model.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const SESSION_TTL_MS = 5 * 60_000;

interface QrSession {
  sign: string;
  createdAt: number;
}

const sessions = new Map<string, QrSession>();

function pruneSessions() {
  const now = Date.now();
  for (const [key, item] of sessions) {
    if (now - item.createdAt > SESSION_TTL_MS) sessions.delete(key);
  }
  if (sessions.size > 30) {
    const oldest = [...sessions.values()].sort((a, b) => a.createdAt - b.createdAt).slice(0, sessions.size - 30);
    for (const item of oldest) sessions.delete(item.sign);
  }
}

function collectCookies(headers: Headers, jar: Map<string, string>) {
  const raw = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  for (const line of raw) {
    const first = line.split(';')[0]?.trim();
    if (!first) continue;
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const val = first.slice(eq + 1).trim();
    if (val && val !== 'deleted') jar.set(name, val);
  }
}

export function parseCookieString(raw: string): Map<string, string> {
  const jar = new Map<string, string>();
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (name && val && val !== 'deleted') jar.set(name, val);
  }
  return jar;
}

export function serializeCookieJar(jar: Map<string, string>): string {
  const preferred = ['BDUSS', 'BDUSS_BFESS', 'STOKEN', 'PANPSC', 'PTOKEN', 'PTOKEN_BFESS', 'BAIDUID', 'BAIDUID_BFESS'];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const key of preferred) {
    const val = jar.get(key);
    if (val) {
      out.push(`${key}=${val}`);
      seen.add(key);
    }
  }
  for (const [key, val] of jar.entries()) {
    if (!seen.has(key) && val) out.push(`${key}=${val}`);
  }
  return out.join('; ');
}

/**
 * Baidu QR login (passport.baidu.com) issues a passport-scoped STOKEN that pan.baidu.com APIs reject
 * with errno=-6 / errno=71. Dropping the passport STOKEN and following the pan.baidu.com/disk/main
 * -> passport/v3/login/api/auth?tpl=netdisk -> pan.baidu.com/disk/main redirect chain exchanges BDUSS
 * for a genuine pan.baidu.com STOKEN and PANPSC cookie.
 */
export async function exchangeNetdiskCookie(rawCookie: string): Promise<string> {
  const jar = parseCookieString(rawCookie);
  const bduss = jar.get('BDUSS') || jar.get('BDUSS_BFESS');
  if (!bduss) return rawCookie;
  jar.set('BDUSS', bduss);
  // Drop any passport-scoped STOKEN so pan.baidu.com redirects through tpl=netdisk auth to mint its own.
  jar.delete('STOKEN');
  jar.delete('PANPSC');

  let url = 'https://pan.baidu.com/disk/main';
  for (let hop = 0; hop < 8; hop++) {
    const res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Cookie: serializeCookieJar(jar),
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    collectCookies(res.headers, jar);
    const loc = res.headers.get('location');
    await res.body?.cancel();
    if (res.status >= 300 && res.status < 400 && loc) {
      url = new URL(loc, url).toString();
    } else {
      break;
    }
  }
  return serializeCookieJar(jar);
}

export async function startBaiduQrLogin(): Promise<{ sign: string; qrImageDataUrl: string; expiresInSec: number }> {
  pruneSessions();
  const tt = Date.now();
  const res = await fetch(`https://passport.baidu.com/v2/api/getqrcode?lp=pc&qrloginfrom=pc&apiver=v3&tt=${tt}`, {
    headers: { 'User-Agent': UA, Referer: 'https://pan.baidu.com/' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new ApiError(502, `无法连接百度扫码接口 (HTTP ${res.status})`);
  const data = (await res.json()) as { errno?: number; sign?: string; imgurl?: string };
  if (data.errno !== 0 || !data.sign || !data.imgurl) {
    throw new ApiError(502, '百度登录二维码生成失败，请稍后重试');
  }

  const qrUrl = data.imgurl.startsWith('http') ? data.imgurl : `https://${data.imgurl}`;
  const imgRes = await fetch(qrUrl, {
    headers: { 'User-Agent': UA, Referer: 'https://pan.baidu.com/' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!imgRes.ok) throw new ApiError(502, '读取百度二维码图片失败');
  const buf = Buffer.from(await imgRes.arrayBuffer());
  const mime = imgRes.headers.get('content-type') || 'image/png';

  sessions.set(data.sign, { sign: data.sign, createdAt: Date.now() });
  return {
    sign: data.sign,
    qrImageDataUrl: `data:${mime};base64,${buf.toString('base64')}`,
    expiresInSec: Math.round(SESSION_TTL_MS / 1000),
  };
}

export async function pollBaiduQrLogin(sign: string): Promise<{
  status: 'waiting' | 'scanned' | 'confirmed' | 'expired';
  message: string;
  cookie?: string;
}> {
  pruneSessions();
  const session = sessions.get(sign);
  if (!session) {
    return { status: 'expired', message: '二维码已过期，请重新生成' };
  }

  const tt = Date.now();
  let rawText = '';
  try {
    const res = await fetch(
      `https://passport.baidu.com/channel/unicast?channel_id=${encodeURIComponent(sign)}&tpl=netdisk&apiver=v3&tt=${tt}`,
      {
        headers: { 'User-Agent': UA, Referer: 'https://pan.baidu.com/' },
        signal: AbortSignal.timeout(4500),
      },
    );
    rawText = await res.text();
  } catch (err) {
    const name = (err as Error)?.name || '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      return { status: 'waiting', message: '等待手机百度网盘 / 百度 App 扫码...' };
    }
    throw new ApiError(502, `轮询百度扫码状态失败：${(err as Error).message}`);
  }

  let parsed: { errno?: number; channel_v?: string };
  try {
    const cleaned = rawText.trim().replace(/^[a-zA-Z0-9_]+\(([\s\S]*)\);?$/, '$1');
    parsed = JSON.parse(cleaned) as { errno?: number; channel_v?: string };
  } catch {
    return { status: 'waiting', message: '等待扫码中...' };
  }

  if (parsed.errno === 1) {
    return { status: 'waiting', message: '请使用手机百度网盘或百度 App 扫描二维码' };
  }
  if (parsed.errno !== 0 || !parsed.channel_v) {
    sessions.delete(sign);
    return { status: 'expired', message: '二维码已失效，请重新生成' };
  }

  let payload: { status?: number; v?: string };
  try {
    payload = JSON.parse(parsed.channel_v) as { status?: number; v?: string };
  } catch {
    return { status: 'waiting', message: '等待扫码中...' };
  }

  if (payload.status === 1) {
    return { status: 'scanned', message: '已扫码！请在手机上点击「确认登录」' };
  }
  if (payload.status === 2) {
    sessions.delete(sign);
    return { status: 'expired', message: '已在手机端取消登录，请重新生成二维码' };
  }
  if (payload.status !== 0 || !payload.v) {
    return { status: 'waiting', message: '等待扫码确认...' };
  }

  // Exchange the QR login token for real BDUSS + STOKEN cookies.
  const jar = new Map<string, string>();
  const loginRes = await fetch(
    `https://passport.baidu.com/v3/login/main/qrbdusslogin?v=${tt}&bduss=${encodeURIComponent(payload.v)}&u=${encodeURIComponent('https://pan.baidu.com/disk/main')}&loginVersion=v4&qrcode=1&tpl=netdisk&apiver=v3&tt=${tt}`,
    {
      headers: { 'User-Agent': UA, Referer: 'https://pan.baidu.com/' },
      redirect: 'manual',
      signal: AbortSignal.timeout(12_000),
    },
  );
  collectCookies(loginRes.headers, jar);

  const bduss = jar.get('BDUSS') || payload.v;
  jar.set('BDUSS', bduss);

  // Exchange BDUSS via pan.baidu.com/disk/main redirect chain to mint real pan.baidu.com STOKEN & PANPSC.
  let cookie = serializeCookieJar(jar);
  try {
    cookie = await exchangeNetdiskCookie(cookie);
  } catch {
    // Keep collected cookies if pan.baidu.com is temporarily unreachable
  }

  sessions.delete(sign);

  return {
    status: 'confirmed',
    cookie: cookie || `BDUSS=${bduss}`,
    message: '百度网盘扫码登录成功，已自动保存并开启站内 M3U8 流畅播放！',
  };
}
