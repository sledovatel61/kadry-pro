#!/usr/bin/env node
/**
 * Изоляция старого PDF-архива `free-bundle-20.zip`.
 *
 * Зачем. Архив отдаёт 20 бесплатных документов в PDF, тогда как витрина уже
 * выдаёт те же документы редактируемыми DOCX поштучно. Он лежал по
 * прямому адресу `/shablony/free-bundle-20.zip` в трёх копиях дерева
 * (`site/public/shablony/`, корень `shablony/`, `preview/shablony/`) и был
 * связан с четырёх страниц. Пока он на прежнем адресе, любой, кто сохранил
 * ссылку, получает PDF вместо редактируемого DOCX.
 *
 * Что делает.
 *   1. Убирает архив из публичной папки сборки (`site/public/shablony/`) —
 *      значит, он больше не попадает в `pages-dist` и в корень публикации.
 *   2. Приводит корень и `preview/` (артефакты выкладки, не источник) к тому
 *      же состоянию: архива нет, адрес закрыт страницей-заглушкой `410.html` с `noindex`
 *      (GitHub Pages отдаёт её с кодом 200 — это заглушка, не HTTP 410).
 *   3. Переписывает прямые ссылки на архив в собранных HTML на `410.html`,
 *      чтобы не осталось битых ссылок.
 *
 * Чего НЕ делает: не трогает отдельные бесплатные PDF/DOCX (`/shablony/free/`,
 * `/shablony/previews/`) и не удаляет файл из истории git — это отдельное
 * решение владельца. Функция идемпотентна и безопасна при отсутствии каталогов.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = resolve(fileURLToPath(new URL('..', import.meta.url)));
const REPO = resolve(SITE, '..');
export const ZIP_NAME = 'free-bundle-20.zip';
export const GONE_URL = '/shablony/gone/410.html';

const GONE_HTML = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Этот архив больше не выдаётся — Кадры-Про</title>
<meta name="robots" content="noindex, nofollow">
<link rel="icon" type="image/x-icon" href="/favicon.ico">
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; color: #f2f6fb; background: #0b1220; font: 16px/1.6 system-ui, sans-serif; }
  main { max-width: 640px; }
  h1 { margin: 0 0 14px; font-size: clamp(1.6rem, 4vw, 2.4rem); line-height: 1.15; }
  p { margin: 0 0 14px; color: #c1cbd8; }
  .actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 22px; }
  .btn { display: inline-flex; min-height: 46px; align-items: center; padding: 0 16px; border-radius: 10px; color: #f8fbff; background: linear-gradient(135deg, #2563eb, #1d4ed8); font-weight: 700; text-decoration: none; }
  .btn--ghost { color: #b6daff; background: transparent; border: 1px solid rgba(255,255,255,.2); }
</style>
</head>
<body>
<main>
  <h1>Этот архив больше не выдаётся</h1>
  <p>Готового ZIP-архива с шаблонами на сайте больше нет: документы выдаются по одному — 20 бесплатных в редактируемом DOCX, остальные после согласования заказа.</p>
  <p>Отдельные бесплатные ссылки не менялись, они на прежних адресах в каталоге.</p>
  <div class="actions">
    <a class="btn" href="/shablony.html">Открыть каталог из 64 документов</a>
    <a class="btn btn--ghost" href="/contact.html?service=templates">Задать вопрос</a>
  </div>
</main>
</body>
</html>
`;

const GONE_ROBOTS = 'User-agent: *\nDisallow: /\n';

/** Прямые ссылки на архив — и относительные, и абсолютные — ведём на заглушку. */
export function rewriteBundleLinks(html) {
  return html.replace(/(?:https?:\/\/[^"'\s)]+)?\/shablony\/free-bundle-20\.zip/g, GONE_URL);
}

function walkHtml(dir, visit) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkHtml(full, visit);
    else if (/\.html$/i.test(entry.name)) visit(full);
  }
}

/**
 * Изолирует архив. Возвращает счётчики для логов и тестов.
 * `site/public` — только удаление (это источник сборки), корень и preview
 * дополнительно получают страницу-заглушку с noindex.
 */
export function retireFreeBundle({ repo = REPO, site = SITE } = {}) {
  const zipDirs = [join(site, 'public', 'shablony'), join(repo, 'shablony'), join(repo, 'preview', 'shablony')];
  const removed = [];
  const rewritten = [];

  for (const dir of zipDirs) {
    const zip = join(dir, ZIP_NAME);
    if (existsSync(zip)) {
      rmSync(zip, { force: true });
      removed.push(zip.slice(repo.length + 1));
    }
  }

  for (const dir of zipDirs.slice(1)) {
    if (!existsSync(dir)) continue;
    const goneDir = join(dir, 'gone');
    mkdirSync(goneDir, { recursive: true });
    writeFileSync(join(goneDir, '410.html'), GONE_HTML);
    writeFileSync(join(goneDir, 'robots.txt'), GONE_ROBOTS);
  }

  for (const dir of [repo, join(repo, 'preview')]) {
    walkHtml(dir, (file) => {
      const before = readFileSync(file, 'utf8');
      const after = rewriteBundleLinks(before);
      if (after !== before) {
        writeFileSync(file, after);
        rewritten.push(file.slice(repo.length + 1));
      }
    });
  }

  return { removed, rewritten, gone: GONE_URL };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { removed, rewritten } = retireFreeBundle();
  const left = [join(SITE, 'public', 'shablony'), join(REPO, 'shablony'), join(REPO, 'preview', 'shablony')].filter(
    (dir) => existsSync(join(dir, ZIP_NAME)),
  );
  if (left.length > 0) {
    console.error('✗ Архив остался в: ' + left.join(', '));
    process.exitCode = 1;
  } else {
    console.log(
      `✓ PDF-архив изолирован: удалено копий ${removed.length}, переписано страниц ${rewritten.length}, адрес закрыт заглушкой ${GONE_URL} (noindex, код 200).`,
    );
  }
}
