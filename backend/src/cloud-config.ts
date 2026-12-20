import type { CloudConfigRecord } from './model.js';
import type { JsonStore } from './store.js';
import type {
  BaiduM3u8Quality,
  CloudConfigView,
  CloudProvider,
  OpenlistStorageItem,
  PlaybackMode,
  ProviderConfigStatus,
} from './types.js';

const ALL_PROVIDERS: CloudProvider[] = ['baidu', 'quark', 'uc', 'aliyun', '123pan'];

function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  const bduss = trimmed.match(/BDUSS=([^;\s]+)/)?.[1];
  if (bduss) {
    return bduss.length > 12 ? `BDUSS=${bduss.slice(0, 6)}***${bduss.slice(-4)}` : 'BDUSS=***';
  }
  return trimmed.length > 10 ? `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}` : '***';
}

function driverMatchesProvider(driver: string, provider: CloudProvider): boolean {
  const d = driver.toLowerCase();
  if (provider === 'baidu') return d.includes('baidu');
  if (provider === 'quark') return d.includes('quark');
  if (provider === 'uc') return d === 'uc' || d.includes('uctv');
  if (provider === 'aliyun') return d.includes('ali');
  if (provider === '123pan') return d.includes('123');
  return false;
}

export class RuntimeCloudConfig {
  private embeddedUrl = '';
  private embeddedToken = '';

  constructor(private readonly env: NodeJS.ProcessEnv, private readonly store?: JsonStore) {}

  setEmbeddedOpenlist(url: string, token: string) {
    this.embeddedUrl = url.trim().replace(/\/+$/, '');
    this.embeddedToken = token.trim();
  }

  clearEmbeddedOpenlist() {
    this.embeddedUrl = '';
    this.embeddedToken = '';
  }

  private saved(): CloudConfigRecord {
    return this.store?.data.cloudConfig ?? {};
  }

  get openlistBaseUrl(): string {
    const raw = this.saved().openlistBaseUrl ?? (
      this.env.OPENLIST_BASE_URL || this.env.ALIST_BASE_URL || this.env.OPENLIST_URL || this.env.ALIST_URL || this.embeddedUrl || ''
    );
    return raw.trim().replace(/\/+$/, '');
  }

  get openlistToken(): string {
    return (this.saved().openlistToken ?? (this.env.OPENLIST_TOKEN || this.env.ALIST_TOKEN || this.embeddedToken || '')).trim();
  }

  get openlistRoot(): string {
    return (this.saved().openlistRoot ?? (this.env.OPENLIST_ROOT || this.env.ALIST_ROOT || '/kaogong/{provider}/{shareId}')).trim()
      || '/kaogong/{provider}/{shareId}';
  }

  get openlistPassword(): string {
    return (this.saved().openlistPassword ?? (this.env.OPENLIST_PASSWORD || this.env.ALIST_PASSWORD || '')).trim();
  }

  get openlistUse302(): boolean {
    if (this.saved().openlistUse302 !== undefined) return Boolean(this.saved().openlistUse302);
    return this.env.OPENLIST_USE_302 === 'true';
  }

  get baiduCookie(): string {
    return (this.saved().baiduCookie ?? (this.env.BAIDU_COOKIE || '')).trim();
  }

  get quarkCookie(): string {
    return (this.saved().quarkCookie ?? (this.env.QUARK_COOKIE || '')).trim();
  }

  get ucCookie(): string {
    return (this.saved().ucCookie ?? (this.env.UC_COOKIE || '')).trim();
  }

  get aliyunCookie(): string {
    return (this.saved().aliyunCookie ?? (this.env.ALIYUN_COOKIE || '')).trim();
  }

  get aliyunAccessToken(): string {
    return (this.saved().aliyunAccessToken ?? (this.env.ALIYUN_ACCESS_TOKEN || '')).trim();
  }

  get pan123Cookie(): string {
    return (this.saved().pan123Cookie ?? (this.env.PAN123_COOKIE || this.env['123PAN_COOKIE'] || '')).trim();
  }

