import { describe, expect, it } from 'vitest';
import { reorderItems } from '../src/shared/reorder';

describe('reorderItems', () => {
  it('moves an item up by one position without mutating the original array', () => {
    const original = ['a', 'b', 'c', 'd'];
    const result = reorderItems(original, 2, 1);
    expect(result).toEqual(['a', 'c', 'b', 'd']);
    expect(original).toEqual(['a', 'b', 'c', 'd']);
  });

  it('moves an item down by one position', () => {
    const result = reorderItems(['a', 'b', 'c', 'd'], 0, 1);
    expect(result).toEqual(['b', 'a', 'c', 'd']);
  });

  it('moves an item across multiple positions (drag-and-drop)', () => {
    const result = reorderItems(['a', 'b', 'c', 'd'], 3, 0);
    expect(result).toEqual(['d', 'a', 'b', 'c']);
  });

  it('returns null for out-of-bounds or no-op moves', () => {
    expect(reorderItems(['a', 'b'], 0, -1)).toBeNull();
    expect(reorderItems(['a', 'b'], 1, 2)).toBeNull();
    expect(reorderItems(['a', 'b'], 1, 1)).toBeNull();
    expect(reorderItems([], 0, 0)).toBeNull();
  });
});
