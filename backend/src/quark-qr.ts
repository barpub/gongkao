import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { ApiError } from './model.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const SESSION_TTL_MS = 5 * 60_000;
const CLIENT_ID = '532';

interface QuarkQrSession {
  token: string;
  createdAt: number;
}

const sessions = new Map<string, QuarkQrSession>();

function pruneSessions() {
  const now = Date.now();
  for (const [key, item] of sessions) {
    if (now - item.createdAt > SESSION_TTL_MS) sessions.delete(key);
  }
  if (sessions.size > 30) {
    const oldest = [...sessions.values()].sort((a, b) => a.createdAt - b.createdAt).slice(0, sessions.size - 30);
    for (const item of oldest) sessions.delete(item.token);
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

function serializeJar(jar: Map<string, string>): string {
  const preferred = ['__pus', '__puus', '__kp', '__kps', '__ktd', '__uid', 'b-user-id'];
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

export async function startQuarkQrLogin(): Promise<{
  sign: string;
  qrImageDataUrl: string;
  expiresInSec: number;
}> {
  pruneSessions();
  const reqId = randomUUID();
  const url = `https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin?client_id=${CLIENT_ID}&v=1.2&request_id=${encodeURIComponent(reqId)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://pan.quark.cn/' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new ApiError(502, `无法连接夸克扫码接口 (HTTP ${res.status})`);
  const data = (await res.json().catch(() => ({}))) as {
    status?: number;
    message?: string;
    data?: { members?: { token?: string } };
  };
  const token = data.data?.members?.token;
  if (data.status !== 2000000 || !token) {
    throw new ApiError(502, `夸克登录二维码生成失败：${data.message || '请稍后重试'}`);
  }

  const scanUrl =
    `https://su.quark.cn/4_eMHBJ?token=${encodeURIComponent(token)}&client_id=${CLIENT_ID}` +
    `&ssb=weblogin&uc_param_str=&uc_biz_str=S%3Acustom%7COPT%3ASAREA%400%7COPT%3AIMMERSIVE%401%7COPT%3ABACK_BTN_STYLE%400`;
  const qrImageDataUrl = await QRCode.toDataURL(scanUrl, {
    width: 240,
    margin: 2,
    color: { dark: '#18191C', light: '#FFFFFF' },
  });

  sessions.set(token, { token, createdAt: Date.now() });
  return {
    sign: token,
    qrImageDataUrl,
    expiresInSec: Math.round(SESSION_TTL_MS / 1000),
  };
}

export async function pollQuarkQrLogin(sign: string): Promise<{
  status: 'waiting' | 'scanned' | 'confirmed' | 'expired';
  message: string;
  cookie?: string;
}> {
  pruneSessions();
  const session = sessions.get(sign);
  if (!session) {
    return { status: 'expired', message: '二维码已过期，请重新生成' };
  }

  const reqId = randomUUID();
  const pollUrl =
    `https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken?client_id=${CLIENT_ID}&v=1.2` +
    `&token=${encodeURIComponent(sign)}&request_id=${encodeURIComponent(reqId)}`;

  let data: {
    status?: number;
    message?: string;
    data?: { members?: { service_ticket?: string } };
  };
  try {
    const res = await fetch(pollUrl, {
      headers: { 'User-Agent': UA, Referer: 'https://pan.quark.cn/' },
      signal: AbortSignal.timeout(8_000),
    });
    data = (await res.json().catch(() => ({}))) as typeof data;
  } catch (err) {
    const name = (err as Error)?.name || '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      return { status: 'waiting', message: '等待手机夸克 APP 扫码...' };
    }
    throw new ApiError(502, `轮询夸克扫码状态失败：${(err as Error).message}`);
  }

  if (data.status === 50004001) {
    return { status: 'waiting', message: '等待手机夸克 APP 扫码...' };
  }
  if (data.status === 50004002) {
    sessions.delete(sign);
    return { status: 'expired', message: '二维码已过期，请重新生成' };
  }
  if (data.status === 2000000 && data.data?.members?.service_ticket) {
    const st = data.data.members.service_ticket;
    const jar = new Map<string, string>();

    // Step 1: Exchange service_ticket on pan.quark.cn to obtain __pus / __kp / __uid cookies
    const infoRes = await fetch(
      `https://pan.quark.cn/account/info?st=${encodeURIComponent(st)}&lw=scan`,
      {
        headers: { 'User-Agent': UA, Referer: 'https://pan.quark.cn/' },
        redirect: 'manual',
        signal: AbortSignal.timeout(12_000),
      },
    );
    collectCookies(infoRes.headers, jar);
    await infoRes.body?.cancel();

    // Step 2: Touch drive-pc.quark.cn config & member endpoints to mint __puus drive session cookie
    for (const ep of [
      'https://drive-pc.quark.cn/1/clouddrive/config?pr=ucpro&fr=pc&uc_param_str=',
      'https://drive-pc.quark.cn/1/clouddrive/member?pr=ucpro&fr=pc&uc_param_str=&fetch_subscribe=true',
    ]) {
      const r = await fetch(ep, {
        headers: {
          'User-Agent': UA,
          Referer: 'https://pan.quark.cn/',
          Origin: 'https://pan.quark.cn',
          Cookie: serializeJar(jar),
        },
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null);
      if (r) {
        collectCookies(r.headers, jar);
        await r.body?.cancel();
      }
    }

    const cookie = serializeJar(jar);
    sessions.delete(sign);
    if (!cookie || (!jar.has('__pus') && !jar.has('__puus') && !jar.has('__kp'))) {
      throw new ApiError(502, '夸克扫码确认成功但未获取到有效会话 Cookie，请重试或手动粘贴 Cookie');
    }

    return {
      status: 'confirmed',
      message: '夸克网盘扫码登录成功！已自动配置并启用站内低码率 M3U8 流畅播放',
      cookie,
    };
  }

  return { status: 'waiting', message: '请在手机夸克 APP 中确认登录...' };
}
