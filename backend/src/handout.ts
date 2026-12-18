import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import { ApiError } from './model.js';
import type { Course, Episode } from './types.js';

const fontBufferCache = new Map<string, Buffer>();
const pdfBufferCache = new Map<string, Buffer>();
const MAX_CACHED_PDFS = 32;

function loadFontBytes(path: string): Buffer {
  const cached = fontBufferCache.get(path);
  if (cached) return cached;
  const bytes = readFileSync(path);
  fontBufferCache.set(path, bytes);
  return bytes;
}

function chineseFont(env: NodeJS.ProcessEnv) {
  const windows = join(env.SystemRoot || 'C:/Windows', 'Fonts');
  const fonts: [string | undefined, string?][] = [
    [env.HANDOUT_FONT_PATH, env.HANDOUT_FONT_FAMILY],
    [join(windows, 'Deng.ttf')], [join(windows, 'simhei.ttf')], [join(windows, 'msyh.ttc'), 'MicrosoftYaHei'],
    ['/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', 'NotoSansCJKsc-Regular'],
    ['/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc', 'WenQuanYiZenHei'],
    ['/System/Library/Fonts/PingFang.ttc', 'PingFangSC-Regular'],
  ];
  for (const [path, family] of fonts) if (path && existsSync(path)) return { path, family, bytes: loadFontBytes(path) };
  throw new ApiError(503, '请通过 HANDOUT_FONT_PATH 指定中文字体文件');
}

// PDFKit embeds only the glyphs used by this worksheet. No intermediate files are created.
export function renderHandout(course: Course, episode: Episode, env: NodeJS.ProcessEnv) {
  const { bytes, family } = chineseFont(env);
  const pdf = new PDFDocument({
    size: 'A4', margins: { top: 68, bottom: 64, left: 50, right: 50 }, bufferPages: true,
    info: { Title: episode.handoutFileName, Author: '公考智学站' },
  });
  if (family) pdf.font(bytes, family);
  else pdf.font(bytes);
  const width = pdf.page.width - 100;
  const end = pdf.page.height - 64;
  const ink = '#172B42';
  const accent = '#006676';
  const gray = '#4B6477';
  const rule = (y: number, color: string) => pdf.moveTo(50, y).lineTo(50 + width, y).lineWidth(0.6).stroke(color);
  const room = (height: number) => {
    if (pdf.y + height > end && pdf.y > 69) pdf.addPage();
  };
  const lines = (count: number, spacing = 24) => {
    for (let row = 0; row < count; row++) {
      room(spacing + 1);
      pdf.y += spacing;
      rule(pdf.y, '#BCCBD3');
    }
    pdf.y += 16;
  };
  pdf.fontSize(19).fillColor(ink).text(`${episode.code}  ${episode.title}`, { width, lineGap: 3 });
  pdf.moveDown(0.4).fontSize(10).fillColor(gray).text(`${course.title}    /    ${course.teacher}    /    ${episode.questions.length} 题`);
  pdf.y += 22;
  const body = { width, lineGap: 4 };
  for (const question of episode.questions) {
    const choices = question.options?.map(o => `${o.key}.  ${o.text}`).join('\n') ?? '';
    const description = question.requirement || choices;
    const limit = Number(question.scoreBadge?.match(/(\d+)字/)?.[1]) || 200;
    const answerLines = question.type === 'shenlun' ? Math.min(30, Math.ceil(limit / 40)) : 1;
    const spacing = question.type === 'shenlun' ? 20 : 24;
    const height = pdf.fontSize(11.5).heightOfString(question.stem, body)
      + pdf.fontSize(10.5).heightOfString(description, body) + 58 + spacing * answerLines;
    room(Math.min(height, end - 68));
    const badge = question.scoreBadge ? `    /    ${question.scoreBadge}` : '';
    pdf.fontSize(10).fillColor(accent).text(`第 ${question.id} 题    ${question.module}${badge}`, { width });
    pdf.y += 5;
    pdf.fontSize(11.5).fillColor(ink).text(question.stem, body);
    if (description) {
      pdf.y += 5;
      pdf.fontSize(10.5).fillColor(gray).text(description, body);
    }
    lines(answerLines, spacing);
  }
  if (!episode.questions.length) {
    pdf.fontSize(12).fillColor(accent).text('课堂记录');
    lines(22);
  }
  for (const page of episode.materials ?? []) {
    pdf.addPage().fontSize(17).fillColor(accent).text(page.fullTitle);
    pdf.y += 15;
    for (const paragraph of page.paragraphs) {
      const style = { width, lineGap: 6, indent: 22 };
      room(pdf.fontSize(11).heightOfString(paragraph, style));
      pdf.fillColor(ink).text(paragraph, style);
      pdf.y += 9;
    }
    if (end - pdf.y > 110) {
      pdf.y += 12;
      pdf.fontSize(10).fillColor(accent).text('材料要点');
      lines(Math.floor((end - pdf.y - 4) / 24));
    }
  }
  const total = pdf.bufferedPageRange().count;
  for (let index = 0; index < total; index++) {
    pdf.switchToPage(index);
    pdf.page.margins.bottom = 0;
    rule(48, accent);
    rule(end + 15, '#BCCBD3');
    pdf.fontSize(10).fillColor(accent).text('公考智学站    /    空白讲义', 50, 26, { lineBreak: false });
    pdf.fillColor(gray).text(`${course.examCategory}    ${course.subjectLabel}`, 50, 26, { width, align: 'right' });
    pdf.fontSize(9).text('姓名                             日期', 50, end + 26, { lineBreak: false });
    pdf.text(`${index + 1}  /  ${total}`, 50, end + 26, { width, align: 'right' });
  }
  pdf.end();
  return pdf;
}

export async function renderHandoutBuffer(course: Course, episode: Episode, env: NodeJS.ProcessEnv): Promise<Buffer> {
  const cacheKey = `${course.id}:${episode.id}:${course.updatedAt}:${episode.questions.length}:${episode.materials?.length ?? 0}`;
  const cached = pdfBufferCache.get(cacheKey);
  if (cached) return cached;

  const pdf = renderHandout(course, episode, env);
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
    pdf.once('end', resolve);
    pdf.once('error', reject);
  });
  const buf = Buffer.concat(chunks);
  if (pdfBufferCache.size >= MAX_CACHED_PDFS) {
    pdfBufferCache.delete(pdfBufferCache.keys().next().value!);
  }
  pdfBufferCache.set(cacheKey, buf);
  return buf;
}
