/**
 * sitemap.xml — прежние 14 адресов плюс consent.html и опубликованные статьи
 * раздела «Полезное» (/articles/*.html).
 *
 * lastmod — дата последнего изменения САМОЙ страницы (дата коммита, который её
 * тронул), а не дата сборки. Раньше здесь стояла дата сборки, и любая правка
 * любого файла сдвигала lastmod у всех 15 адресов сразу: поисковик видел
 * «обновился весь сайт», хотя изменилась одна страница. Теперь нетронутые
 * страницы держат прежнюю дату.
 *
 * Дата берётся от коммита, а не от mtime файла: в CI файлы создаются заново
 * при checkout, и mtime совпадал бы с моментом сборки — то есть с тем же
 * дефектом. Глубина checkout в пайплайне должна позволять `git log <путь>`
 * (по умолчанию actions/checkout берёт fetch-depth: 1 — этого достаточно,
 * чтобы получить дату HEAD-коммита, который и содержит правку); если git
 * недоступен, откатываемся на дату сборки.
 *
 * Служебные страницы (404, thank-you, thank-you-paid, bundle-download, manage)
 * в карту не попадают.
 */
import type { APIRoute } from 'astro';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { relative, resolve } from 'node:path';
import { publishedArticles } from './articles/_data.ts';
import { articleUrl } from '../shared/articles-schema.ts';

const ORIGIN = 'https://kadry-pro.ru';

/** Дата сборки — запасной вариант, если git недоступен (сборка из архива). */
const BUILD_DATE = new Date().toISOString().slice(0, 10);

/* import.meta.url здесь — .../site/src/pages/sitemap.xml.ts, поэтому корень
   сайта поднимается на два уровня вверх, а корень репозитория — на три. */
const siteRoot = fileURLToPath(new URL('../../', import.meta.url));
const repoRoot = resolve(siteRoot, '..');

/**
 * Дата коммита, тронувшего файл страницы, в формате YYYY-MM-DD (UTC, как
 * требует Google). `--` перед путём обязателен: без него git путает путь с
 * ревизией.
 */
function fileCommitDate(absPath: string): string | null {
  try {
    /* Windows-разделитель превращаем в «/» без литерала с обратной косой:
       в шаблонной строке он читается как экранирование. */
    const rel = relative(repoRoot, absPath).split(String.fromCharCode(92)).join('/');
    const out = execFileSync('git', ['log', '-1', '--format=%cI', '--', rel], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    /* %cI — ISO 8601 с часовым поясом: 2026-11-30T12:00:00+03:00. Берём
       календарную дату в UTC, как требует Google, а не локальную. */
    if (!out) return null;
    const parsed = new Date(out);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
  } catch {
    return null;
  }
}

/** lastmod страницы: дата коммита её файла, иначе дата сборки. */
function pageLastmod(astroFile: string): string {
  return fileCommitDate(resolve(siteRoot, 'src/pages', astroFile)) ?? BUILD_DATE;
}

const PAGES: { path: string; file: string; changefreq: string; priority: string }[] = [
  { path: '/', file: 'index.astro', changefreq: 'weekly', priority: '1.0' },
  { path: '/shablony.html', file: 'shablony.astro', changefreq: 'weekly', priority: '0.9' },
  { path: '/services.html', file: 'services.astro', changefreq: 'weekly', priority: '0.9' },
  { path: '/shtrafy-git.html', file: 'shtrafy-git.astro', changefreq: 'monthly', priority: '0.8' },
  { path: '/lna.html', file: 'lna.astro', changefreq: 'monthly', priority: '0.8' },
  { path: '/sout.html', file: 'sout.astro', changefreq: 'monthly', priority: '0.8' },
  { path: '/voinskiy-uchet.html', file: 'voinskiy-uchet.astro', changefreq: 'monthly', priority: '0.8' },
  { path: '/audit.html', file: 'audit.astro', changefreq: 'monthly', priority: '0.8' },
  { path: '/podbor.html', file: 'podbor.astro', changefreq: 'monthly', priority: '0.8' },
  { path: '/trudovoy-spor.html', file: 'trudovoy-spor.astro', changefreq: 'monthly', priority: '0.8' },
  { path: '/about.html', file: 'about.astro', changefreq: 'monthly', priority: '0.7' },
  { path: '/cases.html', file: 'cases.astro', changefreq: 'monthly', priority: '0.7' },
  { path: '/contact.html', file: 'contact.astro', changefreq: 'monthly', priority: '0.7' },
  { path: '/privacy.html', file: 'privacy.astro', changefreq: 'yearly', priority: '0.3' },
  { path: '/consent.html', file: 'consent.astro', changefreq: 'yearly', priority: '0.3' },
];

export const GET: APIRoute = () => {
  const articleUrls = publishedArticles().map((article) => {
    const lastmod = article.updated_at ?? article.published_at ?? '';
    return {
      path: articleUrl(article.slug),
      lastmod: /^\d{4}-\d{2}-\d{2}/.test(lastmod) ? lastmod.slice(0, 10) : BUILD_DATE,
    };
  });

  const urls = [
    ...PAGES.map((page) => ({ path: page.path, lastmod: pageLastmod(page.file), meta: page })),
    ...articleUrls.map((a) => ({ path: a.path, lastmod: a.lastmod, meta: { changefreq: 'monthly', priority: '0.7' } })),
  ]
    .map(
      (entry) => `  <url>
    <loc>${ORIGIN}${entry.path}</loc>
    <lastmod>${entry.lastmod}</lastmod>
    <changefreq>${entry.meta.changefreq}</changefreq>
    <priority>${entry.meta.priority}</priority>
  </url>`,
    )
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;

  return new Response(xml, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
};
