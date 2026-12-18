import type { RuntimeCloudConfig } from '../cloud-config.js';
import { ApiError, type RemoteFile } from '../model.js';
import type { CloudProvider, HandoutLink } from '../types.js';
import type { OpenList } from './openlist.js';
import {
  parseShareUrl, providerInfo, sortedHandouts, sortedVideos, type Directory, type ShareProviderAdapter, type SourceConfig, type StreamTarget,
} from './share.js';

export interface NativeItem extends RemoteFile {
  directory: boolean;
  download: () => Promise<StreamTarget>;
}

export interface ShareSession {
  root: string;
  children(parent: string): Promise<NativeItem[]>;
}

const MAX_SUBFOLDER_DEPTH = 6;
const MAX_SUBFOLDER_VISITS = 800;

export abstract class BaseShareAdapter implements ShareProviderAdapter {
  abstract readonly provider: CloudProvider;

  constructor(
    protected readonly cookie: string,
    protected readonly bridge: OpenList,
    protected readonly token = '',
    protected readonly runtimeConfig?: RuntimeCloudConfig,
  ) {}

  protected abstract open(shareId: string, password: string): Promise<ShareSession>;

  protected currentCookie(): string {
    return this.runtimeConfig?.cookieFor(this.provider) || this.cookie;
  }

  protected currentToken(): string {
    return this.runtimeConfig?.tokenFor(this.provider) || this.token;
  }

  protected canListPublic(): boolean {
    return false;
  }

  canStream(source: SourceConfig): boolean {
    const { demo } = parseShareUrl(source.shareUrl, this.provider);
    return !demo && (this.bridge.enabled || Boolean(this.currentCookie() || this.currentToken()));
  }

  private isLive(source: SourceConfig) {
    const { demo } = parseShareUrl(source.shareUrl, this.provider);
    return !demo && (this.canStream(source) || this.canListPublic());
  }

  private async navigateFolder(session: ShareSession, root: string, folderPath: string): Promise<string> {
    let parent = root;
    for (const name of folderPath.split('/').filter(Boolean)) {
      const items = await session.children(parent);
      const folder = items.find(item => item.directory && item.name === name);
      if (!folder) throw new ApiError(502, '分享中找不到指定目录');
      parent = folder.id;
    }
    return parent;
  }

  private async nativeListing(source: SourceConfig, subFolder?: string) {
    const { shareId, password, folderId } = parseShareUrl(source.shareUrl, this.provider);
    const session = await this.open(shareId, source.extractCode || password);
    const fullFolder = subFolder ? `${source.folderPath.replace(/\/$/, '')}/${subFolder}` : source.folderPath;
    const baseParent = await this.navigateFolder(session, folderId || session.root, fullFolder);
    const collected: NativeItem[] = [];
    let visited = 0;

    const walk = async (parent: string, relPrefix: string, depth: number) => {
      const items = await session.children(parent);
      for (const item of items) {
        if (!item.directory) {
          collected.push(relPrefix ? { ...item, relativeFolder: relPrefix } : item);
        } else if (depth < MAX_SUBFOLDER_DEPTH && visited < MAX_SUBFOLDER_VISITS) {
          visited++;
          const nextPrefix = relPrefix ? `${relPrefix}/${item.name}` : item.name;
          try {
            await walk(item.id, nextPrefix, depth + 1);
          } catch {
            // Skip single inaccessible subfolder (e.g. Baidu errno 115) without aborting the course sync.
          }
        }
      }
    };

    await walk(baseParent, subFolder || '', 0);
    return collected;
  }

  async listFiles(source: SourceConfig, fallback: RemoteFile[]): Promise<Directory> {
    if (!this.isLive(source)) {
      return { files: fallback, liveMode: 'demo_fallback' };
    }
    try {
      // Only these metadata fields can enter the store. Per-request tokens stay in the session.
      let files: RemoteFile[];
      if (this.bridge.enabled) {
        try {
          files = await this.bridge.list(source);
        } catch (bridgeError) {
          if (this.canListPublic() || Boolean(this.currentCookie() || this.token)) {
            files = await this.nativeListing(source);
          } else {
            throw bridgeError;
          }
        }
      } else {
        files = await this.nativeListing(source);
      }
      const metadata: RemoteFile[] = files.map(item => {
        const clean: RemoteFile = {
          id: item.id, name: item.name, size: item.size, modifiedAt: item.modifiedAt, durationSec: item.durationSec,
        };
        if (item.relativeFolder) clean.relativeFolder = item.relativeFolder;
        if (item.fullPath) clean.fullPath = item.fullPath;
        return clean;
      });
      const videos = sortedVideos(metadata);
      const handouts = sortedHandouts(metadata);
      return handouts.length > 0
        ? { files: videos, handoutFiles: handouts, liveMode: 'live_share' }
        : { files: videos, liveMode: 'live_share' };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, '读取网盘目录失败，请检查站端凭证、提取码和挂载目录');
    }
  }

  async resolveStreamUrl(source: SourceConfig, file: RemoteFile): Promise<StreamTarget> {
    if (file.simulated || !this.canStream(source)) {
      throw new ApiError(404, '当前未配置站端播放凭证，使用画布播放');
    }
    try {
      if (this.bridge.enabled) return await this.bridge.resolve(source, file);
      const rows = await this.nativeListing(source, file.relativeFolder);
      const current = rows.find(item => item.id === file.id);
      if (!current) throw new ApiError(404, '网盘文件已移除，请同步目录');
      return await current.download();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, '网盘未提供可用播放直链，请检查站端凭证或 OpenList 挂载');
    }
  }

  transferLink(link?: Pick<HandoutLink, 'url' | 'extractCode'>): HandoutLink {
    const info = providerInfo[this.provider];
    const share = link && parseShareUrl(link.url, this.provider);
    return {
      provider: this.provider, label: info.label, url: share?.shareUrl ?? info.portal,
      extractCode: link?.extractCode || share?.password || undefined,
    };
  }
}
