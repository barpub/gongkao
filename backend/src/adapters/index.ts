import type { RuntimeCloudConfig } from '../cloud-config.js';
import type { CloudProvider } from '../types.js';
import { AliyunShareAdapter } from './aliyun.js';
import { BaiduShareAdapter } from './baidu.js';
import { OpenList } from './openlist.js';
import { Pan123ShareAdapter } from './pan123.js';
import { QuarkShareAdapter, UCShareAdapter } from './quark-uc.js';
import type { ShareProviderAdapter } from './share.js';

export { AliyunShareAdapter, BaiduShareAdapter, OpenList, Pan123ShareAdapter, QuarkShareAdapter, UCShareAdapter };
export type Adapters = Record<CloudProvider, ShareProviderAdapter> & { openlist?: OpenList };

export function createAdapters(env: NodeJS.ProcessEnv, runtime?: RuntimeCloudConfig): Adapters {
  const bridge = runtime ? new OpenList(runtime) : new OpenList(env);
  const adapters: Adapters = {
    baidu: new BaiduShareAdapter(env.BAIDU_COOKIE || '', bridge, env.BAIDU_PUBLIC_LIST === 'true', runtime),
    quark: new QuarkShareAdapter(env.QUARK_COOKIE || '', bridge, '', runtime),
    uc: new UCShareAdapter(env.UC_COOKIE || '', bridge, '', runtime),
    aliyun: new AliyunShareAdapter(env.ALIYUN_COOKIE || '', bridge, env.ALIYUN_ACCESS_TOKEN, runtime),
    '123pan': new Pan123ShareAdapter(env.PAN123_COOKIE || env['123PAN_COOKIE'] || '', bridge, env.PAN123_ACCESS_TOKEN, runtime),
  };
  Object.defineProperty(adapters, 'openlist', { value: bridge, enumerable: false });
  return adapters;
}
