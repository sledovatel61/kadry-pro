import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import pageDates from '../content/pages-lastmod.json' with { type: 'json' };
import { publishedArticles } from '../src/pages/articles/_data.ts';
import { articleUrl } from '../src/shared/articles-schema.ts';

const publishedSitemap = resolve(import.meta.dirname, '../../sitemap.xml');
const builtSitemap = resolve(import.meta.dirname, '../pages-dist/sitemap.xml');

test('sitemap сохраняет адреса и заявленные даты существенных изменений', () => {
  const xml = readFileSync(existsSync(builtSitemap) ? builtSitemap : publishedSitemap, 'utf8');
  const expected = new Map(Object.entries(pageDates));
  for (const article of publishedArticles()) {
    const date = article.updated_at ?? article.published_at;
    assert.ok(date, `${article.slug}: у опубликованной статьи нужна дата`);
    expected.set(articleUrl(article.slug), date.slice(0, 10));
  }

  const entries = [...xml.matchAll(/<loc>https:\/\/kadry-pro\.ru([^<]*)<\/loc>\s*<lastmod>([^<]*)<\/lastmod>/g)];
  assert.equal(entries.length, expected.size);
  assert.equal([...xml.matchAll(/<loc>/g)].length, expected.size, 'лишние или неполные адреса');
  const actual = new Map(entries.map(([, path, date]) => [path, date]));
  assert.deepEqual(actual, expected);
  for (const [path, date] of actual) {
    assert.match(date, /^\d{4}-\d{2}-\d{2}$/, path);
    assert.equal(new Date(date).toISOString().slice(0, 10), date, path);
  }
});
