import { describe, it, expect } from 'vitest';
import * as CFI from 'foliate-js/epubcfi.js';
import { isCfiInLocation, findNearestCfi, getEpubResumeLocation } from '@/utils/cfi';

describe('getEpubResumeLocation', () => {
  it('resumes at the visible paragraph when the spread ends on an inert skip link', () => {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML =
      '<section><p>First</p><p>Last</p></section><a cfi-inert="">Next chapter</a>';
    const paragraph = doc.querySelectorAll('p')[1]!;
    const visible = doc.createRange();
    visible.setStart(paragraph, 0);
    visible.setEnd(doc.querySelector('a')!, 0);
    const saved = CFI.fromRange(visible);
    const restored = CFI.toRange(doc, CFI.parse(getEpubResumeLocation(saved)));
    expect(restored?.startContainer).toBe(paragraph);
  });

  it.each([
    ['epubcfi(/6/2!/4,/2/44,)', 'epubcfi(/6/2!/4/2/44)'],
    ['epubcfi(/6/6!/4,/2/46,)', 'epubcfi(/6/6!/4/2/46)'],
  ])('restores the first visible paragraph of a split spread at %s', (saved, anchor) => {
    expect(getEpubResumeLocation(saved)).toBe(anchor);
  });

  it.each([
    'epubcfi(/6/2!/4/2/44)',
    'epubcfi(/6/6!/4/4/54,/1:4,/1:15)',
    'epubcfi(/6/2!/4,,)',
    'chapter.xhtml#section',
  ])('passes other viewer targets through unchanged at %s', (saved) => {
    expect(getEpubResumeLocation(saved)).toBe(saved);
  });
});

describe('isCfiInLocation', () => {
  it('should return true when cfi path starts with location path', () => {
    expect(isCfiInLocation('epubcfi(/6/6!/4/4/54,/1:4,/1:15)', 'epubcfi(/6/6)')).toBe(true);
  });

  it('should return true for exact match', () => {
    expect(isCfiInLocation('epubcfi(/6/6)', 'epubcfi(/6/6)')).toBe(true);
  });

  it('should return false when cfi is in a different section', () => {
    expect(isCfiInLocation('epubcfi(/6/8!/4/4/54,/1:4,/1:15)', 'epubcfi(/6/6)')).toBe(false);
  });

  it('should return false for null/undefined location', () => {
    expect(isCfiInLocation('epubcfi(/6/6)', null)).toBe(false);
    expect(isCfiInLocation('epubcfi(/6/6)', undefined)).toBe(false);
  });

  it('should return false for null/undefined/empty cfi', () => {
    expect(isCfiInLocation(null as unknown as string, 'epubcfi(/6/6)')).toBe(false);
    expect(isCfiInLocation(undefined as unknown as string, 'epubcfi(/6/6)')).toBe(false);
    expect(isCfiInLocation('', 'epubcfi(/6/6)')).toBe(false);
  });
});

describe('findNearestCfi', () => {
  const sortedCfis = [
    'epubcfi(/6/4!/4/2:0)',
    'epubcfi(/6/6!/4/4:0)',
    'epubcfi(/6/6!/4/10:0)',
    'epubcfi(/6/8!/4/2:0)',
    'epubcfi(/6/10!/4/6:0)',
  ];

  it('should return the nearest cfi before the location', () => {
    // location is between index 1 and 2 — nearest is index 1
    const result = findNearestCfi(sortedCfis, 'epubcfi(/6/6!/4/6:0)');
    expect(result).toBe('epubcfi(/6/6!/4/4:0)');
  });

  it('should return the last cfi when location is after all items', () => {
    const result = findNearestCfi(sortedCfis, 'epubcfi(/6/20!/4/2:0)');
    expect(result).toBe('epubcfi(/6/10!/4/6:0)');
  });

  it('should return the first cfi when location is before all items', () => {
    const result = findNearestCfi(sortedCfis, 'epubcfi(/6/2!/4/2:0)');
    expect(result).toBe('epubcfi(/6/4!/4/2:0)');
  });

  it('should return exact match when location matches a cfi', () => {
    const result = findNearestCfi(sortedCfis, 'epubcfi(/6/6!/4/4:0)');
    expect(result).toBe('epubcfi(/6/6!/4/4:0)');
  });

  it('should return null for empty array', () => {
    expect(findNearestCfi([], 'epubcfi(/6/6!/4/4:0)')).toBeNull();
  });

  it('should return null for null/undefined location', () => {
    expect(findNearestCfi(sortedCfis, null)).toBeNull();
    expect(findNearestCfi(sortedCfis, undefined)).toBeNull();
  });
});
