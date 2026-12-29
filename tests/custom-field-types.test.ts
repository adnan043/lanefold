import {describe, expect, it} from 'vitest';

import {FIELD_VALUE_LIMITS, multiIds, parseFieldUrl, shortUrl} from '../src/lib/field-values';
import {fieldSortValue} from '../src/app/boards/views/view-logic';
import {pickGroups, valueMap} from '../src/server/field-shapes';

/** More custom field types (docs/product/features/custom-field-types.md): the shared rules, the value map, the sort. */
describe('parseFieldUrl', () => {
  it('keeps http and https links, normalised', () => {
    expect(parseFieldUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(parseFieldUrl('  http://Example.com  ')).toBe('http://example.com/');
  });

  it('refuses other schemes, credentials, blanks and links that are too long', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com/', 'mailto:a@example.com', 'file:///etc/passwd', 'example.com', '', '   ']) {
      expect(parseFieldUrl(bad)).toBeNull();
    }
    expect(parseFieldUrl('https://user:pass@example.com/')).toBeNull();
    expect(parseFieldUrl(42)).toBeNull();
    const long = `https://example.com/${'a'.repeat(FIELD_VALUE_LIMITS.urlMax)}`;
    expect(parseFieldUrl(long)).toBeNull();
    const fits = `https://example.com/${'a'.repeat(FIELD_VALUE_LIMITS.urlMax - 'https://example.com/'.length)}`;
    expect(parseFieldUrl(fits)).toBe(fits);
  });
});

describe('shortUrl', () => {
  it('shows the host and path, without www and a trailing slash, shortened', () => {
    expect(shortUrl('https://www.example.com/')).toBe('example.com');
    expect(shortUrl('https://example.com/docs/guide/')).toBe('example.com/docs/guide');
    expect(shortUrl('https://example.com/a?b=1#c')).toBe('example.com/a');
    const s = shortUrl(`https://example.com/${'x'.repeat(100)}`);
    expect(s.length).toBeLessThanOrEqual(40);
    expect(s.endsWith('…')).toBe(true);
    expect(shortUrl('not a url')).toBe('not a url');
  });
});

describe('multiIds', () => {
  it('takes unique positive ids, at most the cap; anything else is refused', () => {
    expect(multiIds([3, 1])).toEqual([3, 1]);
    expect(multiIds([])).toEqual([]);
    expect(multiIds([1, 1])).toBeNull();
    expect(multiIds([1, 'x'])).toBeNull();
    expect(multiIds([0])).toBeNull();
    expect(multiIds('1,2')).toBeNull();
    expect(multiIds(Array.from({length: FIELD_VALUE_LIMITS.multiPerCard + 1}, (_, i) => i + 1))).toBeNull();
    expect(multiIds(Array.from({length: FIELD_VALUE_LIMITS.multiPerCard}, (_, i) => i + 1))).toHaveLength(FIELD_VALUE_LIMITS.multiPerCard);
  });
});

describe('valueMap with the new types', () => {
  const row = {textValue: null, numberValue: null, dateValue: null, boolValue: null, optionId: null, urlValue: null, personId: null};
  const fields = [
    {id: 1, type: 'url'},
    {id: 2, type: 'person'},
    {id: 3, type: 'multi'},
    {id: 4, type: 'person'},
    {id: 5, type: 'multi'},
  ];
  it('url as its link, person with a name or as a former member (no name), multi as option ids in option order', () => {
    const map = valueMap(
      [
        {...row, fieldId: 1, urlValue: 'https://example.com/'},
        {...row, fieldId: 2, personId: 7},
        {...row, fieldId: 4, personId: 8},
      ],
      fields,
      pickGroups([
        {fieldId: 3, optionId: 12},
        {fieldId: 3, optionId: 10},
      ]),
      new Map([[7, 'Cat']])
    );
    expect(map).toEqual({
      1: 'https://example.com/',
      2: {id: 7, name: 'Cat', former: false},
      3: [10, 12],
      4: {id: 8, name: '', former: true},
    });
  });
});

describe('pickGroups', () => {
  it('groups a card\'s multi-select rows by field (the shape the Table read gets from array_agg)', () => {
    expect(pickGroups([])).toEqual([]);
    expect(pickGroups([{fieldId: 3, optionId: 12}, {fieldId: 4, optionId: 1}, {fieldId: 3, optionId: 10}])).toEqual([
      {fieldId: 3, optionIds: [12, 10]},
      {fieldId: 4, optionIds: [1]},
    ]);
  });
  it('valueMap takes the groups as they are, sorted into option order, and ignores a non-multi field', () => {
    const map = valueMap([], [{id: 3, type: 'multi'}, {id: 4, type: 'text'}], [{fieldId: 3, optionIds: [12, 10, 11]}, {fieldId: 4, optionIds: [1]}]);
    expect(map).toEqual({3: [10, 11, 12]});
  });
});

describe('fieldSortValue with the new types', () => {
  it('url and person sort by text (a former member last), multi by its first option', () => {
    const options = [{id: 10}, {id: 11}, {id: 12}];
    expect(fieldSortValue({type: 'url'}, 'https://example.com/b')).toBe('example.com/b');
    expect(fieldSortValue({type: 'person'}, {id: 1, name: 'Cat', former: false})).toBe('Cat');
    expect(fieldSortValue({type: 'person'}, {id: 1, name: '', former: true})).toBeUndefined();
    expect(fieldSortValue({type: 'multi', options}, [12, 11])).toBe(1);
    expect(fieldSortValue({type: 'multi', options}, [])).toBeUndefined();
    expect(fieldSortValue({type: 'multi', options}, [99])).toBeUndefined();
  });
});
