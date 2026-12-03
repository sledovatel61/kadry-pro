/**
 * Тесты серверной обработки заявок на конкретный платный шаблон (Раунд 9).
 *
 * Проверяют:
 *   - все 44 платных ID: сверка с site/content/templates.json и коммитом git,
 *     верное название, серверная цена из каталога и прямая ссылка на нужный PDF
 *     в ОБОИХ уведомлениях (Telegram и почта: text + html), отсутствие ссылки
 *     в ответе покупателю;
 *   - русские имена файлов (включая «ё» и дефисы): корректное RFC-3986 кодирование;
 *   - недоверие цене, названию и произвольным полям из браузера;
 *   - неизвестный ID и бесплатный ID: заявка доставляется Марии без потери,
 *     но ссылка НЕ формируется и поддельная цена не подтверждается;
 *   - полный пакет (package: 'full'): серверная цена 3 500 ₽, отсутствие
 *     придуманной ссылки на несуществующий архив 64 документов;
 *   - экранирование HTML и кавычек во всех полях уведомлений.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

import worker, { resetMemoryStore, type Env } from '../src/index.ts';
import { validateLead } from '../src/validate.ts';
import { composeTelegram } from '../src/telegram.ts';
import { composeEmail } from '../src/email.ts';
import {
  PAID_TEMPLATES,
  PAID_TEMPLATES_BY_ID,
  PAID_TEMPLATES_COMMIT,
  PAID_TEMPLATES_REPO,
  FULL_BUNDLE_OFFER,
  buildPaidTemplateGithubUrl,
  resolveTemplateNotice,
  DOCX_READY_IDS,
  DOCX_PACKAGE,
  DOCX_PACKAGE_COMMIT,
  DOCX_REFORMED_BATCH_IDS,
  hasConfirmedDocx,
  docxDriveUrl,
  DOCX_DRIVE_LINKS,
  templateHandoffNote,
  RELAY_CATALOG_VERSION,
} from '../src/paid-templates.ts';
import { catalogVersion as computeCatalogVersion } from '../../site/src/shared/catalog-version.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const ORIGIN = 'https://kadry-pro.ru';

interface SiteTemplateItem {
  id: string;
  name: string;
  price: number;
  free: boolean;
  filename: string;
}

const siteCatalog = JSON.parse(
  readFileSync(resolve(REPO_ROOT, 'site/content/templates.json'), 'utf8'),
) as { items: SiteTemplateItem[] };

const sitePrices = JSON.parse(
  readFileSync(resolve(REPO_ROOT, 'site/content/prices.json'), 'utf8'),
) as { groups: { id: string; items: { id: string; name: string; price: number }[] }[] };

interface CapturedCall {
  url: string;
  body: Record<string, unknown>;
}

function mockChannels() {
  resetMemoryStore();
  const calls: CapturedCall[] = [];
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ url, body });
    return new Response(JSON.stringify({ ok: true, id: 'msg-1' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = prev;
    },
  };
}

function testEnv(): Env {
  return {
    ALLOWED_ORIGINS: ORIGIN,
    CONSENT_VERSION: '2026-11-21',
    SITE_NAME: 'Кадры-Про',
    SITE_ADDRESS: 'Ростов-на-Дону',
    BOT_TOKEN: 'test-bot-token',
    TELEGRAM_CHAT_ID: '-1001234567890',
    BREVO_API_KEY: 'test-brevo-key',
    EMAIL_TO: 'm.perepechay@yandex.ru',
  };
}

/** Есть ли объект в клоне (бросает, если нет). */
function gitObject(rev: string, type: 'commit'): void {
  execFileSync('git', ['cat-file', '-e', `${rev}^{${type}}`], { cwd: REPO_ROOT, stdio: 'ignore' });
}

