import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { access, chmod, mkdir, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '../..');
const openlistDir = join(projectRoot, 'openlist');
const isWin = process.platform === 'win32';
const binName = isWin ? 'openlist.exe' : 'openlist';
const binPath = join(openlistDir, binName);

function assetName() {
  const os = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux';
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const ext = os === 'windows' ? 'zip' : 'tar.gz';
  return `openlist-${os}-${arch}.${ext}`;
}

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

if (await exists(binPath) && !process.argv.includes('--force')) {
  console.log(`内置 OpenList 已存在：${binPath}`);
  process.exit(0);
}

await mkdir(openlistDir, { recursive: true });
await mkdir(join(openlistDir, 'data'), { recursive: true });

console.log('正在查询 OpenList 官方最新版本...');
const relRes = await fetch('https://api.github.com/repos/OpenListTeam/OpenList/releases/latest', {
  headers: { 'User-Agent': 'kaogong-embedded-openlist' },
  signal: AbortSignal.timeout(20_000),
});
if (!relRes.ok) throw new Error(`获取 OpenList 版本失败: HTTP ${relRes.status}`);
const rel = await relRes.json();
const targetName = assetName();
const asset = (rel.assets || []).find(a => a.name === targetName);
if (!asset) throw new Error(`未找到适配当前平台的包: ${targetName}`);

const archivePath = join(openlistDir, targetName);
const mirrorPrefix = (process.env.GITHUB_MIRROR || '').trim().replace(/\/+$/, '');
const downloadUrl = mirrorPrefix ? `${mirrorPrefix}/${asset.browser_download_url}` : asset.browser_download_url;
console.log(`正在下载 OpenList ${rel.tag_name} (${targetName}, ${(asset.size / 1048576).toFixed(1)} MB)...`);
const dlRes = await fetch(downloadUrl, {
  headers: { 'User-Agent': 'kaogong-embedded-openlist' },
  signal: AbortSignal.timeout(180_000),
});
if (!dlRes.ok || !dlRes.body) throw new Error(`下载失败: HTTP ${dlRes.status}`);
await pipeline(Readable.fromWeb(dlRes.body), createWriteStream(archivePath));

console.log('正在解压到项目目录 openlist/ ...');
if (isWin) {
  await execFileAsync('powershell.exe', [
    '-NoProfile',
    '-Command',
    `Expand-Archive -Path '${archivePath.replace(/'/g, "''")}' -DestinationPath '${openlistDir.replace(/'/g, "''")}' -Force`,
  ]);
} else {
  await execFileAsync('tar', ['-xzf', archivePath, '-C', openlistDir]);
  await chmod(binPath, 0o755);
}
await rm(archivePath, { force: true });

if (!(await exists(binPath))) {
  throw new Error(`解压后未找到可执行文件: ${binPath}`);
}
console.log(`✅ 内置 OpenList ${rel.tag_name} 安装完成：${binPath}`);
