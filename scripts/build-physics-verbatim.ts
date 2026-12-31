import 'dotenv/config';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import * as cheerio from 'cheerio';
import type { AnyNode, Element } from 'domhandler';
import { GoogleGenAI } from '@google/genai';
import type {
  CapturedAsset,
  ChapterOutline,
  ContentBlock,
  FullCourseBundle,
  LessonChunk,
  LessonData,
  LessonModule,
  PracticeExercise,
  QuizQuestion,
} from '../src/types/course.ts';
import {
  extractSectionCode,
  fetchOpenStaxChapterExercises,
  toPracticeExercise,
} from '../server/openstaxExercises.ts';

const execFileAsync = promisify(execFile);

const BOOK_SLUG = 'college-physics-2e';
const BOOK_BASE = `https://openstax.org/books/${BOOK_SLUG}/pages`;
const COURSE_JSON_PATH = path.resolve(process.cwd(), 'src', 'data', 'collegePhysics2e.json');
const ASSET_BASE_DIR = path.resolve(process.cwd(), 'public', 'course-assets', BOOK_SLUG);
const CACHE_ROOT = '/tmp/atomize-physics-cache';
const HTML_CACHE_DIR = path.join(CACHE_ROOT, 'html');
const MODULE_QUIZ_CACHE_PATH = path.join(CACHE_ROOT, 'module-quizzes.json');
const EXERCISES_CACHE_PATH = path.join(CACHE_ROOT, 'chapter-exercises.json');

interface TocLessonSpec {
  chapterNum: number;
  chapterTitle: string;
  sectionCode: string;
  slug: string;
  title: string;
  isIntro: boolean;
}

const SUB_MAP: Record<string, string> = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄',
  '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
  '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎',
  a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', l: 'ₗ', m: 'ₘ',
  n: 'ₙ', o: 'ₒ', p: 'ₚ', r: 'ᵣ', s: 'ₛ', t: 'ₜ', u: 'ᵤ', v: 'ᵥ', x: 'ₓ',
};

const SUP_MAP: Record<string, string> = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴',
  '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾',
  n: 'ⁿ', i: 'ⁱ',
};

function toSubscript(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  if (s.length <= 6 && [...s].every((c) => SUB_MAP[c])) {
    return [...s].map((c) => SUB_MAP[c]).join('');
  }
  return `_${s}`;
}

function toSuperscript(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  if (s.length <= 6 && [...s].every((c) => SUP_MAP[c])) {
    return [...s].map((c) => SUP_MAP[c]).join('');
  }
  return `^${s}`;
}

function applyOverAccent(baseRaw: string, accentRaw: string): string {
  const base = cleanText(baseRaw);
  const accent = accentRaw.trim();
  if (!base) return '';
  if (/^[-¯‾—–−]$/.test(accent)) return `${base}\u0304`;
  if (accent === '→' || accent === '⟶' || accent === '⃗') return `${base}\u20d7`;
  if (accent === '^' || accent === 'ˆ') return `${base}\u0302`;
  if (accent === '·' || accent === '.' || accent === '˙') return `${base}\u0307`;
  if (accent === '˜' || accent === '~') return `${base}\u0303`;
  return base;
}

function cleanText(raw: string): string {
  return raw
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\r\n]+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/(\d)\.\s+(\d)/g, '$1.$2')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function mathNodeToText($: cheerio.CheerioAPI, node: AnyNode): string {
  if (node.type === 'text') return (node as { data?: string }).data || '';
  if (node.type !== 'tag') return '';
  const el = node as Element;
  const tag = el.name.toLowerCase();
  const kids = $(el).contents().toArray();
  const elKids = $(el).children().toArray();

  if (tag === 'annotation' || tag === 'annotation-xml') return '';
  if (tag === 'semantics') return elKids.length > 0 ? mathNodeToText($, elKids[0]) : '';
  if (tag === 'msub' && elKids.length >= 2) {
    return `${mathNodeToText($, elKids[0])}${toSubscript(mathNodeToText($, elKids[1]))}`;
  }
  if (tag === 'msup' && elKids.length >= 2) {
    return `${mathNodeToText($, elKids[0])}${toSuperscript(mathNodeToText($, elKids[1]))}`;
  }
  if (tag === 'msubsup' && elKids.length >= 3) {
    return `${mathNodeToText($, elKids[0])}${toSubscript(mathNodeToText($, elKids[1]))}${toSuperscript(mathNodeToText($, elKids[2]))}`;
  }
  if (tag === 'mfrac' && elKids.length >= 2) {
    const num = cleanText(mathNodeToText($, elKids[0]));
    const den = cleanText(mathNodeToText($, elKids[1]));
    if (!den) return num;
    const fmtNum = /[+\-−]/.test(num) && !/^\(.*\)$/.test(num) ? `(${num})` : num;
    const fmtDen = /[+\-−]/.test(den) && !/^\(.*\)$/.test(den) ? `(${den})` : den;
    return `${fmtNum}/${fmtDen}`;
  }
  if (tag === 'msqrt') {
    return `√(${cleanText(elKids.map((k) => mathNodeToText($, k)).join(''))})`;
  }
  if (tag === 'mroot' && elKids.length >= 2) {
    return `√[${cleanText(mathNodeToText($, elKids[1]))}](${cleanText(mathNodeToText($, elKids[0]))})`;
  }
  if (tag === 'mover' && elKids.length >= 2) {
    return applyOverAccent(mathNodeToText($, elKids[0]), mathNodeToText($, elKids[1]));
  }
  if (tag === 'munder' && elKids.length >= 2) {
    return `${cleanText(mathNodeToText($, elKids[0]))}_${cleanText(mathNodeToText($, elKids[1]))}`;
  }
  if (tag === 'munderover' && elKids.length >= 3) {
    return `${cleanText(mathNodeToText($, elKids[0]))}(${cleanText(mathNodeToText($, elKids[1]))} to ${cleanText(mathNodeToText($, elKids[2]))})`;
  }
  if (tag === 'mfenced') {
    const rawOpen = el.attribs?.open;
    const rawClose = el.attribs?.close;
    const open = rawOpen === undefined ? '(' : rawOpen === 'open' ? '' : rawOpen;
    const close = rawClose === undefined ? ')' : rawClose === 'close' ? '' : rawClose;
    const inner = elKids.map((k) => mathNodeToText($, k)).join('');
    if (!open && close === '}') return cleanText(inner);
    if (open === '{' && !close) return cleanText(inner);
    return `${open}${cleanText(inner)}${close}`;
  }
  if (tag === 'mtable') {
    return elKids
      .map((tr) =>
        $(tr)
          .children('mtd')
          .toArray()
          .map((td) => cleanText(mathNodeToText($, td)))
          .join(' ')
      )
      .filter(Boolean)
      .join(' ; ');
  }
  if (tag === 'mspace') return ' ';
  const inner = kids.map((k) => mathNodeToText($, k)).join('');
  if (tag === 'mo') {
    const op = inner.trim();
    if (/^[=+\-−×÷→←⇌≈≠<>≤≥⋅·±∝∞]$/.test(op)) return ` ${op} `;
    if (op === ',') return ', ';
  }
  return inner;
}