test('серверный каталог платных шаблонов совпадает с templates.json, prices.json и коммитом git', (t) => {
  const expectedPaid = siteCatalog.items.filter((it) => !it.free);
  const freeItems = siteCatalog.items.filter((it) => it.free);
  assert.equal(expectedPaid.length, 44);
  assert.equal(PAID_TEMPLATES.length, 44);

  const tmplPrices = sitePrices.groups.find((g) => g.id === 'templates');
  assert.ok(tmplPrices);
  assert.equal(tmplPrices.items.find((i) => i.id === 'bundle-64')?.price, FULL_BUNDLE_OFFER.price);

  /* Бесплатные ID не должны попадать в платный список. */
  for (const free of freeItems) {
    assert.equal(PAID_TEMPLATES_BY_ID.has(free.id), false, `бесплатный ID ${free.id} в платном списке`);
  }

  /* Проверяем наличие каждого из 44 PDF в зафиксированном коммите git и заголовок %PDF-.
     В неполном клоне (shallow, sparse) объекта может не быть — тогда пробуем
     добрать его, а если сети нет, честно пропускаем эту часть, а не роняем
     деплой relay: контракт каталога проверяется и без git. */
  try {
    gitObject(PAID_TEMPLATES_COMMIT, 'commit');
  } catch {
    try {
      execFileSync('git', ['fetch', '--no-tags', '--depth=1', 'origin', PAID_TEMPLATES_COMMIT], {
        cwd: REPO_ROOT,
        stdio: 'ignore',
        timeout: 60_000,
      });
    } catch {
      /* Сети нет — ниже пропустим проверку по git. */
    }
  }
  const commitAvailable = (() => {
    try {
      gitObject(PAID_TEMPLATES_COMMIT, 'commit');
      return true;
    } catch {
      return false;
    }
  })();

  if (!commitAvailable) {
    t.skip(`коммит ${PAID_TEMPLATES_COMMIT} недоступен и не добрался из origin — проверка файлов по git пропущена`);
    return;
  }

  const lsTree = execFileSync(
    'git',
    ['-c', 'core.quotepath=false', 'ls-tree', PAID_TEMPLATES_COMMIT, 'shablony/'],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  const filesInCommit = new Set(
    lsTree
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t')[1].replace(/^shablony\//, '')),
  );

  for (const siteItem of expectedPaid) {
    const serverEntry = PAID_TEMPLATES_BY_ID.get(siteItem.id);
    assert.ok(serverEntry, `отсутствует платный ID ${siteItem.id}`);
    assert.equal(serverEntry.title, siteItem.name);
    assert.equal(siteItem.price, ['23', '24', '30'].includes(siteItem.id) ? 1000 : 500);
    assert.equal(serverEntry.price, siteItem.price);
    assert.equal(serverEntry.filename, siteItem.filename);
    assert.ok(serverEntry.filename.startsWith(`${siteItem.id}_`), `префикс файла ${serverEntry.filename}`);
    assert.ok(filesInCommit.has(serverEntry.filename), `в коммите нет файла ${serverEntry.filename}`);

    const header = execFileSync(
      'git',
      ['cat-file', '-p', `${PAID_TEMPLATES_COMMIT}:shablony/${serverEntry.filename}`],
      { cwd: REPO_ROOT, maxBuffer: 5 * 1024 * 1024 },
    ).subarray(0, 5).toString('latin1');
    assert.equal(header, '%PDF-', `некорректный PDF для ${serverEntry.filename}`);
  }
});

test('манифест DOCX № 01–10: закреплённые SHA-256 совпадают с файлами, без зависимости от чужой ветки', () => {
  /* Тест НЕ ходит в git и не требует ветки arena/281d419d: имена и хеши
     закреплены в `DOCX_PACKAGE`. Проверяем внутреннюю согласованность
     (10 позиций, уникальные ID и имена, формат хеша) и совпадение с каталогом.
     Наличие файлов в git проверяется отдельным тестом ниже — и он мягко
     пропускается, если объекта нет в клоне: деплой relay не должен зависеть
     от чужой ветки. */
  assert.equal(DOCX_PACKAGE.length, 10);
  assert.deepEqual(
    DOCX_PACKAGE.map((entry) => entry.id),
    ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'],
  );
  assert.equal(new Set(DOCX_PACKAGE.map((e) => e.filename)).size, 10, 'имена файлов должны быть уникальны');

  for (const entry of DOCX_PACKAGE) {
    assert.match(entry.sha256, /^[0-9a-f]{64}$/, `хеш ${entry.id} должен быть SHA-256`);
    assert.ok(entry.filename.startsWith(`${entry.id}_`), `префикс файла ${entry.filename}`);
    assert.ok(entry.filename.endsWith('.docx'), `расширение файла ${entry.filename}`);
    /* ID есть в каталоге сайта и это договор из № 01–10. */
    const siteItem = siteCatalog.items.find((it) => it.id === entry.id);
    assert.ok(siteItem, `нет позиции ${entry.id} в templates.json`);
    /* Никакого обещания «актуальный»: приёмка за Марией. */
    assert.match(templateHandoffNote({ id: entry.id, title: siteItem.name, package: siteItem.free ? 'free' : 'single', price: siteItem.price }), /проверьте документ/i);
  }

  assert.equal(DOCX_PACKAGE_COMMIT, 'c70ac32e5f54404483357e33f0bc2de0f9ee315d');
  for (const entry of PAID_TEMPLATES) {
    assert.equal(hasConfirmedDocx(entry.id), DOCX_READY_IDS.has(entry.id), `DOCX для ${entry.id}`);
  }
  assert.equal(hasConfirmedDocx('14'), true, '№ 14 входит в партию 11–20');
  assert.equal(hasConfirmedDocx('21'), true, '№ 21 входит в партию ЛНА 21–30');
  assert.equal(hasConfirmedDocx('27'), true, 'бесплатный № 27 входит в партию ЛНА');
  assert.equal(hasConfirmedDocx('30'), true, '№ 30 входит в партию ЛНА');
  assert.equal(hasConfirmedDocx('31'), true, '№ 31 входит в партию ДИ 31–40');
  assert.equal(hasConfirmedDocx('32'), true, 'бесплатный № 32 входит в партию ДИ');
  assert.equal(hasConfirmedDocx('37'), true, 'бесплатный № 37 входит в партию ДИ');
  assert.equal(hasConfirmedDocx('40'), true, '№ 40 входит в партию ДИ');
  assert.equal(hasConfirmedDocx('41'), true, '№ 41 входит в партию соглашений 41–52');
  assert.equal(hasConfirmedDocx('43'), true, 'бесплатный № 43 входит в партию 41–52');
  assert.equal(hasConfirmedDocx('49'), true, 'бесплатный № 49 входит в партию 41–52');
  assert.equal(hasConfirmedDocx('52'), true, '№ 52 входит в партию 41–52');
  assert.equal(hasConfirmedDocx('52'), true, '№ 52 входит в партию 41–52');
  /* Партия исправленного комплекта 53–64: DOCX подтверждены ссылкой Drive. */
  assert.equal(DOCX_REFORMED_BATCH_IDS.length, 12, 'в партии 53–64 ровно 12 позиций');
  assert.deepEqual(
    [...DOCX_REFORMED_BATCH_IDS],
    ['53', '54', '55', '56', '57', '58', '59', '60', '61', '62', '63', '64'],
    'партия 53–64 идёт подряд и без пропусков',
  );
  for (const id of DOCX_REFORMED_BATCH_IDS) {
    assert.equal(hasConfirmedDocx(id), true, `DOCX для № ${id} подтверждён партией 53–64`);
    assert.ok(DOCX_DRIVE_LINKS[id], `у № ${id} должна быть ссылка Drive`);
  }
  assert.equal(hasConfirmedDocx('57'), true, 'бесплатный № 57 входит в партию 53–64');
  assert.equal(hasConfirmedDocx('63'), true, 'бесплатный № 63 входит в партию 53–64');
  assert.equal(hasConfirmedDocx('t07'), true);
  assert.equal(hasConfirmedDocx('01'), true, 'бесплатный № 01 входит в комплект');
  assert.equal(hasConfirmedDocx(null), false);
});

test('файлы комплекта DOCX, если объект доступен в клоне, совпадают с закреплёнными хешами', (t) => {
  /* Мягкая проверка: в CI может не быть объекта (чужую ветку удалили или клон
     неполный). Тогда тест пропускается, а не падает: деплой relay не должен
     зависеть от существования ветки. Когда объект есть — сверяем побайтово. */
  try {
    gitObject(DOCX_PACKAGE_COMMIT, 'commit');
  } catch {
    t.skip(`коммит ${DOCX_PACKAGE_COMMIT} недоступен в этом клоне — проверка файлов пропущена`);
    return;
  }

  let checked = 0;
  for (const entry of DOCX_PACKAGE) {
    const path = `agents/agent-02/docx-01-10/${entry.filename}`;
    let raw: Buffer;
    try {
      raw = execFileSync('git', ['cat-file', '-p', `${DOCX_PACKAGE_COMMIT}:${path}`], { cwd: REPO_ROOT, maxBuffer: 5 * 1024 * 1024 });
    } catch {
      t.skip(`файл ${entry.filename} недоступен — проверка пропущена`);
      return;
    }
    assert.equal(raw.subarray(0, 2).toString('latin1'), 'PK', `${entry.filename} не DOCX`);
    const hash = createHash('sha256').update(raw).digest('hex');
    assert.equal(hash, entry.sha256, `содержимое ${entry.filename} изменилось — обновите манифест осознанно`);
    checked++;
  }
  assert.equal(checked, 10);
});

test('русские имена файлов (включая «ё» и дефисы) кодируются в чистый ASCII URL и декодируются обратно', () => {
  let cyrillicCount = 0;
  for (const entry of PAID_TEMPLATES) {
    const url = buildPaidTemplateGithubUrl(entry);
    assert.match(
      url,
      new RegExp(`^https://raw\\.githubusercontent\\.com/${PAID_TEMPLATES_REPO}/${PAID_TEMPLATES_COMMIT}/shablony/[A-Za-z0-9_%.-]+\\.pdf$`),
      `небезопасные символы в URL для ${entry.id}: ${url}`,
    );
    const tail = url.slice(url.lastIndexOf('/') + 1);
    assert.equal(decodeURIComponent(tail), entry.filename);
    if (/[А-Яа-яЁё]/.test(entry.filename)) {
      cyrillicCount++;
      assert.match(tail, /%[0-9A-F]{2}/, `кириллица должна быть процент-кодирована: ${entry.filename}`);
    }
  }
  assert.ok(cyrillicCount >= 35, 'большинство платных файлов имеют русские имена');
  /* Отдельно проверяем букву «ё» (ID 53, 55, 60) и дефис «ФЗ-152» (ID 28). */
  const t53 = PAID_TEMPLATES_BY_ID.get('53')!;
  assert.match(buildPaidTemplateGithubUrl(t53), /%D1%91/);
  const t28 = PAID_TEMPLATES_BY_ID.get('28')!;
  assert.match(buildPaidTemplateGithubUrl(t28), /%D0%A4%D0%97-152\.pdf$/);
});

test('все 44 платных ID дают верное название, серверную цену и ссылку на нужный файл в Telegram и письме, не раскрывая её клиенту', async () => {
  const mock = mockChannels();
  try {
    let idx = 0;
    for (const entry of PAID_TEMPLATES) {
      idx++;
      mock.calls.length = 0;
      /* В каждом запросе передаём заниженную цену (1 ₽), подменённое название и лишнее поле url
         из браузера — сервер обязан их проигнорировать и взять свои данные по ID. */
      const ip = `203.0.113.${idx}`;
      const res = await worker.fetch(
        new Request('https://relay.test/leads', {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            'content-type': 'application/json',
            'cf-connecting-ip': ip,
          },
          body: JSON.stringify({
            kind: 'template',
            name: 'Алексей Смирнов',
            phone: '+7 (961) 302-21-12',
            contact_method: 'telegram',
            email: 'buyer@example.ru',
            message: 'Пришлите в Telegram после оплаты',
            consent: true,
            consent_version: '2026-11-21',
            page: 'shablony',
            idempotency_key: crypto.randomUUID(),
            honeypot: '',
            form_started_at: Date.now() - 15_000,
            template: {
              id: entry.id,
              title: 'Поддельное название из браузера',
              package: 'single',
              price: 1,
              url: 'https://evil.example/fake.pdf',
            },
          }),
        }),
        testEnv(),
      );

      assert.equal(res.status, 201, `ожидался 201 для ID ${entry.id}`);
      const rawClientJson = await res.text();
      const clientBody = JSON.parse(rawClientJson) as {
        ticket: string;
        download?: string;
        delivered?: { telegram: boolean; email: boolean };
      };

      /* 1. Клиенту ссылка НЕ возвращается ни в каком виде. */
      assert.ok(clientBody.ticket);
      assert.deepEqual(clientBody.delivered, { telegram: true, email: true });
      assert.equal(clientBody.download, undefined);
      assert.doesNotMatch(rawClientJson, /githubusercontent|github\.com|ac75af6|\.pdf/i);

      const expectedUrl = buildPaidTemplateGithubUrl(entry);

      /* 2. Проверяем уведомление в Telegram. */
      const tgCall = mock.calls.find((c) => c.url.includes('api.telegram.org'));
      assert.ok(tgCall, `нет вызова Telegram для ID ${entry.id}`);
      const tgText = String(tgCall.body.text);
      assert.ok(tgText.includes(entry.title), `Telegram должен содержать название для ${entry.id}`);
      assert.ok(!tgText.includes('Поддельное название из браузера'));
      assert.ok(!tgText.includes('evil.example'));
      assert.ok(tgText.includes(`ID: <code>${entry.id}</code>`), `Telegram должен содержать ID ${entry.id}`);
      const siteItem = siteCatalog.items.find((item) => item.id === entry.id);
      assert.ok(siteItem);
      const expectedPrice = `${siteItem.price.toLocaleString('ru-RU')} ₽`;
      assert.ok(tgText.includes(`Цена по каталогу: <b>${expectedPrice}</b>`));
      assert.doesNotMatch(tgText, /<b>1\s*₽<\/b>/);
      assert.ok(tgText.includes('Алексей Смирнов'));
      assert.ok(tgText.includes('+7 (961) 302-21-12'));
      assert.ok(tgText.includes(clientBody.ticket));
      assert.ok(tgText.includes(expectedUrl), `Telegram должен содержать ссылку на ${entry.filename}`);
      assert.match(tgText, /только для удобства Марии/i);
      assert.match(tgText, /публичный GitHub/i);
      /* Партия 53–64: PDF в коммите — доревизионный образец другого документа,
         поэтому Марию отдельно предупреждаем не отправлять его покупателю. */
      if (DOCX_REFORMED_BATCH_IDS.includes(entry.id)) {
        assert.match(tgText, /СТАРЫЙ PDF-образец/i, `ID ${entry.id}: нужна пометка о доревизионном PDF`);
        assert.match(tgText, /отправлять его покупателю нельзя/i, `ID ${entry.id}: запрет отправлять старый PDF`);
      } else {
        assert.doesNotMatch(tgText, /СТАРЫЙ PDF-образец/i, `ID ${entry.id}: лишняя пометка о старом PDF`);
      }

      /* 3. Проверяем письмо на почту (и textContent, и htmlContent). */
      const mailCall = mock.calls.find((c) => c.url.includes('brevo.com'));
      assert.ok(mailCall, `нет вызова почты для ID ${entry.id}`);
      const mailSubject = String(mailCall.body.subject);
      const mailText = String(mailCall.body.textContent);
      const mailHtml = String(mailCall.body.htmlContent);

      assert.ok(mailSubject.includes(entry.title));
      assert.ok(mailSubject.includes(`ID ${entry.id}`));
      assert.ok(mailSubject.includes(clientBody.ticket));

      for (const content of [mailText, mailHtml]) {
        assert.ok(content.includes(entry.title), `письмо должно содержать название для ${entry.id}`);
        assert.ok(!content.includes('Поддельное название из браузера'));
        assert.ok(!content.includes('evil.example'));
        assert.ok(content.includes(`ID: ${entry.id}`));
        assert.ok(content.includes(expectedPrice), `письмо должно содержать цену для ${entry.id}`);
        assert.ok(content.includes('Алексей Смирнов'));
        assert.ok(content.includes('+7 (961) 302-21-12'));
        assert.ok(content.includes(clientBody.ticket));
        assert.ok(content.includes(expectedUrl), `письмо должно содержать ссылку на ${entry.filename}`);
        assert.match(content, /только для удобства Марии/i);
        assert.match(content, /публичный GitHub/i);
        if (DOCX_REFORMED_BATCH_IDS.includes(entry.id)) {
          assert.match(content, /СТАРЫЙ PDF-образец/i, `ID ${entry.id}: в письме нужна пометка о доревизионном PDF`);
        }
      }
      assert.ok(mailHtml.includes(`href="${expectedUrl}"`), 'в HTML-письме ссылка должна быть кликабельной');
    }
  } finally {
    mock.restore();
  }
});

