import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { RuntimeCloudConfig } from './cloud-config.js';
import { ApiError } from './model.js';
import type { EmbeddedOpenlistStatus, OpenlistStorageItem } from './types.js';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '../..');
const openlistDir = join(projectRoot, 'openlist');
const openlistDataDir = join(openlistDir, 'data');
const openlistBin = join(openlistDir, process.platform === 'win32' ? 'openlist.exe' : 'openlist');

export class EmbeddedOpenlist {
  readonly enabled: boolean;
  readonly port: number;
  private readonly adminPassword: string;
  private readonly publicUrl?: string;
  private child?: ChildProcess;
  private jwtToken = '';
  private lastError?: string;
  private starting?: Promise<void>;

  constructor(env: NodeJS.ProcessEnv, private readonly cloudConfig: RuntimeCloudConfig) {
    this.enabled = env.EMBEDDED_OPENLIST === 'true';
    this.port = Number(env.EMBEDDED_OPENLIST_PORT || 5244);
    this.adminPassword = (env.OPENLIST_ADMIN_PASSWORD || env.ADMIN_PASSWORD || 'Kaogong@2027').trim();
    this.publicUrl = env.PUBLIC_OPENLIST_URL?.trim().replace(/\/+$/, '') || undefined;
  }

  get installed(): boolean {
    return existsSync(openlistBin);
  }

  get running(): boolean {
    return Boolean(this.child && !this.child.killed && this.child.exitCode === null);
  }

  get internalUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  get displayUrl(): string {
    return this.publicUrl || `http://localhost:${this.port}`;
  }

  private async isAlive(): Promise<boolean> {
    try {
      const res = await fetch(`${this.internalUrl}/api/public/settings`, { signal: AbortSignal.timeout(1500) });
      return res.ok;
    } catch {
      return false;
    }
  }

  private async readPermanentToken(): Promise<string | undefined> {
    try {
      const { stdout, stderr } = await execFileAsync(openlistBin, ['admin', 'token', '--data', openlistDataDir], {
        cwd: openlistDir,
        timeout: 10_000,
        windowsHide: true,
      });
      const combined = `${stdout}\n${stderr}`;
      const match = combined.match(/Admin token:\s*([A-Za-z0-9_-]+)/i);
      return match?.[1]?.trim();
    } catch {
      return undefined;
    }
  }

  private async ensureAdminPassword(): Promise<void> {
    try {
      await execFileAsync(openlistBin, ['admin', 'set', this.adminPassword, '--data', openlistDataDir], {
        cwd: openlistDir,
        timeout: 12_000,
        windowsHide: true,
      });
    } catch {
      // ignore if DB not yet initialized
    }
  }

