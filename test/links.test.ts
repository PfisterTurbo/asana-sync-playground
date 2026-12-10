import { describe, expect, it } from 'vitest';
import { branchNameFor, extractTaskIds, slugify, taskIdFromUrl } from '../src/links';

const T = '1210123456789012';

describe('linking: Asana URLs in any format', () => {
  it.each([
    [`https://app.asana.com/0/1200000000000100/${T}`],
    [`https://app.asana.com/0/1200000000000100/${T}/f`],
    [`https://app.asana.com/0/0/${T}`],
    [`https://app.asana.com/0/1200000000000100/${T}?focus=true`],
    [`https://app.asana.com/0/search/1209999999999999/${T}`],
    [`https://app.asana.com/1/1200000000000900/project/1200000000000100/task/${T}`],
    [`https://app.asana.com/1/1200000000000900/project/1200000000000100/task/${T}?focus=true`],
    [`https://app.asana.com/1/1200000000000900/task/${T}`],
    [`http://APP.asana.com/0/0/${T}`],
  ])('%s', (url) => {
    expect(taskIdFromUrl(url)).toBe(T);
    expect(extractTaskIds(`See ${url} for details.`)).toEqual([T]);
  });

  it('finds links inside markdown, HTML and parentheses', () => {
    expect(extractTaskIds(`[task](https://app.asana.com/0/0/${T})`)).toEqual([T]);
    expect(extractTaskIds(`<a href="https://app.asana.com/0/0/${T}">x</a>`)).toEqual([T]);
    expect(extractTaskIds(`(https://app.asana.com/0/0/${T}).`)).toEqual([T]);
  });

  it('finds asana-<id> in titles and branch names', () => {
    expect(extractTaskIds(`asana-${T}-fix-login-bug`)).toEqual([T]);
    expect(extractTaskIds(`feature/asana-${T}`)).toEqual([T]);
    expect(extractTaskIds(`Fix login (ASANA-${T})`)).toEqual([T]);
  });

  it('combines title, body and branch, without duplicates', () => {
    expect(extractTaskIds('Fix it', `https://app.asana.com/0/0/${T} and asana-1210000000000002`, `asana-${T}-x`)).toEqual([
      T,
      '1210000000000002',
    ]);
  });

  it('ignores things that are not task links', () => {
    expect(extractTaskIds('asana-sync is great', 'https://app.asana.com/0/home/1200000000000900', 'https://app.asana.com/0/my-apps', 'myasana-123456', null, undefined)).toEqual([]);
    expect(extractTaskIds('https://example.com/0/0/1210000000000001')).toEqual([]);
    expect(taskIdFromUrl('https://app.asana.com/1/1200000000000900/project/1200000000000100/list')).toBeNull();
  });
});

describe('branch names', () => {
  it('makes asana-<id>-<short-title>', () => {
    expect(branchNameFor(T, 'Fix login bug')).toBe(`asana-${T}-fix-login-bug`);
    expect(slugify('Ünïcode & symbols!! — OK?')).toBe('unicode-symbols-ok');
    expect(slugify('A very long task title that keeps going and going forever').length).toBeLessThanOrEqual(40);
    expect(slugify('!!!')).toBe('task');
  });
});
