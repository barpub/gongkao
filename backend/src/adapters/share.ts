import { ApiError, sha256, type RemoteFile } from '../model.js';
import type { BaiduM3u8Quality, CloudProvider, HandoutLink, ShareSource } from '../types.js';

export const providers = ['baidu', 'quark', 'uc', 'aliyun', '123pan'] as const;
const mediaDomains: Record<CloudProvider, string[]> = {
  baidu: ['pan.baidu.com', 'pcs.baidu.com', 'baidupcs.com', 'bcebos.com', 'bdstatic.com'],
  quark: ['quark.cn', 'uc.cn', 'aliyuncs.com', 'alipan.com'],
  uc: ['uc.cn', 'aliyuncs.com'],
  aliyun: ['alipan.com', 'aliyundrive.com', 'aliyundrive.net', 'aliyuncs.com'],
  '123pan': ['123pan.com', '123pan.cn', '123panwo.com', '123panw.com', '123865.com', '123684.com'],
};

export function providerHost(provider: CloudProvider, host: string) {
  return mediaDomains[provider].some(domain => host === domain || host.endsWith('.' + domain));
}

export const providerInfo = {
  baidu: { label: '百度网盘', hosts: ['pan.baidu.com'], portal: 'https://pan.baidu.com/disk/main' },
  quark: { label: '夸克网盘', hosts: ['pan.quark.cn'], portal: 'https://pan.quark.cn/' },
  uc: { label: 'UC网盘', hosts: ['drive.uc.cn'], portal: 'https://drive.uc.cn/' },
  aliyun: {
    label: '阿里云盘', hosts: ['alipan.com', 'www.alipan.com', 'aliyundrive.com', 'www.aliyundrive.com'],
    portal: 'https://www.alipan.com/drive/file/all',
  },
  '123pan': { label: '123云盘', hosts: ['123pan.com', 'www.123pan.com', 'www.123pan.cn', '123pan.cn'], portal: 'https://www.123pan.com/' },
} satisfies Record<CloudProvider, { label: string; hosts: string[]; portal: string }>;

export function parseShareUrl(value: string, expected?: CloudProvider) {
  const link = /^[a-z0-9.-]+\/s\//i.test(value) ? 'https://' + value : value;
  const url = URL.parse(link);
  const provider = providers.find(key => url && providerInfo[key].hosts.includes(url.hostname));
  const match = url?.pathname.match(/^\/s\/([A-Za-z0-9_-]{1,256})(?:\/folder\/([A-Za-z0-9_-]+))?\/?$/);
  if (!url || !match || !provider || url.username || url.password || url.port || url.protocol !== 'https:'
      || /[\\\x00-\x1f]/.test(value) || (expected && provider !== expected)) {
    throw new ApiError(400, '请填写对应网盘的 HTTPS 分享链接（/s/分享标识）');
  }
  const shareId = match[1];
  const password = url.searchParams.get('pwd') || url.searchParams.get('passcode') || '';
  const folderId = match[2] || url.hash.match(/^#\/list\/share(?:\/[^/]+)*\/([a-z0-9]{32})(?:-|$)/i)?.[1];
  if (password.length > 64 || /[\x00-\x1f]/.test(password)) throw new ApiError(400, '分享提取码无效');
  return { provider, shareId, shareUrl: url.href, password, folderId, demo: /demo/i.test(shareId) };
}

export function normalizeFolder(input: string): string {
  const parts = input.split('/').filter(Boolean);
  if (parts.length > 24 || parts.some(p => !safeSegment(p))) throw new ApiError(400, '分享目录路径无效');
  return '/' + parts.join('/');
}

export function safeSegment(value: string): boolean {
  return Boolean(value && value !== '.' && value !== '..' && !/[\\/\x00-\x1f]|%(?:2e|2f|5c|25)/i.test(value));
}

export type SourceConfig = Pick<ShareSource, 'provider' | 'shareUrl' | 'folderPath' | 'extractCode'>;
export interface StreamTarget {
  url: string;
  referer?: string;
  userAgent?: string;
  cookie?: string;
}

export interface Directory {
  files: RemoteFile[];
  handoutFiles?: RemoteFile[];
  liveMode: ShareSource['liveMode'];
}

export interface M3u8Playlist {
  playlist: string;
  baseUrl: string;
  referer?: string;
  cookie?: string;
  actualQuality?: BaiduM3u8Quality;
}

export interface AdapterQualityOption {
  id: BaiduM3u8Quality;
  label: string;
  shortLabel: string;
  width?: number;
  height?: number;
  format: 'hls' | 'mp4';
}

export interface ShareProviderAdapter {
  readonly provider: CloudProvider;
  canStream?(source: SourceConfig): boolean;
  canM3u8?(source: SourceConfig): boolean;
  checkShareAlive?(source: SourceConfig): Promise<{ alive: boolean; reason?: string }>;
  listFiles(source: SourceConfig, fallback: RemoteFile[]): Promise<Directory>;
  listQualities?(source: SourceConfig, file: RemoteFile): Promise<AdapterQualityOption[]>;
  resolveStreamUrl(source: SourceConfig, file: RemoteFile, qualityOverride?: BaiduM3u8Quality): Promise<StreamTarget>;
  resolveM3u8?(source: SourceConfig, file: RemoteFile, qualityOverride?: BaiduM3u8Quality): Promise<M3u8Playlist>;
  transferLink(link?: Pick<HandoutLink, 'url' | 'extractCode'>): HandoutLink;
}

export function fingerprint(source: SourceConfig, directory: Directory): string {
  const files = directory.files.map(file => [file.id, file.name, file.size, file.modifiedAt, file.durationSec]);
  return sha256(JSON.stringify([
    source.provider, source.shareUrl, source.extractCode ?? '', source.folderPath, directory.liveMode, files,
  ]));
}

const collator = new Intl.Collator('zh-CN', { numeric: true });

export function sortedVideos(files: RemoteFile[]) {
  const videos = files.filter(file => /\.(mp4|m4v|webm|mov|mkv|flv|ts|avi|wmv)$/i.test(file.name));
  const ids = new Set<string>();
  for (const file of videos) {
    if (!file.id || file.id === '.' || file.id === '..' || ids.has(file.id) || !safeSegment(file.name)
        || !Number.isSafeInteger(file.size) || file.size < 0) {
      throw new ApiError(502, '网盘目录元数据无效，请检查文件名和文件标识');
    }
    ids.add(file.id);
  }
  return videos.sort((a, b) =>
    collator.compare(a.relativeFolder || '', b.relativeFolder || '')
    || collator.compare(a.name, b.name)
    || a.id.localeCompare(b.id)
  );
}

export function sortedHandouts(files: RemoteFile[]) {
  const docs = files.filter(file => /\.(pdf|docx?|pptx?|xlsx?|txt)$/i.test(file.name));
  const ids = new Set<string>();
  const valid: RemoteFile[] = [];
  for (const file of docs) {
    if (!file.id || file.id === '.' || file.id === '..' || ids.has(file.id) || !safeSegment(file.name)
        || !Number.isSafeInteger(file.size) || file.size < 0) {
      continue;
    }
    ids.add(file.id);
    valid.push(file);
  }
  return valid.sort((a, b) => collator.compare(a.relativeFolder || a.name, b.relativeFolder || b.name)
    || collator.compare(a.name, b.name) || a.id.localeCompare(b.id));
}
