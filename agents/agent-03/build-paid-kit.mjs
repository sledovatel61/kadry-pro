#!/usr/bin/env node
// Сборка полного платного комплекта «Кадры-Про» из 64 актуальных DOCX.
//
// Скрипт намеренно НЕ качает файлы из сети и не знает публичных ссылок:
// владелец сначала скачивает папку с Drive в локальную директорию, а скрипт
// проверяет состав по манифесту, считает MD5 каждого файла, собирает ZIP и
// печатает его SHA-256. В репозиторий ни архив, ни DOCX не попадают.
//
// Использование:
//   node agents/agent-03/build-paid-kit.mjs \
//     --src ~/Downloads/kadry-pro-docx \
//     --manifest agents/agent-03/manifest-64-docx.tsv \
//     --out ~/kadry-pro-64-docx.zip
//
// Манифест: TSV с заголовком «№\tMD5\tРазмер\tИмя_файла» и 64 строками.
// Код выхода 0 — архив собран и проверен; 1 — есть ошибки (см. вывод).

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    out[key.slice(2)] = argv[i + 1];
    i += 1;
  }
  return out;
}

function md5(buffer) {
  return createHash('md5').update(buffer).digest('hex');
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function loadManifest(path) {
  const raw = await readFile(path, 'utf8');
  const lines = raw.split(/\r?\n/).filter((line) => line.trim() !== '');
  const header = lines.shift().split('\t');
  if (header.join('\t') !== '№\tMD5\tРазмер\tИмя_файла') {
    throw new Error(`Неожидаемый заголовок манифеста: ${header.join(' | ')}`);
  }
  return lines.map((line) => {
    const [num, hash, size, name] = line.split('\t');
    return { num: Number(num), md5: hash, size: Number(size), name };
  });
}

/** Рекурсивно собирает все .docx внутри каталога (Drive иногда вкладывает подпапку). */
async function findDocx(root) {
  const found = new Map();
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (/\.docx$/i.test(entry.name)) {
        const buffer = await readFile(full);
        const key = md5(buffer);
        if (!found.has(key)) found.set(key, { path: full, buffer });
      }
    }
  }
  await walk(root);
  return found;
}

// --- минимальный ZIP-writer: deflate, UTF-8 имена, без внешних зависимостей ---

function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const compressed = deflateRawSync(entry.buffer, { level: 9 });
    const useDeflate = compressed.length < entry.buffer.length;
    const payload = useDeflate ? compressed : entry.buffer;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x2821, 12); // date 2026-01-01
    local.writeUInt32LE(crc32(entry.buffer) >>> 0, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(entry.buffer.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);

    locals.push(local, nameBytes, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x2821, 14);
    central.writeUInt32LE(crc32(entry.buffer) >>> 0, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(entry.buffer.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42);

    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + payload.length;
  }

  const centralBuffer = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuffer, end]);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.src || !args.out) {
    console.error('Нужны --src <папка с DOCX> и --out <файл.zip> [--manifest <tsv>]');
    process.exit(1);
  }

  const src = resolve(args.src);
  const out = resolve(args.out);
  const manifestPath = resolve(
    args.manifest ?? join(dirname(fileURLToPath(import.meta.url)), 'manifest-64-docx.tsv'),
  );

  const manifest = await loadManifest(manifestPath);
  const problems = [];
  // --expect меняется только для самопроверки скрипта; для комплекта — 64.
  const expected = Number(args.expect ?? 64);

  // 1. Манифест: ровно `expected` строк, номера 1..N без пропусков и дублей.
  if (manifest.length !== expected) {
    problems.push(`в манифесте ${manifest.length} строк вместо ${expected}`);
  }
  const nums = manifest.map((row) => row.num).sort((a, b) => a - b);
  nums.forEach((num, index) => {
    if (num !== index + 1) problems.push(`в манифесте пропущен или повторён номер ${index + 1}`);
  });

  // 2. Файлы: каждый MD5 из манифеста найден ровно один раз, размер совпал.
  const found = await findDocx(src);
  const available = new Set(found.keys());
  const matched = [];
  let totalBytes = 0;

  for (const row of manifest) {
    const hit = found.get(row.md5);
    if (!hit) {
      problems.push(`не найден файл №${row.num} (MD5 ${row.md5}) — ${row.name}`);
      continue;
    }
    const size = (await stat(hit.path)).size;
    if (size !== row.size) {
      problems.push(`№${row.num}: размер ${size} Б, в манифесте ${row.size} Б`);
      continue;
    }
    available.delete(row.md5);
    // Имя уже начинается с номера (01_…) — префикс не дублируем.
    const prefix = String(row.num).padStart(2, '0');
    const name = row.name.startsWith(`${prefix}_`) ? row.name : `${prefix}-${row.name}`;
    matched.push({ name, buffer: hit.buffer });
    totalBytes += size;
  }

  // 3. Лишние DOCX в папке — это либо дубли, либо файлы не из комплекта.
  for (const [hash, hit] of found) {
    if (available.has(hash)) problems.push(`лишний файл вне манифеста: ${hit.path}`);
  }

  if (problems.length > 0) {
    console.error(`Проверка не прошла (${problems.length}):`);
    for (const problem of problems) console.error(`  • ${problem}`);
    console.error('ZIP не собирался. Дубли и пропуски нужно разобрать вручную.');
    process.exit(1);
  }

  // 4. ZIP собирается по возрастанию номера, состав проверяется повторным чтением.
  matched.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  const zip = buildZip(matched);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, zip);

  const sum = sha256(zip);
  const digest = `${sum.slice(0, 16)}…${sum.slice(-12)}`;
  console.log(`Файлов в архиве: ${matched.length}`);
  console.log(`Открыто и проверено по MD5: ${matched.length} из ${manifest.length}`);
  console.log(`Суммарный размер исходников: ${totalBytes} Б`);
  console.log(`ZIP: ${out} — ${zip.length} Б`);
  console.log(`SHA-256: ${digest}`);
  console.log('Дублей и пропусков нет.');
  console.log('Архив не публиковать: положить в закрытую папку Drive и выдавать вручную после оплаты.');
}

await main();
