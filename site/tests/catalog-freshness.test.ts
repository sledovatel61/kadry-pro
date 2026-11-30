/**
 * Обратная сторона матрицы переходных состояний: НОВЫЙ сайт + СТАРЫЙ воркер.
 *
 * Серверная проверка (`checkTemplatePrice` в `relay/src/paid-templates.ts`) ловит
 * расхождение, когда новый воркер получает заявку от старой страницы. Обратный
 * случай она поймать не может: старый воркер про версию каталога ничего не
 * знает и молча подставит свою (прежнюю) цену. Поэтому страница сама сверяет
 * версию через `GET /health` и честно предупреждает посетителя, что точную
 * стоимость подтвердит Мария.
 *
 * Здесь проверяются три вещи, каждая из которых ломается незаметно:
 *   1. метка воркера, совпавшая с меткой страницы, НЕ даёт тревоги;
 *   2. отсутствие поля `catalogVersion` (старый воркер) тревогу даёт;
 *   3. недоступный `/health` тревоги не даёт — ложная тревога хуже молчания,
 *      когда мы сами ничего не знаем.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  catalogFreshness,
  catalogFreshnessNote,
  fetchCatalogFreshness,
} from '../src/client/catalog-freshness.ts';
import { catalogVersion } from '../src/shared/catalog-version.ts';

const PAGE_VERSION = 'bf14f162';

test('совпавшие версии — тревоги нет', () => {
  assert.equal(catalogFreshness(PAGE_VERSION, { ok: true, catalogVersion: PAGE_VERSION }), 'ok');
  assert.equal(catalogFreshness(PAGE_VERSION, { ok: true, catalogVersion: PAGE_VERSION.toUpperCase() }), 'ok');
  assert.equal(catalogFreshnessNote('ok'), '');
});

test('старый воркер без поля catalogVersion — версия считается прежней', () => {
  assert.equal(catalogFreshness(PAGE_VERSION, { ok: true, service: 'kadry-leads' }), 'stale');
  assert.match(catalogFreshnessNote('stale'), /Мария подтвердит/i);
});

test('другая метка каталога — версия прежняя', () => {
  assert.equal(catalogFreshness(PAGE_VERSION, { ok: true, catalogVersion: 'deadbeef' }), 'stale');
});

test('неуверенность не превращается в тревогу', () => {
  assert.equal(catalogFreshness(null, { ok: true, catalogVersion: PAGE_VERSION }), 'unknown');
  assert.equal(catalogFreshness(PAGE_VERSION, null), 'unknown');
  assert.equal(catalogFreshness(PAGE_VERSION, 'не json'), 'unknown');
  assert.equal(catalogFreshnessNote('unknown'), '');
});

test('fetchCatalogFreshness: сеть подвела — unknown, без исключения', async () => {
  const failing = (async () => { throw new Error('network down'); }) as unknown as typeof fetch;
  assert.equal(await fetchCatalogFreshness('https://relay.test/health', PAGE_VERSION, failing), 'unknown');

  const notOk = (async () => new Response('oops', { status: 503 })) as unknown as typeof fetch;
  assert.equal(await fetchCatalogFreshness('https://relay.test/health', PAGE_VERSION, notOk), 'unknown');
});

test('fetchCatalogFreshness: живой /health нового воркера — ok, старого — stale', async () => {
  const fresh = (async () => new Response(JSON.stringify({ ok: true, catalogVersion: PAGE_VERSION }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })) as unknown as typeof fetch;
  assert.equal(await fetchCatalogFreshness('https://relay.test/health', PAGE_VERSION, fresh), 'ok');

  const old = (async () => new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })) as unknown as typeof fetch;
  assert.equal(await fetchCatalogFreshness('https://relay.test/health', PAGE_VERSION, old), 'stale');
});

test('метка каталога не зависит от порядка позиций и от бесплатных нулей', () => {
  const paid = [
    { id: '23', price: 1000 },
    { id: '59', price: 500 },
  ];
  assert.equal(catalogVersion(paid), catalogVersion([...paid].reverse()));
  /* Бесплатная позиция (цена 0) в метку не входит: иначе правка каталога,
     не затрагивающая платные цены, ложно «меняла бы версию». */
  assert.equal(catalogVersion([...paid, { id: '01', price: 0 }]), catalogVersion(paid));
  /* А изменение платной цены метку обязано менять — иначе предупреждение
     о расхождении версий перестанет срабатывать. */
  assert.notEqual(catalogVersion([...paid, { id: '24', price: 1000 }]), catalogVersion(paid));
});
