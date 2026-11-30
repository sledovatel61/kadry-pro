/**
 * lastmod в sitemap.xml — дата коммита, тронувшего страницу, а не дата сборки.
 *
 * Зачем тест. Раньше генератор ставил `new Date()` (момент сборки), поэтому
 * правка одного файла сдвигала lastmod у всех 15 адресов: для поисковика это
 * «обновился весь сайт». Ошибка не бросается в глаза — карта валидная, даты
 * выглядят правдоподобно, и заметить её можно только сравнив с историей.
 * Здесь мы это сравнение и делаем.
 *
 * Проверяем СОБРАННУЮ карту (`site/pages-dist/sitemap.xml`) против git:
 *   - у каждой страницы дата равна дате коммита, тронувшего файл страницы;
 *   - состав адресов совпадает с тем, что генератор должен выпустить:
 *     15 страниц плюс все опубликованные статьи из `content/articles.json`.
 *
 * Тест требует:
 *   1. сборку — `npm run build:pages` (в CI она идёт до тестов);
 *   2. полную историю git — в CI это `fetch-depth: 0` в pages.yml.
 * Если истории нет (мелкий клон), тест не молчит, а явно пропускается с
 * объяснением: пустая проверка «на всякий случай» хуже честного skip.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

import { publishedArticles } from '../src/pages/articles/_data.ts';
import { articleUrl } from '../src/shared/articles-schema.ts';

const SITE_DIR = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(SITE_DIR, '..');
const SITEMAP = resolve(SITE_DIR, 'pages-dist/sitemap.xml');

/** Страницы, которые генератор кладёт в карту: адрес → файл Astro. */
const PAGES: Record<string, string> = {
  '/': 'index.astro',
  '/shablony.html': 'shablony.astro',
  '/services.html': 'services.astro',
  '/shtrafy-git.html': 'shtrafy-git.astro',
  '/lna.html': 'lna.astro',
  '/sout.html': 'sout.astro',
  '/voinskiy-uchet.html': 'voinskiy-uchet.astro',
  '/audit.html': 'audit.astro',
  '/podbor.html': 'podbor.astro',
  '/trudovoy-spor.html': 'trudovoy-spor.astro',
  '/about.html': 'about.astro',
  '/cases.html': 'cases.astro',
  '/contact.html': 'contact.astro',
  '/privacy.html': 'privacy.astro',
  '/consent.html': 'consent.astro',
};

const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** Дата коммита, тронувшего файл, в UTC — то, что обязано попасть в карту. */
function commitDate(relPath: string): string {
  return new Date(git('log', '-1', '--format=%cI', '--', relPath)).toISOString().slice(0, 10);
}

function parseSitemap(): Map<string, string> {
  const xml = readFileSync(SITEMAP, 'utf8');
  const out = new Map<string, string>();
  for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>/g)) {
    out.set(match[1].replace('https://kadry-pro.ru', ''), match[2]);
  }
  return out;
}

/** Адреса статей берём из списка опубликованных, а не переносим в константы. */
const ARTICLE_URLS = publishedArticles().map((article) => articleUrl(article.slug));

const ready = existsSync(SITEMAP);
const hasHistory = (() => {
  try {
    return git('rev-parse', '--is-shallow-repository') === 'false';
  } catch {
    return false;
  }
})();

const skip = !ready
  ? 'нет site/pages-dist/sitemap.xml — сначала npm run build:pages'
  : !hasHistory
    ? 'мелкий клон без истории: нужен fetch-depth: 0, иначе дату коммита не узнать'
    : false;

test('lastmod каждой страницы равен дате коммита, тронувшего её файл', { skip }, () => {
  const map = parseSitemap();
  const mismatches: string[] = [];

  for (const [path, file] of Object.entries(PAGES)) {
    const expected = commitDate(`site/src/pages/${file}`);
    const actual = map.get(path);
    assert.ok(actual, `в карте нет адреса ${path}`);
    if (actual !== expected) mismatches.push(`${path}: в карте ${actual}, коммит ${file} — ${expected}`);
  }

  /* Состав адресов: 15 страниц из PAGES плюс опубликованные статьи. Это и
     заодно проверка, что карта не потеряла и не добавила адрес, — отдельный
     тест для этого не нужен. */
  const expected = [...Object.keys(PAGES), ...ARTICLE_URLS].sort();
  assert.deepEqual([...map.keys()].sort(), expected, 'состав карты: страницы плюс опубликованные статьи');

  assert.deepEqual(mismatches, [], 'lastmod должен совпадать с датой коммита страницы');
});