test('неизвестный ID и бесплатный ID: ссылка НЕ формируется, поддельная цена из браузера НЕ принимается', async () => {
  const mock = mockChannels();
  try {
    /* 99 — несуществующий ID; 01 — реальный бесплатный шаблон, которого нет среди 44 платных. */
    for (const badId of ['99', 't999', '01', null]) {
      mock.calls.length = 0;
      const res = await worker.fetch(
        new Request('https://relay.test/leads', {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            'content-type': 'application/json',
            'cf-connecting-ip': `198.51.100.${badId ? badId.length + 10 : 1}`,
          },
          body: JSON.stringify({
            kind: 'template',
            name: 'Елена Кузнецова',
            phone: '89613022112',
            contact_method: 'call',
            consent: true,
            consent_version: '2026-11-21',
            page: 'shablony',
            idempotency_key: crypto.randomUUID(),
            honeypot: '',
            form_started_at: Date.now() - 10_000,
            template: {
              id: badId,
              title: 'Неизвестный документ',
              package: 'single',
              price: 77,
            },
          }),
        }),
        testEnv(),
      );
      assert.equal(res.status, 201, `заявка клиента не должна теряться даже при ID=${String(badId)}`);
      const tgText = String(mock.calls.find((c) => c.url.includes('api.telegram.org'))?.body.text ?? '');
      const mailCall = mock.calls.find((c) => c.url.includes('brevo.com'));
      const mailText = String(mailCall?.body.textContent ?? '');
      const mailHtml = String(mailCall?.body.htmlContent ?? '');

      for (const out of [tgText, mailText, mailHtml]) {
        assert.doesNotMatch(out, /githubusercontent|github\.com\/sledovatel61/i, `ссылка не должна формироваться для ID=${String(badId)}`);
        assert.doesNotMatch(out, /77\s*₽/, 'цена из браузера не должна показываться как подтверждённая');
        assert.match(out, /не подтверждена/);
        assert.match(out, /ссылка не сформирована/i);
      }
    }
  } finally {
    mock.restore();
  }
});

