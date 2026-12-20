import {describe, test, expect} from 'vitest';
import {renderOpenTag} from '../core/server/page/htmlUtil';

describe('renderOpenTag', () => {
  test('no attrs: no space before >', () => {
    expect(renderOpenTag('div', {})).toBe('<div>');
  });

  test('single valued attr: name="value"', () => {
    expect(renderOpenTag('meta', {charset: 'utf-8'})).toBe('<meta charset="utf-8">');
  });

  test('valueless attr renders as bare name', () => {
    expect(renderOpenTag('script', {async: '', src: 'a.js'})).toBe('<script async src="a.js">');
  });

  test('attr values are HTML-escaped', () => {
    expect(renderOpenTag('a', {href: '?a=1&b=<2>'})).toBe('<a href="?a=1&amp;b=&lt;2&gt;">');
  });
});