function richNodeToText($: cheerio.CheerioAPI, node: AnyNode): string {
  if (node.type === 'text') return (node as { data?: string }).data || '';
  if (node.type !== 'tag') return '';
  const el = node as Element;
  const tag = el.name.toLowerCase();
  if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'svg' || tag === 'annotation' || tag === 'annotation-xml') {
    return '';
  }
  if (tag === 'math') return mathNodeToText($, el);
  if (tag === 'br') return ' ';
  if (tag === 'sub') {
    return toSubscript($(el).contents().toArray().map((k) => richNodeToText($, k)).join(''));
  }
  if (tag === 'sup') {
    return toSuperscript($(el).contents().toArray().map((k) => richNodeToText($, k)).join(''));
  }
  if (tag === 'img') return '';
  return $(el).contents().toArray().map((k) => richNodeToText($, k)).join('');
}

function extractInlineText($: cheerio.CheerioAPI, el: Element | undefined): string {
  if (!el) return '';
  return cleanText(richNodeToText($, el));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchWithRetry(url: string, label: string, retries = 4): Promise<Response> {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AtomizeCourseBuilder/2.0)' },
      });
      if (!res.ok) {
        if ((res.status === 429 || res.status >= 500) && i < retries - 1) {
          await sleep(1500 * (i + 1));
          continue;
        }
        throw new Error(`HTTP ${res.status} for ${label}`);
      }
      return res;
    } catch (err) {
      if (i === retries - 1) throw err;
      await sleep(1500 * (i + 1));
    }
  }
  throw new Error(`Failed to fetch ${label}`);
}

async function fetchHtmlCached(url: string, slug: string): Promise<string> {
  fs.mkdirSync(HTML_CACHE_DIR, { recursive: true });
  const cachePath = path.join(HTML_CACHE_DIR, `${slug}.html`);
  if (fs.existsSync(cachePath)) return fs.readFileSync(cachePath, 'utf8');
  const res = await fetchWithRetry(url, slug);
  const html = await res.text();
  fs.writeFileSync(cachePath, html, 'utf8');
  return html;
}

async function fetchFullPhysicsToc(): Promise<TocLessonSpec[]> {
  const firstSlug = '1-introduction-to-science-and-the-realm-of-physics-physical-quantities-and-units';
  const html = await fetchHtmlCached(`${BOOK_BASE}/${firstSlug}`, firstSlug);
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const tocScript = scripts.find((s) => s.includes('Frontiers of Physics') && s.includes('34-'));
  if (!tocScript) throw new Error('Could not locate College Physics 2e TOC script');
  const data = JSON.parse(tocScript.slice(tocScript.indexOf('{')));

  function findTree(obj: unknown, depth = 0): { contents: Array<Record<string, unknown>> } | null {
    if (!obj || typeof obj !== 'object' || depth > 6) return null;
    const rec = obj as Record<string, unknown>;
    if (
      Array.isArray(rec.contents) &&
      rec.contents.length > 25 &&
      rec.contents.some((c) => /Kinematics/i.test(String((c as Record<string, unknown>)?.title || '')))
    ) {
      return rec as { contents: Array<Record<string, unknown>> };
    }
    for (const k of Object.keys(rec)) {
      const r = findTree(rec[k], depth + 1);
      if (r) return r;
    }
    return null;
  }

  const tree = findTree(data);
  if (!tree) throw new Error('Could not parse College Physics 2e TOC tree');

  const specs: TocLessonSpec[] = [];
  for (const chObj of tree.contents) {
    const rawChTitle = cleanText(String(chObj.title || '').replace(/<[^>]+>/g, ' '));
    const chMatch = rawChTitle.match(/^(\d+)\s+(.+)$/);
    if (!chMatch) continue;
    const chapterNum = Number(chMatch[1]);
    const chapterName = chMatch[2].trim();
    const chapterTitle = `Chapter ${chapterNum}: ${chapterName}`;
    const children = (chObj.contents as Array<Record<string, unknown>>) || [];

    for (const item of children) {
      const slug = String(item.slug || '').trim().toLowerCase();
      const rawTitle = cleanText(String(item.title || '').replace(/<[^>]+>/g, ' '));
      if (!slug) continue;

      if (slug.startsWith(`${chapterNum}-introduction`)) {
        specs.push({
          chapterNum,
          chapterTitle,
          sectionCode: `${chapterNum}.0`,
          slug,
          title: `${chapterNum}.0 Introduction: ${chapterName}`,
          isIntro: true,
        });
      } else {
        const secMatch = slug.match(/^(\d+)-(\d+)-/);
        if (secMatch && Number(secMatch[1]) === chapterNum) {
          const code = `${secMatch[1]}.${secMatch[2]}`;
          const normalizedTitle = /^\d+\.\d+\b/.test(rawTitle) ? rawTitle : `${code} ${rawTitle}`;
          specs.push({
            chapterNum,
            chapterTitle,
            sectionCode: code,
            slug,
            title: normalizedTitle,
            isIntro: false,
          });
        }
      }
    }
  }
  return specs;
}

