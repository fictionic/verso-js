import {describe, test, expect} from 'vitest';
import {fillDefaults} from '../util/object';

type Settings = {
  name: string;
  list: number[];
  nested: {
    a: number;
    b: number;
  };
};

function makeDefaults(): Settings {
  return {
    name: 'default',
    list: [1, 2, 3],
    nested: {a: 1, b: 2},
  };
}

describe('fillDefaults', () => {
  test('returns the defaults when partial is undefined', () => {
    expect(fillDefaults(makeDefaults(), undefined)).toEqual(makeDefaults());
  });

  test('an explicit undefined keeps the default', () => {
    const filled = fillDefaults(makeDefaults(), {
      name: undefined,
      nested: {a: undefined},
    });
    expect(filled).toEqual(makeDefaults());
  });

  test('an undefined nested object keeps the nested default', () => {
    const filled = fillDefaults(makeDefaults(), {nested: undefined});
    expect(filled.nested).toEqual({a: 1, b: 2});
  });

  test('a partial nested object merges with the nested default', () => {
    const filled = fillDefaults(makeDefaults(), {nested: {b: 20}});
    expect(filled.nested).toEqual({a: 1, b: 20});
  });

  test('an array replaces the default and does not merge', () => {
    const filled = fillDefaults(makeDefaults(), {list: [9]});
    expect(filled.list).toEqual([9]);
  });

  test('the result does not share nested objects with the defaults', () => {
    const defaults = makeDefaults();
    const filled = fillDefaults(defaults, undefined);
    filled.nested.a = 100;
    expect(defaults.nested.a).toBe(1);
  });
});
