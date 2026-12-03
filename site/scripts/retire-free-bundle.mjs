#!/usr/bin/env node
/**
 * Изоляция старого PDF-архива `free-bundle-20.zip`.
 *
 * Зачем. Архив отдавал 20 бесплатных документов в PDF, тогда как витрина уже
 * выдаёт те же документы редактируемыми DOCX поштучно. Он лежал по прямому
 * адресу `/shablony/free-bundle-20.zip` в трёх копиях дерева
 * (`site/public/shablony/`, корень `shablony/`, `preview/shablony/`) и был
 * связан с четырьмя страницами. Пока он на прежнем адресе, любой, кто сохранил
 * ссылку, получает PDF вместо редактируемого DOCX.
 *
 * Разделение ответственности (важно):
 *   — ИЗМЕНЕНИЕ делается только явной командой `npm run bundle:retire`.
 *     Её запускают один раз при изменении, а не каждая проверка.
 *   — ПРОВЕРКА (`npm run check`, `check:templates`) ничего не удаляет и не
 *     переписывает: она только падает, если архив вернулся в сборку, лежит в
 *     корне публикации или на него снова появилась ссылка в исходниках.
 *   — Экспорт (`export-root`, `export-subfolder-preview`) никогда не копирует
 *     архив в артефакт: это свойство выгрузки, а не побочный эффект проверки.
 *
 * Что делает `npm run bundle:retire`:
 *   1. Убирает архив из публичной папки сборки (`site/public/shablony/`).
 *   2. Убирает его из артефактов выкладки (корень `shablony/`, `preview/`).
 *   3. Кладёт страницу-заглушку `gone/index.html` с `noindex` (GitHub Pages
 *      отдаёт её с кодом 200 — это заглушка, а не HTTP 410; прочитать про это
 *      можно в отчёте agents/agent-03/PAID-KIT-64-DOCX.md).
 *   4. Переписывает уже существующие прямые ссылки на архив в собранных HTML
 *      на эту заглушку, чтобы не осталось битых ссылок.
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
/** Адрес заглушки: `index.html` внутри папки отдаётся как каталог. */
export const GONE_URL = '/shablony/gone/';

/** Каталоги, где архив лежать не должен: сборка, корень выкладки, preview. */
export function bundleDirs({ repo = REPO, site = SITE } = {}) {
  return [join(site, 'public', 'shablony'), join(repo, 'shablony'), join(repo, 'preview', 'shablony')];
}

/** Находит все оставшиеся копии архива (для проверок и логов). */
export function findBundleCopies(options = {}) {
  return bundleDirs(options)
    .map((dir) => join(dir, ZIP_NAME))
    .filter((file) => existsSync(file))
    .map((file) => file.slice(resolve(options.repo ?? REPO).length + 1));
}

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

/** Есть ли в тексте прямая ссылка на архив (для проверок без изменения файлов). */
export function hasBundleLink(text) {
  return /\/shablony\/free-bundle-20\.zip/.test(text);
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
 * ИЗМЕНЕНИЕ. Вызывается только из `npm run bundle:retire` (и из тестов на
 * временных каталогах). Возвращает счётчики для логов.
 */
export function retireFreeBundle({ repo = REPO, site = SITE } = {}) {
  const removed = [];
  for (const dir of bundleDirs({ repo, site })) {
    const zip = join(dir, ZIP_NAME);
    if (existsSync(zip)) {
      rmSync(zip, { force: true });
      removed.push(zip.slice(repo.length + 1));
    }
  }

  /* Заглушка нужна там, где лежат страницы выкладки. */
  for (const dir of [join(repo, 'shablony'), join(repo, 'preview', 'shablony')]) {
    if (!existsSync(dir)) continue;
    const goneDir = join(dir, 'gone');
    mkdirSync(goneDir, { recursive: true });
    writeFileSync(join(goneDir, 'index.html'), GONE_HTML);
    writeFileSync(join(goneDir, 'robots.txt'), GONE_ROBOTS);
  }

  const rewritten = [];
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

/**
 * ПРОВЕРКА. Ничего не пишет: только сообщает, где остался архив. Пустой массив
 * означает «архива нет ни в сборке, ни в артефактах выкладки».
 */
export function auditFreeBundle(options = {}) {
  const problems = [];
  for (const file of findBundleCopies(options)) {
    problems.push(`архив ${ZIP_NAME} лежит в ${file} — уберите явной командой npm run bundle:retire`);
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { removed, rewritten } = retireFreeBundle();
  const left = findBundleCopies();
  if (left.length > 0) {
    console.error('✗ Архив остался в: ' + left.join(', '));
    process.exitCode = 1;
  } else {
    console.log(
      `✓ PDF-архив изъят: удалено копий ${removed.length}, переписано страниц ${rewritten.length}, адрес ведёт на заглушку ${GONE_URL} (noindex, код 200).`,
    );
  }
}