function normalizeOpenStaxImgUrl(srcUrl: string): string | null {
  const trimmed = srcUrl.trim();
  if (!trimmed || /^data:/i.test(trimmed) || /logo|icon/i.test(trimmed)) return null;
  const abs = trimmed.startsWith('//')
    ? `https:${trimmed}`
    : trimmed.startsWith('/')
      ? `https://openstax.org${trimmed}`
      : trimmed;
  if (!/^https:\/\/(openstax|cnx|images\.openstax)\.org\//i.test(abs)) return null;
  return abs;
}

async function downloadAndCompressFigure(
  srcUrl: string,
  slug: string,
  fileIndex: number,
  skipDownload: boolean
): Promise<string | null> {
  const absUrl = normalizeOpenStaxImgUrl(srcUrl);
  if (!absUrl) return null;

  const dir = path.join(ASSET_BASE_DIR, slug);
  const fileName = `fig-${fileIndex}.webp`;
  const finalPath = path.join(dir, fileName);
  const publicUrl = `/course-assets/${BOOK_SLUG}/${slug}/${fileName}`;

  if (fs.existsSync(finalPath) && fs.statSync(finalPath).size >= 400) return publicUrl;
  if (skipDownload) return absUrl;

  try {
    const res = await fetchWithRetry(absUrl, `${slug}/fig-${fileIndex}`, 3);
    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    if (!ctype.startsWith('image/') || ctype.includes('svg')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 400 || buf.length > 8_000_000) return null;

    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(CACHE_ROOT, { recursive: true });
    const tmpIn = path.join(CACHE_ROOT, `tmp-${slug}-${fileIndex}-${Date.now()}.img`);
    fs.writeFileSync(tmpIn, buf);

    try {
      await execFileAsync('convert', [tmpIn, '-resize', '720>', '-strip', '-quality', '62', finalPath]);
      if (fs.existsSync(finalPath) && fs.statSync(finalPath).size >= 400) return publicUrl;
    } catch {
      if (ctype.includes('webp') && buf.length < 220_000) {
        fs.writeFileSync(finalPath, buf);
        return publicUrl;
      }
      return absUrl;
    } finally {
      try {
        if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn);
      } catch {
        // ignore cleanup error
      }
    }
  } catch {
    return absUrl;
  }
  return absUrl;
}

interface ParsedPageResult {
  learningObjectives: string[];
  blocks: ContentBlock[];
  rawText: string;
  figureCount: number;
  exampleCount: number;
  tableCount: number;
  equationCount: number;
  firstFigureUrl?: string;
}

function parseTableBlock($: cheerio.CheerioAPI, tableEl: Element, title?: string): ContentBlock | null {
  const $t = $(tableEl);
  const headers: string[] = [];
  $t.find('thead tr').first().find('th, td').each((_, cell) => {
    headers.push(extractInlineText($, cell));
  });
  const rows: string[][] = [];
  $t.find('tbody tr').each((_, tr) => {
    const cells: string[] = [];
    $(tr).find('td, th').each((__, cell) => {
      cells.push(extractInlineText($, cell));
    });
    if (cells.some((c) => c.length > 0)) rows.push(cells);
  });
  if (headers.length === 0 && rows.length > 0) headers.push(...rows.shift()!);
  if (headers.length === 0 && rows.length === 0) return null;

  const caption =
    title ||
    extractInlineText($, $t.find('caption').first()[0]) ||
    extractInlineText($, $t.closest('.os-table').find('.os-table-title, .os-title').first()[0]);

  return { type: 'table', ...(caption ? { title: caption } : {}), headers, rows };
}

function extractEquationText($: cheerio.CheerioAPI, eqEl: Element): string {
  const $clone = $(eqEl).clone();
  const numEl = $clone.find('.os-equation-number').first();
  const eqNum = cleanText(numEl.text());
  numEl.remove();
  const eqBody = extractInlineText($, $clone[0]);
  if (!eqBody) return '';
  if (eqNum && !eqBody.endsWith(eqNum) && !eqBody.endsWith(`(${eqNum})`)) {
    return `${eqBody}  (${eqNum})`;
  }
  return eqBody;
}