  get pan123AccessToken(): string {
    return (this.saved().pan123AccessToken ?? (this.env.PAN123_ACCESS_TOKEN || '')).trim();
  }

  cookieFor(provider: CloudProvider): string {
    switch (provider) {
      case 'baidu': return this.baiduCookie;
      case 'quark': return this.quarkCookie;
      case 'uc': return this.ucCookie;
      case 'aliyun': return this.aliyunCookie;
      case '123pan': return this.pan123Cookie;
    }
  }

  tokenFor(provider: CloudProvider): string {
    if (provider === 'aliyun') return this.aliyunAccessToken;
    if (provider === '123pan') return this.pan123AccessToken;
    return '';
  }

  get activeProvider(): CloudProvider {
    return this.saved().activeProvider ?? 'baidu';
  }

  get enabledProviders(): CloudProvider[] {
    const list = this.saved().enabledProviders;
    if (list && list.length > 0) return list;
    return [...ALL_PROVIDERS];
  }

  get baiduM3u8Quality(): BaiduM3u8Quality {
    return this.saved().baiduM3u8Quality ?? 'M3U8_AUTO_480';
  }

  get baiduPublicList(): boolean {
    if (this.saved().baiduPublicList !== undefined) return Boolean(this.saved().baiduPublicList);
    return this.env.BAIDU_PUBLIC_LIST === 'true';
  }

  get defaultPlaybackMode(): PlaybackMode | undefined {
    return this.saved().defaultPlaybackMode;
  }

  get streamOrigin(): string {
    const raw = (this.saved().streamOrigin ?? (this.env.STREAM_ORIGIN || '')).trim();
    if (!raw) return '';
    const parsed = URL.parse(raw);
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
      return '';
    }
    return parsed.origin;
  }

  get lastAuthError(): string | undefined {
    return this.saved().lastAuthError;
  }

  recordAuthError(message: string) {
    if (!this.store) return;
    if (this.store.data.cloudConfig?.lastAuthError === message) return;
    void this.store.update(db => {
      db.cloudConfig = { ...(db.cloudConfig ?? {}), lastAuthError: message };
    }).catch(() => {});
  }

  clearAuthError() {
    if (!this.store?.data.cloudConfig?.lastAuthError) return;
    void this.store.update(db => {
      if (db.cloudConfig) delete db.cloudConfig.lastAuthError;
    }).catch(() => {});
  }

  toView(storages: OpenlistStorageItem[] = []): CloudConfigView {
    const providers: ProviderConfigStatus[] = ALL_PROVIDERS.map(provider => {
      const cookie = this.cookieFor(provider);
      const token = this.tokenFor(provider);
      const mountCount = storages.filter(s => !s.disabled && driverMatchesProvider(s.driver, provider)).length;
      return {
        provider,
        configured: Boolean(cookie || token || mountCount > 0),
        preview: maskSecret(cookie || token),
        viaOpenlist: mountCount > 0,
        mountCount,
      };
    });

    return {
      openlistBaseUrl: this.openlistBaseUrl,
      openlistRoot: this.openlistRoot,
      hasOpenlistToken: Boolean(this.openlistToken),
      hasOpenlistPassword: Boolean(this.openlistPassword),
      openlistUse302: this.openlistUse302,
      hasBaiduCookie: Boolean(this.baiduCookie),
      baiduCookiePreview: maskSecret(this.baiduCookie),
      baiduM3u8Quality: this.baiduM3u8Quality,
      baiduPublicList: this.baiduPublicList,
      defaultPlaybackMode: this.defaultPlaybackMode ?? (this.baiduCookie || this.openlistBaseUrl ? 'baidu_m3u8' : 'share_redirect'),
      ...(this.streamOrigin ? { streamOrigin: this.streamOrigin } : {}),
      activeProvider: this.activeProvider,
      enabledProviders: this.enabledProviders,
      providers,
      lastAuthError: this.lastAuthError,
      updatedAt: this.saved().updatedAt,
    };
  }
}
