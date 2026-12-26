'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./tasks-core');

test('computeLimit: auto dari deviceMemory, override, dan tekanan heap', () => {
  assert.equal(T.computeLimit({}), 4);
  assert.equal(T.computeLimit({ deviceMemory: 8 }), 8);
  assert.equal(T.computeLimit({ deviceMemory: 4 }), 6);
  assert.equal(T.computeLimit({ deviceMemory: 2 }), 4);
  assert.equal(T.computeLimit({ deviceMemory: 0.5 }), 2);
  assert.equal(T.computeLimit({ deviceMemory: 8, override: 3 }), 3);
  assert.equal(T.computeLimit({ override: 99 }), 16);
  assert.equal(T.computeLimit({ deviceMemory: 8, heapRatio: 0.9 }), 4);
  assert.equal(T.computeLimit({ override: 1, heapRatio: 0.95 }), 1);
});

test('pickEvictions: LRU, melindungi app aktif, tidak evict bila di bawah batas', () => {
  const items = [
    { id: 'a', live: true, lastActive: 10 }, { id: 'b', live: true, lastActive: 30 },
    { id: 'c', live: true, lastActive: 20 }, { id: 'd', live: false, lastActive: 1 }
  ];
  assert.deepEqual(T.pickEvictions(items, 3, 'b'), []);
  assert.deepEqual(T.pickEvictions(items, 2, 'b'), ['a']);
  assert.deepEqual(T.pickEvictions(items, 1, 'a'), ['c', 'b'].slice(0, 2).sort((x, y) => items.find(i => i.id === x).lastActive - items.find(i => i.id === y).lastActive));
  assert.deepEqual(T.pickEvictions(items, 1, 'a'), ['c', 'b']);
});

test('pushRecent memindahkan ke depan, tanpa duplikat, dibatasi', () => {
  assert.deepEqual(T.pushRecent(['a', 'b', 'c'], 'c'), ['c', 'a', 'b']);
  assert.deepEqual(T.pushRecent(['a', 'b'], 'x', 2), ['x', 'a']);
  assert.deepEqual(T.dropRecent(['a', 'b'], 'a'), ['b']);
});