async function parseOpenStaxPageVerbatim(
  html: string,
  spec: TocLessonSpec,
  skipDownload: boolean
): Promise<ParsedPageResult> {
  const $ = cheerio.load(html);
  const pageRoot = $('div[data-type="page"]').first().length
    ? $('div[data-type="page"]').first()
    : $('main').first();

  pageRoot.find('annotation-xml, annotation').remove();
  pageRoot
    .find(
      'section.exercises, section.section-exercises, section.conceptual-questions, section.problems-exercises, section.section-summary, section.key-equations, section.key-terms, section.glossary, div[data-type="glossary"], .os-eot-container, .footnote-refs'
    )
    .remove();

  const learningObjectives: string[] = [];
  pageRoot.find('div[data-type="abstract"], section.learning-objectives').each((_, abs) => {
    $(abs)
      .find('li')
      .each((__, li) => {
        const txt = extractInlineText($, li);
        if (txt && txt.length > 5 && learningObjectives.length < 10) learningObjectives.push(txt);
      });
    $(abs).remove();
  });

  pageRoot.find('> header, > div[data-type="document-title"], > h1[data-type="document-title"], > h2[data-type="document-title"]').remove();
  pageRoot.find('h1').first().each((_, h1) => {
    if (cleanText($(h1).text()).toLowerCase() === spec.title.toLowerCase()) $(h1).remove();
  });

  const blocks: ContentBlock[] = [];
  let figureCount = 0;
  let exampleCount = 0;
  let tableCount = 0;
  let equationCount = 0;
  let firstFigureUrl: string | undefined;

  const resolveFigureAsset = async (figEl: Element, captionText: string): Promise<CapturedAsset | null> => {
    const $img = $(figEl).find('img').first();
    const src = $img.attr('src') || $img.attr('data-src') || '';
    if (!src) return null;
    const nextIdx = figureCount + 1;
    const localUrl = await downloadAndCompressFigure(src, spec.slug, nextIdx, skipDownload);
    if (!localUrl) return null;
    const alt = cleanText($img.attr('alt') || '');
    const caption = captionText || alt || `Figure from ${spec.title}`;
    if (!firstFigureUrl) firstFigureUrl = localUrl;
    figureCount += 1;
    return { id: `${spec.slug}-fig-${figureCount}`, kind: 'figure', imageUrl: localUrl, caption };
  };

  const parseExampleBlock = async (exEl: Element): Promise<{ example: ContentBlock | null; extraFigures: ContentBlock[] }> => {
    const $ex = $(exEl);
    const label = cleanText(
      `${$ex.find('> header .os-title-label').first().text()} ${$ex.find('> header .os-number').first().text()}`
    ) || 'Worked Example';
    const body = $ex.find('.body').first().length ? $ex.find('.body').first() : $ex.find('> section').first();
    if (!body.length) return { example: null, extraFigures: [] };

    type Seg = 'problem' | 'solution' | 'check' | 'answer';
    let seg: Seg = 'problem';
    let title = '';
    const problemLines: string[] = [];
    const solutionLines: string[] = [];
    const checkLines: string[] = [];
    const answerLines: string[] = [];
    const extraFigures: ContentBlock[] = [];

    const pushText = (txt: string) => {
      const clean = cleanText(txt);
      if (!clean) return;
      if (seg === 'problem') problemLines.push(clean);
      else if (seg === 'solution') solutionLines.push(clean);
      else if (seg === 'check') checkLines.push(clean);
      else answerLines.push(clean);
    };

    let inlineBuf = '';
    const flushInline = () => {
      if (inlineBuf.trim()) {
        pushText(inlineBuf);
        inlineBuf = '';
      }
    };

    const INLINE_TAGS = new Set(['span', 'strong', 'em', 'b', 'i', 'sub', 'sup', 'a', 'math', 'code', 'abbr']);
    const handleNode = async (node: AnyNode) => {
      if (node.type === 'text') {
        inlineBuf += (node as { data?: string }).data || '';
        return;
      }
      if (node.type !== 'tag') return;
      const el = node as Element;
      const tag = el.name.toLowerCase();
      const $el = $(el);

      if (INLINE_TAGS.has(tag)) {
        inlineBuf += richNodeToText($, el);
        return;
      }
      flushInline();

      if (tag === 'h3' || tag === 'h4' || tag === 'h5') {
        const h = extractInlineText($, el);
        const hl = h.toLowerCase();
        if (/^solution\b/.test(hl)) { seg = 'solution'; return; }
        if (/^strategy\b/.test(hl)) { pushText('Strategy:'); return; }
        if (/^discussion\b/.test(hl)) { seg = 'solution'; pushText('Discussion:'); return; }
        if (/^(check your learning|check your understanding)\b/.test(hl)) { seg = 'check'; return; }
        if (/^answer\s*:?/.test(hl)) {
          seg = 'answer';
          const rest = h.replace(/^answer\s*:?\s*/i, '').trim();
          if (rest) pushText(rest);
          return;
        }
        if (!title && seg === 'problem' && h.length > 0 && h.length < 140) { title = h; return; }
        pushText(h);
        return;
      }

      if (tag === 'div') {
        const dt = ($el.attr('data-type') || '').toLowerCase();
        const cls = ($el.attr('class') || '').toLowerCase();
        if (dt === 'solution' || cls.includes('os-solution-container')) {
          seg = seg === 'check' ? 'answer' : 'solution';
          for (const k of $el.contents().toArray()) await handleNode(k);
          flushInline();
          return;
        }
        if (dt === 'exercise' || cls.includes('unnumbered')) {
          const headingTxt = extractInlineText($, $el.find('h3, h4, h5, .os-title').first()[0]).toLowerCase();
          if (headingTxt.includes('check your')) seg = 'check';
          for (const k of $el.contents().toArray()) await handleNode(k);
          flushInline();
          return;
        }
        if (cls.includes('os-answer') || dt === 'answer') {
          seg = 'answer';
          for (const k of $el.contents().toArray()) await handleNode(k);
          flushInline();
          return;
        }
        if (dt === 'equation') {
          const eq = extractEquationText($, el);
          if (eq) pushText(eq);
          return;
        }
        if (cls.includes('os-figure')) {
          const figEl = $el.find('figure').first()[0];
          if (figEl) {
            const cap = extractInlineText($, $el.find('.os-caption-container, figcaption').first()[0]);
            const asset = await resolveFigureAsset(figEl, cap);
            if (asset) extraFigures.push({ type: 'figure', capture: asset });
          }
          return;
        }
        if ($el.find('p, h3, h4, h5, div, ul, ol, figure').length > 0) {
          for (const k of $el.contents().toArray()) await handleNode(k);
          flushInline();
          return;
        }
        pushText(extractInlineText($, el));
        return;
      }

      if (tag === 'p') {
        if ($el.find('figure').length > 0) {
          for (const k of $el.contents().toArray()) await handleNode(k);
          flushInline();
          return;
        }
        const txt = extractInlineText($, el);
        if (/^(Check Your Learning|Check Your Understanding)\b/i.test(txt)) {
          seg = 'check';
          const rest = txt.replace(/^(Check Your Learning|Check Your Understanding)\s*:?\s*/i, '').trim();
          if (rest) pushText(rest);
          return;
        }
        if (/^Answer\s*:\s*/i.test(txt)) {
          seg = 'answer';
          const rest = txt.replace(/^Answer\s*:\s*/i, '').trim();
          if (rest) pushText(rest);
          return;
        }
        if (/^Solution\s*$/i.test(txt)) { seg = 'solution'; return; }
        if (/^Discussion\s*$/i.test(txt)) { seg = 'solution'; pushText('Discussion:'); return; }
        pushText(txt);
        return;
      }

      if (tag === 'ul' || tag === 'ol') {
        $el.children('li').each((i, li) => {
          const t = extractInlineText($, li);
          if (t) pushText(tag === 'ol' ? `${i + 1}. ${t}` : `• ${t}`);
        });
        return;
      }

      if (tag === 'section') {
        for (const k of $el.contents().toArray()) await handleNode(k);
        flushInline();
        return;
      }

      if (tag === 'figure') {
        const cap = extractInlineText($, $el.find('figcaption').first()[0] || el);
        const asset = await resolveFigureAsset(el, cap);
        if (asset) extraFigures.push({ type: 'figure', capture: asset });
      }
    };

    for (const k of body.contents().toArray()) await handleNode(k);
    flushInline();

    const problem = problemLines.join('\n').trim();
    const solution = solutionLines.join('\n').trim();
    const checkYourLearning = checkLines.join('\n').trim();
    const answer = answerLines.join('\n').trim();
    if (!problem && !solution) return { example: null, extraFigures };

    return {
      example: {
        type: 'example',
        label,
        title: title || label,
        problem: problem || title,
        solution,
        ...(checkYourLearning ? { checkYourLearning } : {}),
        ...(answer ? { answer } : {}),
      },
      extraFigures,
    };
  };

  const walk = async (container: Element) => {
    const children = $(container).contents().toArray();
    for (const node of children) {
      if (node.type !== 'tag') continue;
      const el = node as Element;
      const tag = el.name.toLowerCase();
      const $el = $(el);
      const cls = $el.attr('class') || '';
      const dt = ($el.attr('data-type') || '').toLowerCase();

      if (/^(exercises|section-exercises|section-summary|key-equations|key-terms|glossary)$/i.test(dt)) continue;
      if (/os-glossary|os-summary|os-key-equations|os-key-terms/i.test(cls)) continue;

      if (tag === 'h2' || tag === 'h3' || tag === 'h4') {
        const text = extractInlineText($, el);
        if (text && !/^learning objectives$/i.test(text) && text.toLowerCase() !== spec.title.toLowerCase()) {
          blocks.push({ type: 'heading', level: tag === 'h2' ? 2 : tag === 'h3' ? 3 : 4, text });
        }
        continue;
      }

      if (dt === 'example') {
        const { example, extraFigures } = await parseExampleBlock(el);
        if (example) {
          blocks.push(example);
          exampleCount += 1;
        }
        for (const figBlock of extraFigures) blocks.push(figBlock);
        continue;
      }

      if (dt === 'note') {
        const rawTitle = extractInlineText($, $el.find('> header .os-title, > .title, > h3, > h4').first()[0]);
        const bodyEl = $el.find('.os-note-body').first().length
          ? $el.find('.os-note-body').first()
          : $el.find('> section').first().length
            ? $el.find('> section').first()
            : $el;
        const bodyParas: string[] = [];
        const links: string[] = [];
        bodyEl.find('a[href]').each((_, a) => {
          const href = $(a).attr('href') || '';
          if (/^https?:\/\//i.test(href) && !/openstax\.org\/books\/college-physics-2e/i.test(href)) {
            links.push(href);
          }
        });
        bodyEl.find('p').each((_, p) => {
          const t = extractInlineText($, p);
          if (t && t !== rawTitle) bodyParas.push(t);
        });
        bodyEl.find('li').each((_, li) => {
          const t = extractInlineText($, li);
          if (t) bodyParas.push(`• ${t}`);
        });
        if (bodyParas.length === 0) {
          const fallback = extractInlineText($, bodyEl[0]);
          if (fallback && fallback !== rawTitle) bodyParas.push(fallback);
        }
        if (bodyParas.length > 0) {
          if (/(phet|link to learning|interactive)/i.test(rawTitle) && links.length > 0 && bodyParas.join(' ').length < 320) {
            bodyParas.push(`Interactive resource: ${links[0]}`);
          }
          blocks.push({ type: 'callout', title: rawTitle || 'Physics Note', body: bodyParas });
        }
        for (const nf of bodyEl.find('figure').toArray()) {
          const cap = extractInlineText($, $(nf).find('figcaption, .os-caption-container').first()[0]);
          const asset = await resolveFigureAsset(nf, cap);
          if (asset) blocks.push({ type: 'figure', capture: asset });
        }
        continue;
      }

      if (dt === 'equation') {
        const eqText = extractEquationText($, el);
        if (eqText) {
          blocks.push({ type: 'equation', text: eqText });
          equationCount += 1;
        }
        continue;
      }

      if (tag === 'figure' || cls.includes('os-figure')) {
        const figEl = tag === 'figure' ? el : $el.find('figure').first()[0];
        if (figEl) {
          const capText = extractInlineText($, $el.find('.os-caption-container, figcaption').first()[0]);
          const asset = await resolveFigureAsset(figEl, capText);
          if (asset) blocks.push({ type: 'figure', capture: asset });
        }
        continue;
      }

      if (tag === 'table' || cls.includes('os-table')) {
        const tableEl = tag === 'table' ? el : $el.find('table').first()[0];
        const title = cls.includes('os-table')
          ? extractInlineText($, $el.find('.os-table-title, .os-title').first()[0])
          : undefined;
        if (tableEl) {
          const tb = parseTableBlock($, tableEl, title);
          if (tb) {
            blocks.push(tb);
            tableCount += 1;
          }
        }
        continue;
      }

      if (tag === 'p') {
        if ($el.find('figure, table').length > 0) {
          await walk(el);
          continue;
        }
        const txt = extractInlineText($, el);
        if (txt) blocks.push({ type: 'paragraph', text: txt });
        continue;
      }

      if (tag === 'ul' || tag === 'ol') {
        const items: string[] = [];
        $el.children('li').each((_, li) => {
          const t = extractInlineText($, li);
          if (t) items.push(t);
        });
        if (items.length > 0) blocks.push({ type: 'list', ordered: tag === 'ol', items });
        continue;
      }

      if (tag === 'section' || tag === 'div' || tag === 'article' || tag === 'main') {
        await walk(el);
      }
    }
  };

  if (pageRoot.length) await walk(pageRoot[0]);

  const deduped: ContentBlock[] = [];
  for (const b of blocks) {
    const prev = deduped[deduped.length - 1];
    if (b.type === 'heading' && prev?.type === 'heading' && b.text === prev.text) continue;
    deduped.push(b);
  }

  return {
    learningObjectives,
    blocks: deduped,
    rawText: deduped.map(blockToPlainText).filter(Boolean).join('\n\n'),
    figureCount,
    exampleCount,
    tableCount,
    equationCount,
    firstFigureUrl,
  };
}

