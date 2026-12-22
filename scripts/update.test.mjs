import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHofRows, extractStats, scorePlayer, rankPlayers } from './update.mjs';

test('parseHofRows handles v2 shape', () => {
  const rows = parseHofRows({ hof: [
    { id: 1, username: 'Alpha', level: 100, position: 1, value: 120000, criminal_offenses: 120000 },
    { id: 2, username: 'Beta', level: 99, position: 2, value: 110000 },
    { id: 0, username: 'Bad', level: 1, value: 5 },
  ] });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].offences, 120000);
  assert.equal(rows[1].offences, 110000);
});

test('extractStats flattens nested categories', () => {
  const stats = extractStats({ personalstats: { jail: { jailed: 40, failedbusts: 10 } } });
  assert.equal(stats.jailed, 40);
  assert.equal(stats.failedbusts, 10);
});

test('scorePlayer computes raw, adjusted, clean rate', () => {
  const p = scorePlayer(
    { id: 7, name: 'Gamma', level: 80, offences: 10000 },
    { jailed: 100, failedbusts: 30, peoplebusted: 55, peoplebought: 3, peopleboughtspent: 9000 },
    { criminaloffenses: 10000, theft: 4000, organisedcrimes: 120 },
  );
  assert.equal(p.crimesWithoutJail, 9900);
  assert.equal(p.adjusted, 9930);
  assert.equal(p.crimesPerJail, 100);
  assert.equal(p.breakdown.theft, 4000);
});

test('rankPlayers sorts and computes deltas', () => {
  const a = scorePlayer({ id: 1, name: 'A', level: 1, offences: 5000 }, { jailed: 10 }, { criminaloffenses: 5000 });
  const b = scorePlayer({ id: 2, name: 'B', level: 1, offences: 6000 }, { jailed: 500 }, { criminaloffenses: 6000 });
  const ranked = rankPlayers([b, a], { 1: { rank: 2, offences: 4900, jailed: 9 } });
  assert.equal(ranked[0].name, 'B'); // 5500 > 4990
  assert.equal(ranked[1].rankDelta, 0);
  assert.equal(ranked[1].offencesDelta, 100);
  assert.equal(ranked[1].jailedDelta, 1);
});
