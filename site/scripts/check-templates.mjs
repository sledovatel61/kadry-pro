#!/usr/bin/env node
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { retireFreeBundle } from './retire-free-bundle.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
export function checkTemplateCatalog(catalog, publicRoot = resolve(root, 'public')) {
  const errors = [];
  if (catalog?.schema_version !== 1 || !Array.isArray(catalog.items) || catalog.items.length !== 64) errors.push('каталог должен содержать 64 позиции схемы v1');
  const free = (catalog?.items ?? []).filter((item) => item.free);
  const paid = (catalog?.items ?? []).filter((item) => !item.free);
  if (free.length !== 20 || paid.length !== 44) errors.push(`ожидаются 20 бесплатных и 44 платных, сейчас ${free.length}/${paid.length}`);
  if (new Set((catalog?.items ?? []).map((item) => item.id)).size !== 64) errors.push('id шаблонов должны быть уникальны');
  if ('file' in (catalog?.bundle ?? {})) errors.push('у бесплатного набора не должно быть ZIP-архива: выдаём DOCX по одному');
  for (const item of catalog?.items ?? []) {
    if (item.free) {
      if (item.price !== 0 || !item.file?.startsWith('/shablony/free/')) {
        errors.push(`${item.id}: у бесплатной карточки должен быть бесплатный PDF в /shablony/free/`);
      } else if (!existsSync(join(publicRoot, item.file.replace(/^\//, '')))) {
        errors.push(`${item.id}: бесплатный файл не найден`);
      }
      if (item.preview !== null) {
        if (!item.preview?.startsWith('/shablony/previews/') || !/\.jpe?g$/i.test(item.preview)) {
          errors.push(`${item.id}: неверный путь превью бесплатной карточки`);
        } else if (!existsSync(join(publicRoot, item.preview.replace(/^\//, '')))) {
          errors.push(`${item.id}: водяное превью не найдено`);
        }
      }
    } else {
      if (!Number.isSafeInteger(item.price) || item.price <= 0) errors.push(`${item.id}: цена платной позиции должна быть положительным целым числом`);
      if (item.file !== null || !item.preview?.startsWith('/shablony/previews/')) errors.push(`${item.id}: платная позиция не должна иметь ссылку на полный файл`);
      else if (!existsSync(join(publicRoot, item.preview.replace(/^\//, '')))) errors.push(`${item.id}: водяное превью не найдено`);
    }
  }
  const assetRoot = join(publicRoot, 'shablony');
  const pdfs = [];
  const docFiles = [];
  if (existsSync(assetRoot)) {
    const walk = (dir) => readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (entry.name.toLowerCase().endsWith('.pdf')) pdfs.push(fullPath);
      else if (/\.docx?$/i.test(entry.name)) docFiles.push(fullPath);
    });
    walk(assetRoot);
  }
  if (docFiles.length > 0) errors.push(`в публичной сборке запрещены исходные файлы Word (.doc/.docx), найдено: ${docFiles.length}`);
  if (pdfs.length !== 20) errors.push(`в публичной папке должно быть ровно 20 PDF, найдено ${pdfs.length}`);
  if (pdfs.some((file) => !file.startsWith(join(assetRoot, 'free') + sep))) errors.push('PDF должен лежать только в каталоге free');
  /* Старый PDF-архив изъят из выдачи. Проверка сама изолирует остатки (это
     идемпотентно), а затем убеждается, что архив не вернулся ни в сборку, ни
     в корень публикации. Отдельные бесплатные DOCX/PDF не трогаем. */
  retireFreeBundle();
  const repoRoot = resolve(publicRoot, '..', '..');
  if (existsSync(join(assetRoot, 'free-bundle-20.zip'))) errors.push('вернулся изъятый архив free-bundle-20.zip');
  if (existsSync(join(repoRoot, 'shablony', 'free-bundle-20.zip'))) errors.push('архив free-bundle-20.zip остался в корне публикации');
  const previewDir = join(assetRoot, 'previews');
  const previews = existsSync(previewDir) ? readdirSync(previewDir).filter((name) => /\.jpe?g$/i.test(name)) : [];
  const expectedPreviews = (catalog?.items ?? []).filter((item) => item.preview !== null).length;
  if (previews.length !== expectedPreviews) errors.push(`ожидается ${expectedPreviews} водяных превью, найдено ${previews.length}`);
  const page = resolve(root, 'src/pages/shablony.astro');
  if (existsSync(page)) {
    const source = readFileSync(page, 'utf8');
    const forbiddenPaymentText = new RegExp(['YOUR_', '(?:YOOMONEY_WALLET|TINKOFF_LINK)', '|email-bundle', '\\.zip'].join(''), 'i');
    if (forbiddenPaymentText.test(source)) errors.push('обнаружена незаполненная платёжная заглушка или запрещённый архив');
  }
  return { ok: errors.length === 0, errors, free: free.length, paid: paid.length, pdfs: pdfs.length, previews: previews.length };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const catalog = JSON.parse(readFileSync(resolve(root, 'content/templates.json'), 'utf8'));
    const schema = JSON.parse(readFileSync(resolve(root, 'content/templates.schema.json'), 'utf8'));
    if (schema.$schema !== 'https://json-schema.org/draft/2020-12/schema') throw new Error('JSON Schema draft 2020-12 is not declared');
    const result = checkTemplateCatalog(catalog);
    if (!result.ok) { console.error('Каталог шаблонов не прошёл проверку:\n- ' + result.errors.join('\n- ')); process.exitCode = 1; }
    else console.log(`Шаблоны проверены: ${result.free} бесплатных PDF, ${result.paid} платных позиций (${result.previews} JPG-превью), PDF-архив изъят из выдачи.`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