function blockToPlainText(b: ContentBlock): string {
  switch (b.type) {
    case 'heading': return b.text;
    case 'paragraph': return b.text;
    case 'equation': return `Equation: ${b.text}`;
    case 'list': return b.items.map((it, i) => (b.ordered ? `${i + 1}. ${it}` : `- ${it}`)).join('\n');
    case 'table':
      return [b.title ? `Table: ${b.title}` : '', b.headers.join(' | '), ...b.rows.map((r) => r.join(' | '))]
        .filter(Boolean)
        .join('\n');
    case 'example':
      return [
        `${b.label}: ${b.title}`,
        `Problem: ${b.problem}`,
        b.solution ? `Solution: ${b.solution}` : '',
        b.checkYourLearning ? `Check Your Understanding: ${b.checkYourLearning}` : '',
        b.answer ? `Answer: ${b.answer}` : '',
      ].filter(Boolean).join('\n');
    case 'callout': return `${b.title}\n${b.body.join('\n')}`;
    case 'figure': return `[Figure: ${b.capture.caption}]`;
  }
}

function splitBlocksIntoModules(
  lessonId: string,
  lessonTitle: string,
  blocks: ContentBlock[]
): Array<{ id: string; order: number; title: string; rawText: string; estimatedMinutes: number; blocks: ContentBlock[] }> {
  const TARGET_CHARS = 3400;
  const MAX_CHARS = 5400;
  const MIN_TAIL_CHARS = 900;
  if (blocks.length === 0) return [];

  const totalChars = blocks.reduce((sum, b) => sum + blockToPlainText(b).length, 0);
  if (totalChars <= 4200) {
    const firstHeading = blocks.find((b) => b.type === 'heading');
    const rawText = blocks.map(blockToPlainText).filter(Boolean).join('\n\n');
    return [{
      id: `${lessonId}-m1`,
      order: 0,
      title: firstHeading?.type === 'heading' ? firstHeading.text : lessonTitle,
      rawText,
      estimatedMinutes: Math.max(3, Math.ceil(rawText.length / 950)),
      blocks,
    }];
  }

  const groups: ContentBlock[][] = [];
  let current: ContentBlock[] = [];
  let currentLen = 0;

  for (const b of blocks) {
    const bLen = blockToPlainText(b).length;
    const isMajorHeading = b.type === 'heading' && (b.level === 2 || b.level === 3);
    if (isMajorHeading && currentLen >= TARGET_CHARS * 0.6 && current.length >= 2) {
      groups.push(current);
      current = [b];
      currentLen = bLen;
      continue;
    }
    if (currentLen + bLen > MAX_CHARS && current.length >= 2 && b.type !== 'figure') {
      groups.push(current);
      current = [b];
      currentLen = bLen;
      continue;
    }
    current.push(b);
    currentLen += bLen;
  }
  if (current.length > 0) groups.push(current);

  if (groups.length >= 2) {
    const last = groups[groups.length - 1];
    const lastLen = last.reduce((s, b) => s + blockToPlainText(b).length, 0);
    if (lastLen < MIN_TAIL_CHARS) {
      groups[groups.length - 2] = [...groups[groups.length - 2], ...last];
      groups.pop();
    }
  }

  return groups.map((g, idx) => {
    const firstHeading = g.find((b) => b.type === 'heading');
    const firstExample = g.find((b) => b.type === 'example');
    const headingText =
      firstHeading?.type === 'heading'
        ? firstHeading.text
        : firstExample?.type === 'example'
          ? `${firstExample.label}: ${firstExample.title}`
          : `${lessonTitle} (Part ${idx + 1})`;
    const title = groups.length === 1 ? headingText : `Module ${idx + 1}: ${headingText}`;
    const rawText = g.map(blockToPlainText).filter(Boolean).join('\n\n');
    return {
      id: `${lessonId}-m${idx + 1}`,
      order: idx,
      title: title.slice(0, 140),
      rawText,
      estimatedMinutes: Math.max(3, Math.ceil(rawText.length / 950)),
      blocks: g,
    };
  });
}