  private async loginAdmin(): Promise<string> {
    // 1. Prefer OpenList's permanent admin API token (never expires).
    const perm = await this.readPermanentToken();
    if (perm) {
      this.jwtToken = perm;
      this.cloudConfig.setEmbeddedOpenlist(this.internalUrl, perm);
      return perm;
    }
    // 2. Fallback to JWT login; if first-run random password mismatches, sync password once and retry.
    const tryLogin = async () => {
      const res = await fetch(`${this.internalUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: this.adminPassword }),
        signal: AbortSignal.timeout(8000),
      });
      return (await res.json()) as { code?: number; message?: string; data?: { token?: string } };
    };
    let json = await tryLogin();
    if (json.code !== 200 || !json.data?.token) {
      await this.ensureAdminPassword();
      json = await tryLogin();
    }
    if (json.code !== 200 || !json.data?.token) {
      throw new Error(json.message || '内置 OpenList 管理员自动登录失败');
    }
    this.jwtToken = json.data.token;
    this.cloudConfig.setEmbeddedOpenlist(this.internalUrl, this.jwtToken);
    return this.jwtToken;
  }

  private async apiRequest<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
    if (!(await this.isAlive())) {
      throw new ApiError(503, '内置 OpenList 尚未启动，请点击「启动内置 OpenList」');
    }
    if (!this.jwtToken) {
      await this.loginAdmin();
    }
    const call = async (token: string) => {
      const res = await fetch(`${this.internalUrl}${path}`, {
        method: init?.method || 'GET',
        headers: {
          Authorization: token,
          ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(12_000),
      });
      return (await res.json()) as { code?: number; message?: string; data?: T };
    };
    let json = await call(this.jwtToken);
    if (json.code === 401) {
      const fresh = await this.loginAdmin();
      json = await call(fresh);
    }
    if (json.code !== 200) {
      throw new ApiError(502, `内置 OpenList 操作失败：${json.message || '未知错误'}`);
    }
    return json.data as T;
  }

  async start(): Promise<void> {
    if (this.starting) return this.starting;
    this.starting = this.doStart().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private childEnv(): NodeJS.ProcessEnv {
    const clean: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('OPENLIST_') && !k.startsWith('ALIST_')) {
        clean[k] = v;
      }
    }
    clean.OPENLIST_ADMIN_PASSWORD = this.adminPassword;
    clean.OPENLIST_HTTP_PORT = String(this.port);
    return clean;
  }

  private async spawnAndWait(): Promise<boolean> {
    const child = spawn(openlistBin, ['server', '--data', openlistDataDir], {
      cwd: openlistDir,
      env: this.childEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    let stderrTail = '';
    child.stderr?.on('data', chunk => {
      stderrTail = (stderrTail + String(chunk)).slice(-400);
    });
    child.on('exit', code => {
      if (this.child === child) {
        this.child = undefined;
        this.jwtToken = '';
        this.cloudConfig.clearEmbeddedOpenlist();
        if (code && code !== 0) {
          this.lastError = `内置 OpenList 进程退出 (code=${code}) ${stderrTail.trim()}`.trim();
        }
      }
    });

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (!this.running) break;
      if (await this.isAlive()) return true;
      await new Promise(r => setTimeout(r, 300));
    }
    this.lastError = `内置 OpenList 启动超时 ${stderrTail.trim()}`.trim();
    return false;
  }

  private async doStart(): Promise<void> {
    this.lastError = undefined;
    if (!this.installed) {
      this.lastError = '内置 OpenList 二进制文件尚未安装（请在 backend 目录运行 npm run setup:openlist）';
      return;
    }

    if (await this.isAlive()) {
      try {
        await this.loginAdmin();
        return;
      } catch {
        // fall through
      }
    }

    await mkdir(openlistDataDir, { recursive: true });
    const ready = await this.spawnAndWait();
    if (!ready) return;
    this.lastError = undefined;
    try {
      await this.loginAdmin();
      console.log(`内置 OpenList 已启动并自动连通 ${this.displayUrl}`);
    } catch (err) {
      this.lastError = (err as Error).message;
    }
  }

  async stop(): Promise<void> {
    this.jwtToken = '';
    this.cloudConfig.clearEmbeddedOpenlist();
    const proc = this.child;
    this.child = undefined;
    if (!proc || proc.killed || proc.exitCode !== null) return;
    await new Promise<void>(resolveStop => {
      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolveStop();
      }, 3000);
      timer.unref();
      proc.once('exit', () => {
        clearTimeout(timer);
        resolveStop();
      });
      try {
        proc.kill('SIGTERM');
      } catch {
        clearTimeout(timer);
        resolveStop();
      }
    });
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  async listStorages(): Promise<OpenlistStorageItem[]> {
    if (!(await this.isAlive())) return [];
    try {
      const data = await this.apiRequest<{
        content?: Array<{ id: number; mount_path: string; driver: string; status: string; disabled: boolean; remark?: string }>;
      }>('/api/admin/storage/list?page=1&per_page=100');
      return (data.content || []).map(item => ({
        id: item.id,
        mountPath: item.mount_path,
        driver: item.driver,
        status: item.status || 'work',
        disabled: Boolean(item.disabled),
        remark: item.remark || '',
      }));
    } catch {
      return [];
    }
  }

  async listDriverNames(): Promise<string[]> {
    if (!(await this.isAlive())) return [];
    try {
      return await this.apiRequest<string[]>('/api/admin/driver/names');
    } catch {
      return [];
    }
  }

  async mountBaiduNetdisk(input: {
    mountPath: string;
    refreshToken: string;
    rootFolderPath?: string;
    downloadApi?: 'official' | 'crack' | 'crack_video';
    remark?: string;
  }) {
    const mountPath = '/' + input.mountPath.replace(/^\/+|\/+$/g, '');
    const addition = {
      root_folder_path: input.rootFolderPath?.trim() || '/',
      refresh_token: input.refreshToken.trim(),
      client_id: '',
      client_secret: '',
      order_by: 'name',
      order_direction: 'asc',
      download_api: input.downloadApi || 'crack_video',
      custom_crack_ua: '',
      only_list_video_file: false,
    };
    const res = await this.apiRequest<{ id: number }>('/api/admin/storage/create', {
      method: 'POST',
      body: {
        mount_path: mountPath,
        order: 0,
        driver: 'BaiduNetdisk',
        cache_expiration: 30,
        remark: input.remark || '百度网盘 OAuth 自动续期挂载',
        web_proxy: false,
        webdav_policy: '302_redirect',
        down_proxy_url: '',
        extract_folder: '',
        enable_sign: false,
        addition: JSON.stringify(addition),
      },
    });
    return { id: res.id, mountPath };
  }

  async mountBaiduShare(input: {
    mountPath: string;
    surl: string;
    pwd?: string;
    cookie?: string;
    remark?: string;
  }) {
    const mountPath = '/' + input.mountPath.replace(/^\/+|\/+$/g, '');
    const addition = {
      root_folder_path: '/',
      surl: input.surl.trim(),
      pwd: input.pwd?.trim() || '',
      cookie: input.cookie?.trim() || '',
      order_by: 'name',
      order_direction: 'asc',
    };
    const res = await this.apiRequest<{ id: number }>('/api/admin/storage/create', {
      method: 'POST',
      body: {
        mount_path: mountPath,
        order: 0,
        driver: 'BaiduShare2',
        cache_expiration: 30,
        remark: input.remark || '百度网盘分享挂载',
        web_proxy: false,
        webdav_policy: '302_redirect',
        down_proxy_url: '',
        extract_folder: '',
        enable_sign: false,
        addition: JSON.stringify(addition),
      },
    });
    return { id: res.id, mountPath };
  }

  async mountProvider(input: {
    provider: 'baidu' | 'quark' | 'uc' | 'aliyun' | '123pan';
    mountPath: string;
    cookie?: string;
    refreshToken?: string;
    username?: string;
    password?: string;
    shareKey?: string;
    sharePassword?: string;
    rootFolder?: string;
    downloadApi?: 'official' | 'crack' | 'crack_video';
    remark?: string;
  }) {
    const mountPath = '/' + input.mountPath.replace(/^\/+|\/+$/g, '');
    let driver = '';
    let addition: Record<string, unknown> = {};
    let defaultRemark = '';

    if (input.provider === 'baidu') {
      if (!input.refreshToken?.trim()) {
        throw new ApiError(400, '挂载百度网盘到 OpenList 需要提供 OAuth refresh_token（或直接使用上方的百度扫码登录）');
      }
      return this.mountBaiduNetdisk({
        mountPath,
        refreshToken: input.refreshToken.trim(),
        rootFolderPath: input.rootFolder?.trim() || '/',
        downloadApi: input.downloadApi || 'crack_video',
        remark: input.remark || '百度网盘自动续期挂载',
      });
    } else if (input.provider === 'quark' || input.provider === 'uc') {
      if (!input.cookie?.trim()) {
        throw new ApiError(400, `请填写 ${input.provider === 'quark' ? '夸克' : 'UC'}网盘 Cookie`);
      }
      driver = input.provider === 'quark' ? 'Quark' : 'UC';
      addition = {
        cookie: input.cookie.trim(),
        root_folder_id: input.rootFolder?.trim() || '0',
        order_by: 'file_name',
        order_direction: 'asc',
        use_transcoding_address: false,
        only_list_video_file: false,
      };
      defaultRemark = input.provider === 'quark' ? '夸克网盘内置挂载' : 'UC网盘内置挂载';
    } else if (input.provider === 'aliyun') {
      if (!input.refreshToken?.trim()) {
        throw new ApiError(400, '请填写阿里云盘 refresh_token');
      }
      driver = input.shareKey?.trim() ? 'AliyundriveShare' : 'AliyundriveOpen';
      addition = input.shareKey?.trim()
        ? {
            refresh_token: input.refreshToken.trim(),
            share_id: input.shareKey.trim(),
            share_pwd: input.sharePassword?.trim() || '',
            root_folder_id: input.rootFolder?.trim() || 'root',
            order_by: 'name',
            order_direction: 'ASC',
          }
        : {
            drive_type: 'resource',
            root_folder_id: input.rootFolder?.trim() || 'root',
            refresh_token: input.refreshToken.trim(),
            order_by: 'name',
            order_direction: 'ASC',
            use_online_api: true,
            alipan_type: 'web',
            remove_way: 'trash',
          };
      defaultRemark = '阿里云盘内置挂载';
    } else if (input.provider === '123pan') {
      if (input.shareKey?.trim()) {
        driver = '123PanShare';
        addition = {
          sharekey: input.shareKey.trim(),
          sharepassword: input.sharePassword?.trim() || '',
          root_folder_id: input.rootFolder?.trim() || '0',
          accesstoken: '',
        };
        defaultRemark = '123云盘分享内置挂载';
      } else {
        if (!input.username?.trim() || !input.password?.trim()) {
          throw new ApiError(400, '请填写 123云盘账号密码，或直接填写分享码免登挂载');
        }
        driver = '123Pan';
        addition = {
          username: input.username.trim(),
          password: input.password.trim(),
          root_folder_id: input.rootFolder?.trim() || '0',
          platform: 'android',
        };
        defaultRemark = '123云盘账号内置挂载';
      }
    }

    const res = await this.apiRequest<{ id: number }>('/api/admin/storage/create', {
      method: 'POST',
      body: {
        mount_path: mountPath,
        order: 0,
        driver,
        cache_expiration: 30,
        remark: input.remark || defaultRemark,
        web_proxy: false,
        webdav_policy: '302_redirect',
        down_proxy_url: '',
        extract_folder: '',
        enable_sign: false,
        addition: JSON.stringify(addition),
      },
    });
    return { id: res.id, mountPath, driver };
  }

  async deleteStorage(id: number): Promise<void> {
    await this.apiRequest(`/api/admin/storage/delete?id=${encodeURIComponent(String(id))}`, { method: 'POST' });
  }

  async status(): Promise<EmbeddedOpenlistStatus> {
    const alive = await this.isAlive();
    const storages = alive ? await this.listStorages() : [];
    const drivers = alive ? await this.listDriverNames() : [];
    return {
      enabled: this.enabled,
      installed: this.installed,
      running: this.running || alive,
      pid: this.child?.pid,
      port: this.port,
      url: this.displayUrl,
      adminUsername: 'admin',
      storages,
      drivers,
      lastError: this.lastError,
    };
  }
}
