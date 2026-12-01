import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalogVersion } from '../src/shared/catalog-version.ts';

test('метка каталога зависит от платных позиций и их цен', () => {
  const paid = [
    { id: '23', price: 1000 },
    { id: '59', price: 500 },
  ];
  assert.equal(catalogVersion(paid), catalogVersion([...paid].reverse()));
  assert.equal(catalogVersion(paid), catalogVersion([...paid, { id: '01', price: 0 }]));
  assert.notEqual(catalogVersion(paid), catalogVersion([{ id: '23', price: 500 }, paid[1]]));
  assert.notEqual(catalogVersion(paid), catalogVersion([...paid, { id: '24', price: 1000 }]));
});