function buildChunksFallback(
  lessonId: string,
  modules: Array<{ title: string; blocks: ContentBlock[] }>
): LessonChunk[] {
  return modules.slice(0, 5).map((m, idx) => {
    const firstPara = m.blocks.find((b) => b.type === 'paragraph');
    const eqBlock = m.blocks.find((b) => b.type === 'equation');
    const exBlock = m.blocks.find((b) => b.type === 'example');
    const listBlock = m.blocks.find((b) => b.type === 'list');
    const figs = m.blocks
      .filter((b): b is Extract<ContentBlock, { type: 'figure' }> => b.type === 'figure')
      .map((b) => b.capture);
    const coreDetails =
      listBlock && listBlock.type === 'list'
        ? listBlock.items.slice(0, 4)
        : m.blocks
            .filter((b): b is Extract<ContentBlock, { type: 'paragraph' }> => b.type === 'paragraph')
            .slice(1, 4)
            .map((b) => b.text.slice(0, 220));
    return {
      id: `${lessonId}-chunk-${idx + 1}`,
      heading: m.title,
      simpleExplanation:
        firstPara && firstPara.type === 'paragraph'
          ? firstPara.text.slice(0, 420)
          : `Study ${m.title} directly in the verbatim textbook modules.`,
      coreDetails: coreDetails.length > 0 ? coreDetails : [m.title],
      ...(eqBlock && eqBlock.type === 'equation' ? { formulaText: eqBlock.text } : {}),
      ...(exBlock && exBlock.type === 'example'
        ? {
            exampleTitle: `${exBlock.label}: ${exBlock.title}`,
            exampleWalkthrough: exBlock.solution.slice(0, 400) || exBlock.problem.slice(0, 300),
          }
        : {}),
      captures: figs.slice(0, 3),
    };
  });
}

const ai = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    })
  : null;

const moduleQuizBatchSchema = {
  type: 'object',
  properties: {
    modules: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          moduleId: { type: 'string' },
          questions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                question: { type: 'string' },
                options: { type: 'array', items: { type: 'string' } },
                correctIndex: { type: 'integer' },
                explanation: { type: 'string' },
              },
              required: ['question', 'options', 'correctIndex', 'explanation'],
            },
          },
        },
        required: ['moduleId', 'questions'],
      },
    },
  },
  required: ['modules'],
};

function sanitizeQuizPool(raw: unknown, prefix: string): QuizQuestion[] {
  if (!Array.isArray(raw)) return [];
  const out: QuizQuestion[] = [];
  for (let i = 0; i < raw.length; i++) {
    const q = raw[i] as Partial<QuizQuestion>;
    if (!q || typeof q.question !== 'string' || !q.question.trim()) continue;
    if (!Array.isArray(q.options) || q.options.length < 4) continue;
    const opts = q.options.slice(0, 4).map((o) => String(o || '').trim());
    if (opts.some((o) => !o)) continue;
    const ci =
      typeof q.correctIndex === 'number' && Number.isInteger(q.correctIndex)
        ? Math.max(0, Math.min(3, q.correctIndex))
        : 0;
    out.push({
      id: `${prefix}-q${i + 1}`,
      question: q.question.trim(),
      options: opts,
      correctIndex: ci,
      explanation: String(q.explanation || '').trim() || `Correct answer: ${opts[ci]}`,
    });
  }
  return out;
}

function buildFallbackModuleQuiz(
  mod: { id: string; title: string; rawText: string },
  lessonQuizPool: QuizQuestion[]
): QuizQuestion[] {
  const sentences = mod.rawText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 45 && s.length <= 210 && !/^\[Figure:/i.test(s));

  const out: QuizQuestion[] = [];
  for (let i = 0; i < Math.min(5, sentences.length); i++) {
    const target = sentences[i];
    out.push({
      id: `${mod.id}-fq${i + 1}`,
      question: `According to "${mod.title}", which statement is accurate?`,
      options: [
        target,
        'This section explicitly states the opposite physical relationship as a universal law.',
        'This concept applies only outside physical systems and never to measurable quantities.',
        'No physical units, definitions, or relationships are introduced in this module.',
      ],
      correctIndex: 0,
      explanation: `From ${mod.title}: ${target}`,
    });
  }
  let k = 0;
  while (out.length < 5 && k < lessonQuizPool.length) {
    out.push({ ...lessonQuizPool[k], id: `${mod.id}-lq${k + 1}` });
    k += 1;
  }
  return out.slice(0, 8);
}

/**
 * Generates quizzes strictly respecting Gemini Free Tier 15 RPM limit:
 * batches 6 modules per request, spaced ~4.4s apart (~13.6 RPM).
 */
