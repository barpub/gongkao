import { randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { imageProcessor } from './images.js';
import { ApiError, sha256, type Account, type Database } from './model.js';
import type { JsonStore } from './store.js';
import { text } from './validation.js';

const OTP_TTL_MS = 5 * 60_000;
const OTP_MAX_ATTEMPTS = 5;
const CAPTCHA_TTL_MS = 5 * 60_000;
const CAPTCHA_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const SEND_COOLDOWN_MS = 30_000;
const IP_WINDOW_MS = 60_000;
const IP_MAX_SENDS = 10;

const send = z.object({ phone: z.string().trim().regex(/^1[3-9]\d{9}$/, '请填写有效的手机号码') });
const login = send.extend({ code: z.string().trim().regex(/^\d{6}$/, '请输入 6 位数字验证码') });
const usernameSchema = z
  .string()
  .trim()
  .min(3, '账号长度需为 3~32 位')
  .max(32, '账号长度需为 3~32 位')
  .regex(/^[A-Za-z0-9._@-]+$/, '账号仅支持字母、数字及 . _ @ -');
const passwordLoginSchema = z.object({
  username: usernameSchema,
  password: z.string().min(1, '请输入密码').max(128),
  captchaId: z.string().trim().min(8, '请先刷新图形验证码').max(80),
  captchaCode: z.string().trim().min(4, '请输入 4 位图形验证码').max(8),
});
const registerSchema = z.object({
  username: usernameSchema,
  password: z.string().min(6, '密码长度至少为 6 位').max(64, '密码长度不能超过 64 位'),
  nickname: z.string().trim().max(30, '昵称最多 30 个字符').optional(),
  captchaId: z.string().trim().min(8, '请先刷新图形验证码').max(80),
  captchaCode: z.string().trim().min(4, '请输入 4 位图形验证码').max(8),
});
const adminLogin = z.object({
  phone: z.string().trim().min(2, '请填写有效的管理员账号').max(64).regex(/^[A-Za-z0-9._@-]+$/, '管理员账号仅支持字母、数字及 . _ @ -'),
  password: z.string().min(1, '请输入管理员密码').max(128),
});
const profile = z.strictObject({
  nickname: text.max(50).optional(),
  examGoal: z.string().trim().max(200).optional(),
  autoSync: z.boolean().optional(),
});

interface OtpRecord {
  hash: string;
  expiresAt: number;
  attempts: number;
  sentAt: number;
}

interface CaptchaRecord {
  answer: string;
  expiresAt: number;
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actual = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function renderCaptchaSvg(code: string): Buffer {
  const palette = ['#FB7299', '#00AEEC', '#6366F1', '#10B981', '#F59E0B', '#EC4899', '#0284C7'];
  const lines = Array.from({ length: 5 }, () => {
    const x1 = randomInt(0, 35);
    const y1 = randomInt(4, 38);
    const x2 = randomInt(85, 120);
    const y2 = randomInt(4, 38);
    const color = palette[randomInt(0, palette.length)];
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-opacity="0.32" stroke-width="1.4" />`;
  }).join('');
  const dots = Array.from({ length: 18 }, () => {
    const cx = randomInt(4, 116);
    const cy = randomInt(4, 38);
    const color = palette[randomInt(0, palette.length)];
    return `<circle cx="${cx}" cy="${cy}" r="1.2" fill="${color}" fill-opacity="0.35" />`;
  }).join('');
  const chars = [...code]
    .map((ch, idx) => {
      const x = 16 + idx * 24 + randomInt(-2, 3);
      const y = 28 + randomInt(-3, 4);
      const rot = randomInt(-18, 19);
      const color = palette[randomInt(0, palette.length)];
      return `<text x="${x}" y="${y}" fill="${color}" font-family="Verdana,Arial,sans-serif" font-size="22" font-weight="700" transform="rotate(${rot} ${x} ${y})">${ch}</text>`;
    })
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="42" viewBox="0 0 120 42"><rect width="120" height="42" rx="8" fill="#F6F7F8"/>${lines}${dots}${chars}</svg>`;
  return Buffer.from(svg, 'utf8');
}

export function extractBearer(req: Request): string | undefined {
  return req.get('authorization')?.match(/^Bearer ([\w-]{43})$/i)?.[1];
}

export function account(req: Request, db: Database): Account {
  const token = extractBearer(req);
  if (!token) throw new ApiError(401, '请先登录账号');
  const hash = sha256(token);
  const now = Date.now();
  const result = db.accounts.find(row => row.sessions.some(session => session.hash === hash && session.expiresAt > now));
  if (!result) throw new ApiError(401, '登录状态已过期，请重新登录');
  return result;
}

export function authRoutes(store: JsonStore, env: NodeJS.ProcessEnv = process.env) {
  const router = Router();
  const otps = new Map<string, OtpRecord>();
  const captchas = new Map<string, CaptchaRecord>();
  const ipWindow = new Map<string, number[]>();
  const adminFailByIp = new Map<string, number[]>();
  const passFailByKey = new Map<string, number[]>();
  const demoMode = env.AUTH_DEMO_MODE === 'true' || (env.AUTH_DEMO_MODE !== 'false' && env.NODE_ENV !== 'production');
  const rateLimitEnabled = env.AUTH_DISABLE_RATE_LIMIT !== 'true';
  const adminPhones = (env.ADMIN_PHONES || '').split(',').map(p => p.trim()).filter(Boolean);
  const adminPassword = (env.ADMIN_PASSWORD || '').trim();

  const prune = (now: number) => {
    for (const [key, rec] of otps) {
      if (rec.expiresAt <= now) otps.delete(key);
    }
    for (const [key, rec] of captchas) {
      if (rec.expiresAt <= now) captchas.delete(key);
    }
    for (const [ip, hits] of ipWindow) {
      const recent = hits.filter(ts => now - ts < IP_WINDOW_MS);
      if (recent.length) ipWindow.set(ip, recent);
      else ipWindow.delete(ip);
    }
  };

  const verifyCaptchaOrThrow = (captchaId: string, captchaCode: string, now: number) => {
    prune(now);
    const rec = captchas.get(captchaId);
    // Single-use captcha: delete immediately regardless of outcome to stop brute-force reuse.
    captchas.delete(captchaId);
    if (!rec || rec.expiresAt <= now) {
      throw new ApiError(400, '图形验证码已过期，请点击图片刷新');
    }
    if (rec.answer !== captchaCode.trim().toUpperCase()) {
      throw new ApiError(400, '图形验证码错误，请重试');
    }
  };

  router.get('/auth/captcha', async (req, res) => {
    const now = Date.now();
    prune(now);
    if (captchas.size >= 500) {
      const first = captchas.keys().next().value;
      if (first) captchas.delete(first);
    }
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += CAPTCHA_CHARS[randomInt(0, CAPTCHA_CHARS.length)];
    }
    const captchaId = randomBytes(16).toString('base64url');
    const svg = renderCaptchaSvg(code);
    const png = req.query.format === 'png' ? await (await imageProcessor())(svg, { density: 144 }).png().toBuffer() : undefined;
    captchas.set(captchaId, { answer: code, expiresAt: now + CAPTCHA_TTL_MS });
    res.json({
      captchaId,
      ...(png ? { pngDataUrl: 'data:image/png;base64,' + png.toString('base64') }
        : { svgDataUrl: 'data:image/svg+xml;base64,' + svg.toString('base64') }),
      expiresInSec: Math.round(CAPTCHA_TTL_MS / 1000),
    });
  });

  router.post('/auth/register', async (req, res) => {
    const { username, password, nickname, captchaId, captchaCode } = registerSchema.parse(req.body);
    const now = Date.now();
    verifyCaptchaOrThrow(captchaId, captchaCode, now);

    const normalized = username.trim();
    if (adminPhones.some(a => a.toLowerCase() === normalized.toLowerCase())) {
      throw new ApiError(409, '该账号已被保留，请更换其他账号名');
    }
    if (store.data.accounts.some(a => a.user.phone.toLowerCase() === normalized.toLowerCase())) {
      throw new ApiError(409, '该账号已注册，请直接切换到登录');
    }

    const pwHash = hashPassword(password);
    const token = randomBytes(32).toString('base64url');
    const user = await store.updateActivity('accounts', db => {
      if (db.accounts.some(a => a.user.phone.toLowerCase() === normalized.toLowerCase())) {
        throw new ApiError(409, '该账号已注册，请直接切换到登录');
      }
      const row: Account = {
        user: {
          id: randomUUID(),
          phone: normalized,
          nickname: nickname?.trim() || normalized,
          examGoal: '2027国考 · 行测+申论',
          studyDays: 1,
          studyHours: 0,
          wechatBound: false,
          autoSync: true,
        },
        passwordHash: pwHash,
        sessions: [{ hash: sha256(token), expiresAt: now + 30 * 86400_000 }],
        history: [],
        notes: [],
        wrongbook: [],
      };
      db.accounts.push(row);
      return row.user;
    });

    res.status(201).json({ token, user, isAdmin: false });
  });

  router.post('/auth/password-login', async (req, res) => {
    const { username, password, captchaId, captchaCode } = passwordLoginSchema.parse(req.body);
    const now = Date.now();
    verifyCaptchaOrThrow(captchaId, captchaCode, now);

    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${ip}:${username.toLowerCase()}`;
    const fails = (passFailByKey.get(key) ?? []).filter(ts => now - ts < 5 * 60_000);
    if (rateLimitEnabled && fails.length >= 6) {
      throw new ApiError(429, '密码错误次数过多，请 5 分钟后再试');
    }

    // Support admin account login seamlessly through the standard password + captcha form too.
    const isConfiguredAdmin = adminPhones.includes(username) && Boolean(adminPassword);
    if (isConfiguredAdmin) {
      const actual = Buffer.from(sha256(password), 'hex');
      const expected = Buffer.from(sha256(adminPassword), 'hex');
      const okPass = actual.length === expected.length && timingSafeEqual(actual, expected);
      if (!okPass) {
        fails.push(now);
        passFailByKey.set(key, fails);
        throw new ApiError(401, '账号或密码错误');
      }
      passFailByKey.delete(key);
      const token = randomBytes(32).toString('base64url');
      const user = await store.updateActivity('accounts', db => {
        let row = db.accounts.find(item => item.user.phone === username);
        if (!row) {
          row = {
            user: {
              id: randomUUID(),
              phone: username,
              nickname: '站点管理员',
              examGoal: '网盘分享与课程后台管理',
              studyDays: 1,
              studyHours: 0,
              wechatBound: false,
              autoSync: true,
            },
            sessions: [],
            history: [],
            notes: [],
            wrongbook: [],
          };
          db.accounts.push(row);
        }
        row.sessions = row.sessions.filter(session => session.expiresAt > now).slice(-7);
        row.sessions.push({ hash: sha256(token), expiresAt: now + 30 * 86400_000 });
        return row.user;
      });
      res.json({ token, user, isAdmin: true });
      return;
    }

    const matched = store.data.accounts.find(a => a.user.phone.toLowerCase() === username.toLowerCase());
    if (!matched || !matched.passwordHash || !verifyPassword(password, matched.passwordHash)) {
      fails.push(now);
      passFailByKey.set(key, fails);
      throw new ApiError(401, '账号或密码错误（新用户请先点击上方「注册新账号」）');
    }
    passFailByKey.delete(key);

    const token = randomBytes(32).toString('base64url');
    const user = await store.updateActivity('accounts', db => {
      const row = db.accounts.find(a => a.user.id === matched.user.id);
      if (!row) throw new ApiError(401, '账号不存在');
      row.sessions = row.sessions.filter(session => session.expiresAt > now).slice(-7);
      row.sessions.push({ hash: sha256(token), expiresAt: now + 30 * 86400_000 });
      return row.user;
    });
    res.json({ token, user, isAdmin: adminPhones.includes(user.phone) });
  });

  router.post('/auth/send-code', (req, res) => {
    const { phone } = send.parse(req.body);
    const now = Date.now();
    prune(now);

    if (rateLimitEnabled) {
      const existing = otps.get(phone);
      if (existing && now - existing.sentAt < SEND_COOLDOWN_MS) {
        throw new ApiError(429, '验证码发送过于频繁，请 30 秒后再试');
      }
      const ip = req.ip || req.socket.remoteAddress || 'unknown';
      const hits = (ipWindow.get(ip) ?? []).filter(ts => now - ts < IP_WINDOW_MS);
      if (hits.length >= IP_MAX_SENDS) {
        throw new ApiError(429, '当前网络请求过于频繁，请稍后再试');
      }
      hits.push(now);
      ipWindow.set(ip, hits);
    }

    const code = String(randomInt(100_000, 1_000_000));
    otps.set(phone, { hash: sha256(`${phone}:${code}`), expiresAt: now + OTP_TTL_MS, attempts: 0, sentAt: now });
    res.json(demoMode ? { ok: true, demoCode: code } : { ok: true });
  });

  router.post('/auth/login', async (req, res) => {
    const { phone, code } = login.parse(req.body);
    const now = Date.now();
    prune(now);
    const record = otps.get(phone);
    if (!record || record.expiresAt <= now) {
      otps.delete(phone);
      throw new ApiError(401, '验证码已过期或未获取，请重新获取');
    }
    if (record.attempts >= OTP_MAX_ATTEMPTS) {
      otps.delete(phone);
      throw new ApiError(429, '验证码尝试次数过多，请重新获取');
    }
    if (record.hash !== sha256(`${phone}:${code}`)) {
      record.attempts += 1;
      if (record.attempts >= OTP_MAX_ATTEMPTS) otps.delete(phone);
      throw new ApiError(401, '验证码错误');
    }
    // Single-use OTP: invalidate immediately upon successful verification.
    otps.delete(phone);

    const token = randomBytes(32).toString('base64url');
    const user = await store.updateActivity('accounts', db => {
      let row = db.accounts.find(item => item.user.phone === phone);
      if (!row) {
        row = {
          user: {
            id: randomUUID(),
            phone,
            nickname: `考生${phone.slice(-4)}`,
            examGoal: '2026国考 · 行测+申论',
            studyDays: 1,
            studyHours: 0,
            wechatBound: false,
            autoSync: true,
          },
          sessions: [],
          history: [],
          notes: [],
          wrongbook: [],
        };
        db.accounts.push(row);
      }
      row.sessions = row.sessions.filter(session => session.expiresAt > now).slice(-7);
      row.sessions.push({ hash: sha256(token), expiresAt: now + 30 * 86400_000 });
      return row.user;
    });
    res.json({ token, user, isAdmin: adminPhones.includes(user.phone) });
  });

  router.post('/auth/admin-login', async (req, res) => {
    const { phone, password } = adminLogin.parse(req.body);
    const now = Date.now();
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const fails = (adminFailByIp.get(ip) ?? []).filter(ts => now - ts < 5 * 60_000);
    if (rateLimitEnabled && fails.length >= 10) {
      throw new ApiError(429, '管理员密码错误次数过多，请 5 分钟后再试');
    }
    if (!adminPhones.length || !adminPassword) {
      throw new ApiError(403, '服务器尚未配置管理员账号或密码（请检查 backend/.env 中的 ADMIN_PHONES 与 ADMIN_PASSWORD）');
    }
    const okPhone = adminPhones.includes(phone);
    const actual = Buffer.from(sha256(password), 'hex');
    const expected = Buffer.from(sha256(adminPassword), 'hex');
    const okPass = actual.length === expected.length && timingSafeEqual(actual, expected);
    if (!okPhone || !okPass) {
      fails.push(now);
      adminFailByIp.set(ip, fails);
      throw new ApiError(401, '管理员账号或密码错误');
    }
    adminFailByIp.delete(ip);

    const token = randomBytes(32).toString('base64url');
    const user = await store.updateActivity('accounts', db => {
      let row = db.accounts.find(item => item.user.phone === phone);
      if (!row) {
        row = {
          user: {
            id: randomUUID(),
            phone,
            nickname: '站点管理员',
            examGoal: '网盘分享与课程后台管理',
            studyDays: 1,
            studyHours: 0,
            wechatBound: false,
            autoSync: true,
          },
          sessions: [],
          history: [],
          notes: [],
          wrongbook: [],
        };
        db.accounts.push(row);
      }
      row.sessions = row.sessions.filter(session => session.expiresAt > now).slice(-7);
      row.sessions.push({ hash: sha256(token), expiresAt: now + 30 * 86400_000 });
      return row.user;
    });
    res.json({ token, user, isAdmin: true });
  });

  router.post('/auth/logout', async (req, res) => {
    const token = extractBearer(req);
    if (token) {
      const hash = sha256(token);
      await store.updateActivity('accounts', db => {
        for (const row of db.accounts) {
          row.sessions = row.sessions.filter(session => session.hash !== hash);
        }
      });
    }
    res.json({ ok: true });
  });

  router.get('/user/me', (req, res) => {
    const user = account(req, store.data).user;
    res.json({ user, isAdmin: adminPhones.includes(user.phone) });
  });

  router.put('/user/profile', async (req, res) => {
    const changes = profile.parse(req.body);
    const user = await store.updateActivity('accounts', db => Object.assign(account(req, db).user, changes));
    res.json({ user });
  });

  router.get('/user/backup', (req, res) => {
    const { user, history, notes, wrongbook, answers } = account(req, store.data);
    res.json({ schema: 'kaogong-user-backup/v1', exportedAt: new Date().toISOString(), user, history, notes, wrongbook, answers });
  });
  return router;
}
