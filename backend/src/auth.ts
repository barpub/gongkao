import { randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { ApiError, sha256, type Account, type Database } from './model.js';
import type { JsonStore } from './store.js';
import { text } from './validation.js';

const OTP_TTL_MS = 5 * 60_000;
const OTP_MAX_ATTEMPTS = 5;
const SEND_COOLDOWN_MS = 30_000;
const IP_WINDOW_MS = 60_000;
const IP_MAX_SENDS = 10;

const send = z.object({ phone: z.string().trim().regex(/^1[3-9]\d{9}$/, '请填写有效的手机号码') });
const login = send.extend({ code: z.string().trim().regex(/^\d{6}$/, '请输入 6 位数字验证码') });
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

export function extractBearer(req: Request): string | undefined {
  return req.get('authorization')?.match(/^Bearer ([\w-]{43})$/i)?.[1];
}

export function account(req: Request, db: Database): Account {
  const token = extractBearer(req);
  if (!token) throw new ApiError(401, '请先使用手机号登录');
  const hash = sha256(token);
  const now = Date.now();
  const result = db.accounts.find(row => row.sessions.some(session => session.hash === hash && session.expiresAt > now));
  if (!result) throw new ApiError(401, '登录状态已过期，请重新登录');
  return result;
}

export function authRoutes(store: JsonStore, env: NodeJS.ProcessEnv = process.env) {
  const router = Router();
  const otps = new Map<string, OtpRecord>();
  const ipWindow = new Map<string, number[]>();
  const adminFailByIp = new Map<string, number[]>();
  const demoMode = env.AUTH_DEMO_MODE === 'true' || (env.AUTH_DEMO_MODE !== 'false' && env.NODE_ENV !== 'production');
  const rateLimitEnabled = env.AUTH_DISABLE_RATE_LIMIT !== 'true';
  const adminPhones = (env.ADMIN_PHONES || '').split(',').map(p => p.trim()).filter(Boolean);
  const adminPassword = (env.ADMIN_PASSWORD || '').trim();

  const prune = (now: number) => {
    for (const [key, rec] of otps) {
      if (rec.expiresAt <= now) otps.delete(key);
    }
    for (const [ip, hits] of ipWindow) {
      const recent = hits.filter(ts => now - ts < IP_WINDOW_MS);
      if (recent.length) ipWindow.set(ip, recent);
      else ipWindow.delete(ip);
    }
  };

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
    const user = await store.update(db => {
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
    const user = await store.update(db => {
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
      await store.update(db => {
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
    const user = await store.update(db => Object.assign(account(req, db).user, changes));
    res.json({ user });
  });

  router.get('/user/backup', (req, res) => {
    const { user, history, notes, wrongbook } = account(req, store.data);
    res.json({ schema: 'kaogong-user-backup/v1', exportedAt: new Date().toISOString(), user, history, notes, wrongbook });
  });
  return router;
}