async function generateQuizzesRateLimited(
  allModules: Array<{ id: string; title: string; rawText: string }>,
  quizCache: Record<string, QuizQuestion[]>
): Promise<void> {
  if (!ai) return;
  const missing = allModules.filter((m) => !quizCache[m.id] || quizCache[m.id].length < 5);
  if (missing.length === 0) return;

  const BATCH_SIZE = 6;
  const batches: Array<typeof missing> = [];
  for (let i = 0; i < missing.length; i += BATCH_SIZE) {
    batches.push(missing.slice(i, i + BATCH_SIZE));
  }
  console.log(`Generating AI module quizzes for ${missing.length} modules in ${batches.length} rate-limited batches (~${Math.ceil(batches.length * 4.5 / 60)} min)...`);

  let doneBatches = 0;
  let aiHits = 0;
  let fbHits = 0;

  for (const slice of batches) {
    const startMs = Date.now();
    const prompt = `Generate module-specific physics mastery quiz questions strictly from each OpenStax College Physics 2e module below.

Modules:
${slice
  .map(
    (m) => `### MODULE ID: ${m.id}
TITLE: ${m.title}
EXACT MODULE TEXT:
${m.rawText.slice(0, 3600)}`
  )
  .join('\n\n---\n\n')}

Rules:
- For EVERY moduleId listed above, output 5 distinct multiple-choice questions.
- Every question MUST test concrete physics facts, definitions, formulas, SI units, calculations, or worked examples from that EXACT module text.
- Each question must have 4 concise, plausible options, correctIndex (0-3), and a clear 1-sentence explanation.`;

    let text = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const interaction = await Promise.race([
          ai.interactions.create({
            model: 'gemini-3.5-flash-lite',
            input: prompt,
            system_instruction:
              'You write crisp, rigorous physics comprehension quizzes strictly grounded in the provided OpenStax College Physics 2e module text.',
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: moduleQuizBatchSchema,
            },
            generation_config: { thinking_level: 'minimal' },
            store: false,
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Gemini timeout')), 28_000)
          ),
        ]);
        text = interaction.output_text || '';
        if (text) break;
      } catch (err: unknown) {
        const e = err as { status?: number; statusCode?: number; message?: string };
        const code = e?.status ?? e?.statusCode ?? 0;
        const waitMatch = String(e?.message || '').match(/retry in (\d+)s/i);
        if ((code === 429 || code === 503 || code === 500) && attempt < 2) {
          const waitMs = waitMatch ? (Number(waitMatch[1]) + 2) * 1000 : 12_000 + attempt * 8000;
          await sleep(waitMs);
          continue;
        }
        break;
      }
    }

    if (text) {
      try {
        const parsed = JSON.parse(text) as { modules?: Array<{ moduleId: string; questions: unknown }> };
        for (const item of parsed.modules || []) {
          const cleanPool = sanitizeQuizPool(item.questions, item.moduleId);
          if (cleanPool.length >= 5) {
            quizCache[item.moduleId] = cleanPool;
            aiHits += 1;
          }
        }
      } catch {
        // leave unpopulated for next check
      }
    }

    for (const m of slice) {
      if (!quizCache[m.id] || quizCache[m.id].length < 5) {
        fbHits += 1;
      }
    }

    doneBatches += 1;
    if (doneBatches % 5 === 0 || doneBatches === batches.length) {
      fs.writeFileSync(MODULE_QUIZ_CACHE_PATH, JSON.stringify(quizCache), 'utf8');
      console.log(`  [quizzes] batch ${doneBatches}/${batches.length} (aiModules=${aiHits}, missed=${fbHits})`);
    }

    const elapsed = Date.now() - startMs;
    const minIntervalMs = 4500;
    if (elapsed < minIntervalMs && doneBatches < batches.length) {
      await sleep(minIntervalMs - elapsed);
    }
  }
}