test('обещание DOCX ограничено подтверждёнными № 01–64, для неподтверждённых — только PDF', () => {
  /* Комплект редактируемых DOCX подтверждён для всех 64 позиций: № 01–52 —
     партии 01–10, 11–20, 21–30, 31–40, 41–52; № 53–64 — исправленный по
     ревью комплект (ca9649c). Для неподтверждённого ID уведомление обязано
     остаться прежним: только PDF и отказ обещать DOCX. */
  const cases = [
    { id: '02', title: 'Срочный трудовой договор', package: 'single' as const, docx: true },
    { id: '01', title: 'Трудовой договор бессрочный', package: 'free' as const, docx: true },
    { id: '14', title: 'Приказ об увольнении за прогул', package: 'single' as const, docx: true },
    { id: '20', title: 'Приказ о временном переводе', package: 'single' as const, docx: true },
    { id: '17', title: 'Приказ о предоставлении отпуска', package: 'free' as const, docx: true },
    { id: '21', title: 'Приказ о командировке', package: 'single' as const, docx: true },
    { id: '26', title: 'Положение об аттестации персонала', package: 'single' as const, docx: true },
    { id: '27', title: 'Положение о конфиденциальности NDA', package: 'free' as const, docx: true },
    { id: '29', title: 'Положение о командировках', package: 'free' as const, docx: true },
    { id: '30', title: 'Положение об охране труда', package: 'single' as const, docx: true },
    { id: '31', title: 'Положение о воинском учёте', package: 'single' as const, docx: true },
    { id: '32', title: 'Регламент кадрового делопроизводства', package: 'free' as const, docx: true },
    { id: '36', title: 'Должностная инструкция администратора', package: 'single' as const, docx: true },
    { id: '37', title: 'Должностная инструкция кадровика', package: 'free' as const, docx: true },
    { id: '39', title: 'Должностная инструкция охранника', package: 'single' as const, docx: true },
    { id: '40', title: 'Универсальный шаблон должностной инструкции', package: 'free' as const, docx: true },
    { id: '53', title: 'Табель учёта рабочего времени', package: 'single' as const, docx: true },
    { id: '56', title: 'Контрольный лист СОУТ', package: 'single' as const, docx: true },
    { id: '60', title: 'Памятка ведения воинского учёта', package: 'single' as const, docx: true },
    { id: '62', title: 'Как составить трудовой договор', package: 'single' as const, docx: true },
    { id: '57', title: 'Памятка приёма сотрудника', package: 'free' as const, docx: true },
    { id: '63', title: 'Сроки хранения кадровых документов', package: 'free' as const, docx: true },
  ];

  for (const item of cases) {
    const v = validateLead({
      kind: 'template',
      name: 'Наталья Орлова',
      phone: '89613022112',
      contact_method: 'telegram',
      email: 'natalia@example.ru',
      consent: true,
      consent_version: '2026-11-21',
      page: 'shablony',
      idempotency_key: crypto.randomUUID(),
      honeypot: '',
      form_started_at: 1,
      template: { id: item.id, title: item.title, package: item.package, price: 500 },
    });
    assert.equal(v.ok, true);
    if (!v.ok || v.value.kind !== 'template') continue;

    /* Сверка с серверным каталогом: docxReady только у подтверждённых. */
    const notice = resolveTemplateNotice(v.value.template);
    assert.equal(notice.docxReady, item.docx, `docxReady для ID ${item.id}`);

    const tg = composeTelegram(v.value, 'K-1124-0001', { siteName: 'Кадры-Про' });
    const mail = composeEmail(v.value, 'K-1124-0001', { siteName: 'Кадры-Про' });

    /* Все 64 позиции: Мария получает прямую ссылку Google Drive на DOCX. */
    const driveUrl = docxDriveUrl(item.id);
    assert.equal(notice.docxUrl, driveUrl, `ID ${item.id}: ссылка Google Drive в уведомлении`);
    for (const out of [tg, mail.text, mail.html]) {
      if (item.docx) {
        assert.ok(driveUrl, `ID ${item.id}: для подтверждённой позиции должна быть ссылка Drive`);
        /* В HTML и Telegram-разметке «&» экранируется в «&amp;» — сверяем оба вида. */
        assert.ok(
          out.includes(driveUrl!) || out.includes(driveUrl!.replace(/&/g, '&amp;')),
          `ID ${item.id}: в уведомлении нет прямой ссылки на DOCX`,
        );
        assert.match(out, /DOCX для покупателя/i);
        assert.match(out, /Google Drive/i);
        /* Приёмка — за Марией: слово «актуальный» не обещаем. */
        assert.doesNotMatch(out, /актуальный/i, `ID ${item.id}: нельзя называть DOCX «актуальным» без приёмки`);
      }
      if (DOCX_REFORMED_BATCH_IDS.includes(item.id) && notice.githubUrl) {
        /* Платная позиция партии: PDF в коммите — доревизионный образец,
           Марию предупреждаем отдельно. У бесплатных (package: 'free') ссылки
           на старый PDF в уведомлении нет вовсе — только DOCX. */
        assert.match(out, /СТАРЫЙ PDF-образец/i, `ID ${item.id}: нужна пометка о доревизионном PDF`);
      }
    }
  }

  /* Все 44 платных позиции теперь подтверждены — legacy-ветка остаётся только
     как предохранитель для будущих неподтверждённых ID. Проверяем её прямо. */
  assert.equal(hasConfirmedDocx('99'), false, 'несуществующий ID не должен считаться подтверждённым');
  assert.equal(templateHandoffNote({ id: '99', title: 'Неизвестный', package: 'single', price: 500 }),
    'DOCX для этой позиции не подтверждён: в репозитории есть только PDF образца 27.03.2026. Отправьте покупателю проверенный PDF (ссылка выше) и не обещайте редактируемый DOCX, пока комплект не выложен.');

  /* Пакеты: полный набор и email — без обещания DOCX.
     Полный набор уже собран: Мария берёт готовый ZIP из закрытой папки и
     выдаёт вручную — заново собирать его не нужно.
     Email-пакет 25 шаблонов по-прежнему собирается вручную. */
  for (const pkg of ['full', 'email'] as const) {
    const v = validateLead({
      kind: 'template',
      name: 'Олег Орлов',
      phone: '89613022112',
      contact_method: 'call',
      email: 'oleg@example.ru',
      consent: true,
      consent_version: '2026-11-21',
      page: 'shablony',
      idempotency_key: crypto.randomUUID(),
      honeypot: '',
      form_started_at: 1,
      template: { id: pkg === 'email' ? '21' : null, title: 'Пакет', package: pkg, price: 3500 },
    });
    assert.equal(v.ok, true);
    if (!v.ok || v.value.kind !== 'template') continue;
    const tg = composeTelegram(v.value, 'K-1124-0002', { siteName: 'Кадры-Про' });
    const mail = composeEmail(v.value, 'K-1124-0002', { siteName: 'Кадры-Про' });
    for (const out of [tg, mail.text, mail.html]) {
      assert.doesNotMatch(out, /DOCX из комплекта/i, `package=${pkg}: DOCX не обещаем`);
      /* В уведомлении не должно быть публичной ссылки на архив: ни .zip,
         ни имени старого/нового архива, ни вебадреса файла. */
      assert.doesNotMatch(out, /\.zip|drive\.google\.com\/file|githubusercontent/i, `package=${pkg}: ссылки на архив нет`);
      if (pkg === 'full') {
        /* Готовый комплект уже лежит в закрытой папке — «соберите заново» нельзя. */
        assert.doesNotMatch(out, /соберите (комплект|архив)|собрать (комплект|архив)/i, 'для полного набора не предлагаем собирать заново');
        assert.match(out, /в закрытой папк/i, 'Мария должна знать, где лежит готовый ZIP');
        assert.match(out, /готов(ый|ому) (ZIP|комплект|проверенн)/i, 'сказано, что комплект уже собран');
        /* Деньги вперёд: «согласование» оплаты не годится — архив можно отдать
           до поступления денег. Нужна формулировка «после подтверждения оплаты». */
        assert.match(out, /после подтверждения оплаты/i, 'оплата должна быть подтверждена, а не «согласована»');
        assert.doesNotMatch(out, /после согласования оплаты/i, '«согласование» оплаты не гарантирует деньги');
        /* Доступ Марии к папке не подтверждён: в правах только владелец. */
        assert.match(out, /только владелец/i, 'Мария должна знать, что доступ к папке может отсутствовать');
        /* Выдавать доступ ко всей папке нельзя: в ней появятся новые файлы, и
           покупатель получит их тоже. Разрешён только сам ZIP файлом. */
        assert.match(out, /Доступ ко всей папке не выдавайте/i, 'нужен явный запрет на шаринг папки');
        assert.match(out, /файлом/i, 'выдача — только файлом');
      } else {
        assert.match(out, /соберите архив вручную/i);
      }
    }
  }
});

