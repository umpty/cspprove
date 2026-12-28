import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readEvent } from '../src/events.ts';

test('reads each kind of event it writes', () => {
  assert.deepEqual(readEvent('{"t":"hook","time":1}'), { t: 'hook', time: 1 });
  assert.deepEqual(
    readEvent('{"t":"context","time":1,"engine":"webkit","overrides":["bypassCSP"]}'),
    {
      t: 'context',
      time: 1,
      engine: 'webkit',
      overrides: ['bypassCSP'],
    },
  );
  assert.deepEqual(
    readEvent(
      '{"t":"page","time":1,"path":"/","frame":"main","status":null,"siteCsp":true,"metaCsp":false,"nonces":["a"]}',
    ),
    {
      t: 'page',
      time: 1,
      path: '/',
      frame: 'main',
      status: null,
      siteCsp: true,
      metaCsp: false,
      nonces: ['a'],
    },
  );
  assert.deepEqual(
    readEvent(
      '{"t":"violation","time":1,"path":"/","blocked":"inline","directive":"script-src","disposition":"enforce","ours":true}',
    ),
    {
      t: 'violation',
      time: 1,
      path: '/',
      blocked: 'inline',
      directive: 'script-src',
      disposition: 'enforce',
      ours: true,
    },
  );
  assert.deepEqual(readEvent('{"t":"unhooked","time":1,"how":"connect"}'), {
    t: 'unhooked',
    time: 1,
    how: 'connect',
  });
});

for (const line of [
  '',
  'not json',
  '[]',
  '{"t":"hook"}',
  '{"t":"hook","time":"1"}',
  '{"t":"other","time":1}',
  '{"t":"context","time":1,"engine":3,"overrides":[]}',
  '{"t":"context","time":1,"engine":"x","overrides":[1]}',
  '{"t":"page","time":1,"path":"/","frame":"top","status":200,"siteCsp":true,"metaCsp":false,"nonces":[]}',
  '{"t":"page","time":1,"path":"/","frame":"main","status":200,"siteCsp":"yes","metaCsp":false,"nonces":[]}',
  '{"t":"violation","time":1,"path":"/","blocked":"x","directive":"y","disposition":"enforce","ours":1}',
  '{"t":"unhooked","time":1}',
]) {
  test(`ignores a line that is not an event: ${line || 'empty'}`, () => {
    assert.equal(readEvent(line), undefined);
  });
}

test('reads the overflow of a flood', () => {
  assert.deepEqual(readEvent('{"t":"overflow","time":1,"what":"pages"}'), {
    t: 'overflow',
    time: 1,
    what: 'pages',
  });
  assert.equal(readEvent('{"t":"overflow","time":1,"what":"cookies"}'), undefined);
});