async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const skipAi = args.includes('--skip-ai');
  const skipDownload = args.includes('--skip-download');
  const skipExercises = args.includes('--skip-exercises');
  const limitArg = args.find((a) => a.startsWith('--limit='));
  const maxLessons = limitArg ? Number(limitArg.split('=')[1]) : Infinity;

  fs.mkdirSync(CACHE_ROOT, { recursive: true });

  const existingBundle = JSON.parse(fs.readFileSync(COURSE_JSON_PATH, 'utf8')) as FullCourseBundle;
  const existingBySlug = new Map<string, LessonData>();
  for (const l of existingBundle.lessons) {
    const slugMatch = (l.sourceUrl || '').match(/\/pages\/([^/?#]+)/i);
    if (slugMatch) existingBySlug.set(slugMatch[1].toLowerCase(), l);
  }

  console.log('Fetching full OpenStax College Physics 2e Table of Contents...');
  const allSpecs = await fetchFullPhysicsToc();
  const targetSpecs = allSpecs.slice(0, maxLessons);
  console.log(`Found ${allSpecs.length} sections across ${new Set(allSpecs.map((s) => s.chapterNum)).size} chapters. Processing ${targetSpecs.length}...`);

  const htmlBySlug = new Map<string, string>();
  let fetched = 0;
  await runPool(targetSpecs, 10, async (spec) => {
    const html = await fetchHtmlCached(`${BOOK_BASE}/${spec.slug}`, spec.slug);
    htmlBySlug.set(spec.slug, html);
    fetched += 1;
    if (fetched % 40 === 0 || fetched === targetSpecs.length) {
      console.log(`  [html] ${fetched}/${targetSpecs.length} pages cached`);
    }
  });

  let totalBlocks = 0;
  let totalExamples = 0;
  let totalTables = 0;
  let totalFigures = 0;
  let totalEquations = 0;
  let totalModules = 0;
  let totalChars = 0;
  let parsedDone = 0;

  const parsedEntries = await runPool(targetSpecs, 6, async (spec, idx) => {
    const existing = existingBySlug.get(spec.slug);
    const lessonId = existing?.id || `${String(idx + 1).padStart(3, '0')}-${spec.slug.slice(0, 48)}`;
    const html = htmlBySlug.get(spec.slug) || '';
    const parsed = await parseOpenStaxPageVerbatim(html, spec, skipDownload);
    const modulesNoQuiz = splitBlocksIntoModules(lessonId, spec.title, parsed.blocks);

    totalBlocks += parsed.blocks.length;
    totalExamples += parsed.exampleCount;
    totalTables += parsed.tableCount;
    totalFigures += parsed.figureCount;
    totalEquations += parsed.equationCount;
    totalModules += modulesNoQuiz.length;
    totalChars += parsed.rawText.length;
    parsedDone += 1;
    if (parsedDone % 35 === 0 || parsedDone === targetSpecs.length) {
      console.log(`  [parse+img] ${parsedDone}/${targetSpecs.length} (${totalFigures} figs, ${totalEquations} eqs, ${totalExamples} ex)`);
    }
    return { spec, order: idx, lessonId, existing, parsed, modulesNoQuiz };
  });

  console.log(`Parsed verbatim Physics 2e: ${totalModules} modules, ${totalBlocks} blocks, ${totalFigures} figures, ${totalEquations} equations, ${totalExamples} examples, ${totalTables} tables, ${(totalChars / 1_000_000).toFixed(2)}M chars.`);

  let quizCache: Record<string, QuizQuestion[]> = {};
  if (fs.existsSync(MODULE_QUIZ_CACHE_PATH)) {
    quizCache = JSON.parse(fs.readFileSync(MODULE_QUIZ_CACHE_PATH, 'utf8')) as Record<string, QuizQuestion[]>;
  }

  if (!skipAi && ai && !dryRun) {
    const allModules = parsedEntries.flatMap((e) => e.modulesNoQuiz);
    await generateQuizzesRateLimited(allModules, quizCache);
  }

  let chapterExercisesByNum: Record<string, PracticeExercise[]> = {};
  if (fs.existsSync(EXERCISES_CACHE_PATH)) {
    chapterExercisesByNum = JSON.parse(fs.readFileSync(EXERCISES_CACHE_PATH, 'utf8')) as Record<string, PracticeExercise[]>;
  }

  const uniqueChapterNums = [...new Set(targetSpecs.map((s) => s.chapterNum))].filter((c) => c >= 3);
  if (!skipExercises && !dryRun && uniqueChapterNums.length > 0) {
    const missingCh = uniqueChapterNums.filter((c) => !chapterExercisesByNum[String(c)]);
    console.log(`Fetching OpenStax chapter exercises for ${missingCh.length} chapters...`);
    let chDone = 0;
    await runPool(missingCh, 4, async (chNum) => {
      try {
        const parsedEx = await fetchOpenStaxChapterExercises({
          bookSlug: BOOK_SLUG,
          chapterNumber: chNum,
          downloadFigures: false,
        });
        chapterExercisesByNum[String(chNum)] = parsedEx
          .filter((ex) => Boolean(ex.officialAnswer && ex.officialAnswer.trim()))
          .map((ex) => toPracticeExercise(ex, ''));
      } catch (err) {
        console.warn(`  [exercises] Ch ${chNum} skipped:`, err instanceof Error ? err.message : err);
        chapterExercisesByNum[String(chNum)] = [];
      }
      chDone += 1;
      if (chDone % 8 === 0 || chDone === missingCh.length) {
        fs.writeFileSync(EXERCISES_CACHE_PATH, JSON.stringify(chapterExercisesByNum), 'utf8');
        console.log(`  [exercises] ${chDone}/${missingCh.length} chapters fetched`);
      }
    });
  }

  const exercisesBySection = new Map<string, PracticeExercise[]>();
  for (const [chKey, exList] of Object.entries(chapterExercisesByNum)) {
    const chSpecs = allSpecs.filter((s) => s.chapterNum === Number(chKey) && !s.isIntro);
    for (const ex of exList) {
      const code = extractSectionCode(ex.number) || '';
      const matchedSpec = chSpecs.find((s) => code && s.sectionCode === code) || chSpecs[0];
      if (!matchedSpec) continue;
      const list = exercisesBySection.get(matchedSpec.slug) || [];
      if (list.length < 40) list.push(ex);
      exercisesBySection.set(matchedSpec.slug, list);
    }
  }

  const lessons: LessonData[] = parsedEntries.map((entry) => {
    const { spec, order, lessonId, existing, parsed, modulesNoQuiz } = entry;
    const modules: LessonModule[] = modulesNoQuiz.map((m) => {
      const cachedPool = quizCache[m.id];
      const quizPool =
        cachedPool && cachedPool.length >= 5
          ? cachedPool
          : buildFallbackModuleQuiz(m, existing?.quizPool || []);
      return { ...m, quizPool };
    });

    const lessonQuizPool =
      existing?.quizPool && existing.quizPool.length >= 5
        ? existing.quizPool
        : modules
            .flatMap((m) => m.quizPool.slice(0, 2))
            .slice(0, 10)
            .map((q, qi) => ({ ...q, id: `${lessonId}-lq-${qi + 1}` }));

    const exercises =
      existing?.exercises && existing.exercises.length > 0
        ? existing.exercises
        : exercisesBySection.get(spec.slug) || [];

    const totalMinutes = modules.reduce((s, m) => s + m.estimatedMinutes, 0);
    const fullPageImageUrl = parsed.firstFigureUrl || existing?.fullPageImageUrl;

    return {
      id: lessonId,
      order,
      chapterTitle: spec.chapterTitle,
      title: spec.title,
      sourceUrl: `${BOOK_BASE}/${spec.slug}`,
      ...(fullPageImageUrl ? { fullPageImageUrl } : {}),
      rawText: parsed.rawText,
      estimatedMinutes: Math.max(4, totalMinutes || existing?.estimatedMinutes || 6),
      learningObjectives:
        parsed.learningObjectives.length > 0
          ? parsed.learningObjectives
          : existing?.learningObjectives || [],
      chunks:
        existing?.chunks && existing.chunks.length > 0
          ? existing.chunks
          : buildChunksFallback(lessonId, modules),
      modules,
      contentVersion: 2,
      quizPool: lessonQuizPool,
      ...(exercises.length > 0 ? { exercises } : {}),
    };
  });

  if (dryRun) {
    console.log('Dry run complete.');
    return;
  }

  const chapterMap = new Map<string, string[]>();
  for (const l of lessons) {
    const list = chapterMap.get(l.chapterTitle) || [];
    list.push(l.id);
    chapterMap.set(l.chapterTitle, list);
  }
  const chapters: ChapterOutline[] = Array.from(chapterMap.entries()).map(
    ([title, lessonIds], idx) => ({ id: `chapter-${idx + 1}`, title, lessonIds })
  );

  const outBundle: FullCourseBundle = {
    course: {
      ...existingBundle.course,
      subtitle: `Full verbatim OpenStax edition · ${chapters.length} chapters · ${lessons.length} lessons · ${totalModules} modules with diagrams, formulas & quizzes`,
      totalPages: lessons.length,
      processedPages: lessons.length,
      chapters,
    },
    lessons,
  };

  fs.writeFileSync(COURSE_JSON_PATH, JSON.stringify(outBundle), 'utf8');
  const sizeMB = fs.statSync(COURSE_JSON_PATH).size / (1024 * 1024);
  console.log(`Saved ${COURSE_JSON_PATH} (${sizeMB.toFixed(2)} MB) — ${chapters.length} chapters, ${lessons.length} lessons, ${totalModules} modules, ${totalFigures} figures, ${totalEquations} equations, ${totalExamples} examples.`);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