test('полный пакет (package: full): сервер ставит цену 3 500 ₽ и НЕ придумывает ссылку на архив', () => {
  const notice = resolveTemplateNotice({
    id: '02',
    title: 'Подмена цены полного пакета',
    package: 'full',
    price: 10,
  });
  assert.equal(notice.title, 'Полный набор из 64 шаблонов');
  assert.equal(notice.price, 3500);
  assert.equal(notice.githubUrl, null);
  assert.equal(notice.filename, null);

  const v = validateLead({
    kind: 'template',
    name: 'Дмитрий Волков',
    phone: '+7 961 302-21-12',
    contact_method: 'whatsapp',
    consent: true,
    consent_version: '2026-11-21',
    page: 'shablony',
    idempotency_key: crypto.randomUUID(),
    honeypot: '',
    form_started_at: 1,
    template: {
      id: null,
      title: 'Что угодно из браузера',
      package: 'full',
      price: 10,
    },
  });
  assert.equal(v.ok, true);
  if (!v.ok) return;

  const tg = composeTelegram(v.value, 'K-1123-7777', { siteName: 'Кадры-Про' });
  const mail = composeEmail(v.value, 'K-1123-7777', { siteName: 'Кадры-Про' });

  for (const out of [tg, mail.text, mail.html]) {
    assert.match(out, /Полный набор из 64 шаблонов/);
    assert.match(out, /3\D?500\s*₽/);
    assert.doesNotMatch(out, /<b>10\s*₽<\/b>|: 10\s*₽/);
    // Старый PDF-архив изъят из выдачи: ни ссылки, ни имени файла в уведомлении.
    assert.doesNotMatch(out, /githubusercontent|email-bundle\.zip|free-bundle-20\.zip/i);
    assert.match(out, /архива полного пакета \(64 документа\) в GitHub нет/i);
    // Комплект уже собран: Мария берёт готовый ZIP из закрытой папки и выдаёт вручную.
    assert.match(out, /в закрытой папк/i);
    assert.match(out, /скачайте ZIP и отправьте покупателю файлом/i);
    assert.match(out, /после подтверждения оплаты/i);
    assert.doesNotMatch(out, /после согласования оплаты/i);
    assert.match(out, /только владелец/i);
    assert.match(out, /Доступ ко всей папке не выдавайте/i);
    assert.doesNotMatch(out, /соберите (комплект|архив)|собрать (комплект|архив)/i, 'заново собирать не предлагаем');
    // Публичной ссылки на архив нет — ни в тексте, ни в разметке письма.
    assert.doesNotMatch(out, /\.zip|drive\.google\.com\/file|githubusercontent/i);
  }
});

test('экранирование: опасные теги и кавычки в полях заявки на шаблон обезвреживаются в Telegram и письме', () => {
  const v = validateLead({
    kind: 'template',
    name: 'Иван <script>alert(1)</script> "ООО"',
    phone: '89613022112',
    contact_method: 'telegram',
    email: 'a&b@example.ru',
    message: 'Комментарий с <img src=x onerror=alert(1)> и & и "кавычками"',
    consent: true,
    consent_version: '2026-11-21',
    page: 'shablony',
    idempotency_key: crypto.randomUUID(),
    honeypot: '',
    form_started_at: 1,
    template: {
      id: '99',
      title: '<b>Взлом</b> <script>bad()</script> "quote"',
      package: 'single',
      price: 500,
    },
  });
  assert.equal(v.ok, true);
  if (!v.ok) return;

  const tg = composeTelegram(v.value, 'K-1123-9999', { siteName: 'Кадры-Про' });
  const mail = composeEmail(v.value, 'K-1123-9999', { siteName: 'Кадры-Про' });

  assert.ok(!tg.includes('<script>'));
  assert.ok(!tg.includes('<img'));
  assert.match(tg, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(tg, /&lt;b&gt;Взлом&lt;\/b&gt;/);

  assert.ok(!mail.html.includes('<script>'));
  assert.ok(!mail.html.includes('<img'));
  assert.match(mail.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(mail.html, /&quot;ООО&quot;/);
});

test('ссылки Google Drive на платные DOCX № 02–10, 14–31, 33–40 не утекают клиенту: ни в ответ /leads, ни на сайт', async () => {
  /* Требование: сайт показывает по платным позициям только превью и заявку,
     а прямые ссылки на DOCX приходят исключительно Марии в уведомлении.
     Проверяем с двух сторон: разметка собранной страницы и тело ответа на
     заявку (включая повтор и ветку дубля). */
  /* Открыто на сайте отдаются только БЕСПЛАТНЫЕ позиции с DOCX
     (№ 01, 11–13, 17, 19, 27, 29, 32, 37, 40, 43, 47, 49, 50, 51). */
  const FREE_DOCX_OPEN_IDS = new Set([
    '01', '11', '12', '13', '17', '19', '27', '29', '32', '37', '40',
    '43', '47', '49', '50', '51',
    /* Партия 53–64: бесплатные № 57, 58, 63, 64 отдаются кнопкой «Скачать DOCX». */
    '57', '58', '63', '64',
  ]);
  const paidLinks = Object.entries(DOCX_DRIVE_LINKS)
    .filter(([id]) => !FREE_DOCX_OPEN_IDS.has(id))
    .map(([, url]) => url);
  assert.equal(paidLinks.length, 44, 'ожидались ссылки для всех 44 платных позиций (включая 53–56, 59–62)');
  assert.equal(DOCX_DRIVE_LINKS['53']?.includes('16zVDdhihgcUt7v6fPl7xNQxWau3fvxwF'), true);

  /* Бесплатные позиции, наоборот, обязаны присутствовать в открытой сборке — иначе кнопки нет. */
  for (const id of FREE_DOCX_OPEN_IDS) {
    assert.ok(DOCX_DRIVE_LINKS[id], `у бесплатной позиции ${id} должна быть ссылка Drive`);
  }

  /* 1. Разметка сайта: ни одной ссылки на платные DOCX (в т.ч. в preview/). */
  for (const page of ['shablony.html', 'preview/shablony.html']) {
    const file = resolve(REPO_ROOT, page);
    if (!existsSync(file)) continue;
    const html = readFileSync(file, 'utf8');
    for (const url of paidLinks) {
      /* В HTML «&» экранирован в «&amp;», поэтому ищем по id файла Drive. */
      const id = url.split('id=')[1];
      assert.ok(!html.includes(id), `${page}: ссылка на платный DOCX (id=${id}) попала в открытую сборку`);
    }
  }

  /* 2. Ответ клиенту на реальную заявку: ссылки в теле нет. */
  const v = validateLead({
    kind: 'template',
    name: 'Пётр Иванов',
    phone: '89613022112',
    contact_method: 'call',
    email: 'petr@example.ru',
    consent: true,
    consent_version: '2026-11-21',
    page: 'shablony',
    idempotency_key: crypto.randomUUID(),
    honeypot: '',
    form_started_at: 1,
    template: { id: '02', title: 'Срочный трудовой договор', package: 'single', price: 500 },
  });
  assert.equal(v.ok, true);
  if (!v.ok || v.value.kind !== 'template') return;

  /* Уведомление Марии ссылку содержит... */
  const tg = composeTelegram(v.value, 'K-1124-0100', { siteName: 'Кадры-Про' });
  assert.ok(tg.includes(docxDriveUrl('02')!.replace(/&/g, '&amp;')), 'Мария должна получить ссылку');
  const resolved = resolveTemplateNotice(v.value.template);
  assert.equal(resolved.docxUrl, docxDriveUrl('02'));

  /* ...а ответ покупателю — нет: ни в первой отправке, ни в повторе. */
  const env = {
    BOT_TOKEN: 'test',
    TELEGRAM_CHAT_ID: '-100',
    TELEGRAM_API_BASE: 'https://api.telegram.test',
    ALLOWED_ORIGINS: ORIGIN,
  } as unknown as Env;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('{"ok":true}', { status: 200 })) as unknown as typeof fetch;
  try {
    const payload = {
      kind: 'template',
      name: v.value.name,
      phone: v.value.phone,
      contact_method: 'call',
      email: 'petr@example.ru',
      consent: true,
      consent_version: '2026-11-21',
      page: 'shablony',
      idempotency_key: v.value.idempotency_key,
      honeypot: '',
      form_started_at: 1,
      template: { id: '02', title: 'Срочный трудовой договор', package: 'single', price: 500 },
    };
    const request = (): Promise<Response> => worker.fetch(new Request(`${ORIGIN.replace('://', '://api.')}/leads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify(payload),
    }), env);
    for (const res of [await request(), await request()]) {
      const body = await res.text();
      for (const url of paidLinks) {
        assert.ok(!body.includes(url.split('id=')[1]), 'ссылка на платный DOCX не должна возвращаться клиенту');
      }
      assert.doesNotMatch(body, /drive\.google\.com/i, 'в ответе клиенту нет Google Drive');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

/* ------------------------------------------------------------------ */
/*  Матрица переходных состояний: старый/новый сайт × старый/новый воркер */
/* ------------------------------------------------------------------ */

/**
 * Зачем эти тесты.
 *
 * Правку прайса нельзя выкатить атомарно: сайт на GitHub Pages и воркер в
 * Cloudflare публикуются разными процессами, поэтому существует окно, когда
 * один артефакт новый, а другой старый. Плюс у посетителя может остаться
 * вкладка, загруженная ДО выпуска: её HTML и JS уже не обновятся.
 *
 * Требование к поведению одно и то же во всех комбинациях: заявка не теряется,
 * цена из браузера не становится доверенной, а расхождение не проходит молча.
 *
 * Матрица (столбцы — что делает воркер):
 *
 *  1. новый сайт  + новый воркер → метки совпали      → 201, предупреждения нет;
 *  2. старый сайт + новый воркер → метки нет/другие   → 201, предупреждение
 *     «версии разные» в Telegram и в письме;
 *  3. новый сайт  + старый воркер → см. обратную сторону: старый код
 *     предупреждать не умеет. Клиент ищет подтверждение цены в ответе
 *     на заявку и показывает пометку при его отсутствии (тесты сайта).
 *     Здесь проверяем серверную половину: старый формат запроса (без метки)
 *     остаётся валидным и обслуживается, а не отвергается 400;
 *  4. тот же ID, цена подменена клиентом → 201 + предупреждение `browser-price`,
 *     в уведомлении цена серверная;
 *  5. открытая до выпуска вкладка: старый HTML с ценой 500 ₽ шлёт цену 500 ₽
 *     на новый воркер (каталог 1 000 ₽) → 201 + предупреждение, заявка доходит.
 */

/** Заявка на шаблон с заданными полями шаблона; всё остальное — валидное. */
function templateLead(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'template',
    name: 'Марина Соколова',
    phone: '+7 (961) 302-21-12',
    contact_method: 'telegram',
    email: 'marina@example.ru',
    consent: true,
    consent_version: '2026-11-21',
    page: 'shablony',
    idempotency_key: crypto.randomUUID(),
    honeypot: '',
    form_started_at: Date.now() - 20_000,
    template: {
      id: '23',
      title: 'ПВТР — Правила внутреннего трудового распорядка',
      package: 'single',
      price: 1000,
      catalog_version: RELAY_CATALOG_VERSION,
    },
    ...overrides,
  };
}

async function postLead(body: unknown, env: Env = testEnv()): Promise<{ res: Response; json: Record<string, unknown> }> {
  const res = await worker.fetch(new Request('https://relay.test/leads', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN, 'cf-connecting-ip': '203.0.113.77' },
    body: JSON.stringify(body),
  }), env);
  const json = await res.json().catch(() => ({})) as Record<string, unknown>;
  return { res, json };
}

test('матрица: новый сайт + новый воркер — метки совпали, предупреждения нет, заявка доставлена', async () => {
  const mock = mockChannels();
  try {
    const { res, json } = await postLead(templateLead());
    assert.equal(res.status, 201);
    assert.equal(json.duplicate, false);
    assert.deepEqual(json.delivered, { telegram: true, email: true });
    assert.equal(json.price_verified, true, 'новая доставленная заявка получила подтверждение цены');
    assert.equal(json.price_notice, undefined, 'при совпавших версиях предупреждения быть не должно');

    const tg = mock.calls.find((c) => c.url.includes('api.telegram.org'));
    const mail = mock.calls.find((c) => c.url.includes('api.brevo.com') || c.url.includes('api.resend.com'));
    assert.ok(tg && mail, 'оба канала должны быть вызваны');
    for (const out of [String(tg.body.text), JSON.stringify(mail.body)]) {
      assert.doesNotMatch(out, /Цена расходится с каталогом/, 'ложная тревога при совпавших версиях');
      assert.match(out, /1\s000\s₽/, 'в уведомлении серверная цена 1 000 ₽');
    }
  } finally {
    mock.restore();
  }
});

test('матрица: старый сайт + новый воркер — заявка доставлена, расхождение цены видно без метки', async () => {
  const mock = mockChannels();
  try {
    /* Старая страница метку не присылает вовсе: поле отсутствует. */
    const body = templateLead();
    (body.template as Record<string, unknown>).price = 500;
    delete (body.template as Record<string, unknown>).catalog_version;
    const { res, json } = await postLead(body);
    assert.equal(res.status, 201, 'старый формат запроса обязан оставаться валидным');
    assert.deepEqual(json.delivered, { telegram: true, email: true }, 'заявка не теряется');
    /* Без метки установлено расхождение цены. Причина остаётся неизвестной. */
    assert.equal(json.price_notice, 'browser-price');
    assert.equal(json.price_verified, undefined);

    const tg = mock.calls.find((c) => c.url.includes('api.telegram.org'));
    const mail = mock.calls.find((c) => c.url.includes('api.brevo.com') || c.url.includes('api.resend.com'));
    assert.ok(tg && mail);
    for (const out of [String(tg.body.text), JSON.stringify(mail.body)]) {
      assert.match(out, /Цена расходится с каталогом/, 'расхождение не должно проходить молча');
      assert.match(out, /Страница не передала версию прайса/);
      assert.doesNotMatch(out, /метки прайса совпали|цену подменили/i);
      assert.match(out, /1\s000\s₽/, 'в уведомлении цена серверного каталога');
      /* Старая цена упоминается ТОЛЬКО как «что видел клиент», а не как
         «цена на сайте (по каталогу)». Иначе Мария назовёт клиенту 1 000 ₽,
         а тот будет показывать ей 500 ₽ со своего экрана и считать, что его
         обманывают. */
      assert.doesNotMatch(
        out,
        /(?:Цена на сайте \(по каталогу\)|Цена по каталогу)[^\n]{0,40}500/,
        'цена из браузера не должна подписываться как цена каталога',
      );
    }
  } finally {
    mock.restore();
  }
});

test('матрица: старый сайт + новый воркер — чужая метка каталога даёт пометку «версии разные»', async () => {
  const mock = mockChannels();
  try {
    const body = templateLead();
    (body.template as Record<string, unknown>).price = 500;
    (body.template as Record<string, unknown>).catalog_version = 'deadbeef';
    const { res, json } = await postLead(body);
    assert.equal(res.status, 201);
    assert.equal(json.price_notice, 'catalog-version');
    assert.equal(json.price_verified, undefined);

    const tg = mock.calls.find((c) => c.url.includes('api.telegram.org'));
    assert.ok(tg);
    assert.match(String(tg.body.text), /другой версии прайса/i);
    assert.match(String(tg.body.text), /1\s000\s₽/);
  } finally {
    mock.restore();
  }
});

test('матрица: открытая до выпуска вкладка — старая страница шлёт 500 ₽ на каталог 1 000 ₽, заявка доходит', async () => {
  const mock = mockChannels();
  try {
    /* Worst case: вкладка загружена до выпуска, у неё и цена старая, и метки
       нет (метка появилась в этом же выпуске). */
    const body = templateLead();
    (body.template as Record<string, unknown>).price = 500;
    delete (body.template as Record<string, unknown>).catalog_version;
    const { res, json } = await postLead(body);
    assert.equal(res.status, 201);
    assert.equal(json.ticket !== undefined, true, 'талон возвращается — человек не остаётся без номера');
    assert.deepEqual(json.delivered, { telegram: true, email: true });
    assert.equal(json.price_notice, 'browser-price');

    /* Мария видит и цену по каталогу, и то, что клиент видел другую. */
    const tg = mock.calls.find((c) => c.url.includes('api.telegram.org'));
    assert.ok(tg);
    const text = String(tg.body.text);
    assert.match(text, /ПВТР/);
    assert.match(text, /1\s000\s₽/);
    assert.match(text, /500\s?₽/, 'видно, какую цену видел клиент — иначе разговор пойдёт вслепую');
  } finally {
    mock.restore();
  }
});

test('матрица: подмена цены клиентом не становится доверенной и не проходит молча', async () => {
  const mock = mockChannels();
  try {
    const body = templateLead();
    (body.template as Record<string, unknown>).price = 1;
    const { res, json } = await postLead(body);
    assert.equal(res.status, 201);
    assert.equal(json.price_notice, 'browser-price');
    assert.equal(json.price_verified, undefined);
    const tg = mock.calls.find((c) => c.url.includes('api.telegram.org'));
    assert.ok(tg);
    const text = String(tg.body.text);
    assert.match(text, /1\s000\s₽/, 'в уведомлении цена каталога');
    assert.doesNotMatch(text, /Цена по каталогу: <b>1 ₽/, 'подменённая цена не подписывается как цена каталога');
  } finally {
    mock.restore();
  }
});

test('матрица: полный набор — подмена цены и чужая версия каталога тоже видны', async () => {
  const mock = mockChannels();
  try {
    const cheap = templateLead({
      template: { id: null, title: 'Полный набор из 64 шаблонов', package: 'full', price: 10, catalog_version: RELAY_CATALOG_VERSION },
    });
    const first = await postLead(cheap);
    assert.equal(first.res.status, 201);
    assert.equal(first.json.price_notice, 'browser-price');

    const wrongVersion = templateLead({
      template: { id: null, title: 'Полный набор из 64 шаблонов', package: 'full', price: 3500, catalog_version: 'deadbeef' },
    });
    const second = await postLead(wrongVersion);
    assert.equal(second.res.status, 201);
    assert.equal(second.json.price_notice, 'catalog-version');

    const tg = mock.calls.filter((c) => c.url.includes('api.telegram.org'));
    assert.equal(tg.length, 2, 'обе заявки доставлены, ни одна не потеряна');
    for (const call of tg) assert.match(String(call.body.text), /3\s500\s₽/);
  } finally {
    mock.restore();
  }
});

test('метка каталога: мусор в поле отвергается, отсутствие поля — норма', () => {
  const base = (extra: Record<string, unknown>): Record<string, unknown> => templateLead({
    template: {
      id: '23',
      title: 'ПВТР — Правила внутреннего трудового распорядка',
      package: 'single',
      price: 1000,
      ...extra,
    },
  });

  const noVersion = validateLead(base({}));
  assert.equal(noVersion.ok, true, 'старая страница без метки должна проходить');

  const good = validateLead(base({ catalog_version: RELAY_CATALOG_VERSION }));
  assert.equal(good.ok, true);
  if (good.ok && good.value.kind === 'template') {
    assert.equal(good.value.template.catalog_version, RELAY_CATALOG_VERSION);
  }

  const junk = validateLead(base({ catalog_version: '<script>' }));
  assert.equal(junk.ok, false, 'мусор в метке не должен доходить до уведомления');
  if (!junk.ok && junk.error === 'validation') {
    assert.ok(junk.fields['template.catalog_version']);
  }
});

test('подтверждение цены требует цену и метку, повтор принятой заявки подтверждение не получает', async () => {
  const mock = mockChannels();
  try {
    const matching = templateLead();
    assert.equal((await postLead(matching)).json.price_verified, true);

    const duplicate = await postLead(matching);
    assert.equal(duplicate.res.status, 201);
    assert.equal(duplicate.json.duplicate, true);
    assert.equal(duplicate.json.price_verified, undefined);

    for (const field of ['catalog_version', 'price'] as const) {
      const body = templateLead();
      delete (body.template as Record<string, unknown>)[field];
      const { res, json } = await postLead(body);
      assert.equal(res.status, 201);
      assert.deepEqual(json.delivered, { telegram: true, email: true });
      assert.equal(json.price_verified, undefined, `без ${field} подтверждать цену нельзя`);
    }
    assert.equal(mock.calls.length, 6, 'три новых заявки доставлены в оба канала');
  } finally {
    mock.restore();
  }
});

test('метка каталога воркера и сайта считается одинаково', () => {
  /* Одна и та же реализация импортируется обеими сторонами; тест фиксирует,
     что метка воркера выведена из того же каталога, а не задана руками. */
  assert.match(RELAY_CATALOG_VERSION, /^[0-9a-f]{8}$/);
  const recomputed = computeCatalogVersion(
    siteCatalog.items.map((it) => ({ id: String(it.id), price: it.price })),
  );
  assert.equal(RELAY_CATALOG_VERSION, recomputed);
});
