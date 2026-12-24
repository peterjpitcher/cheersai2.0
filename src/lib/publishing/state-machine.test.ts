import { describe, it, expect } from 'vitest';
import { canTransition, VALID_TRANSITIONS } from './state-machine';
import type { ContentStatus } from '@/types/content';

describe('state-machine', () => {
  describe('VALID_TRANSITIONS', () => {
    it('should have entries for all content statuses including posted', () => {
      const expectedStatuses: ContentStatus[] = [
        'draft', 'review', 'approved', 'scheduled', 'queued',
        'publishing', 'published', 'posted', 'failed',
      ];
      for (const status of expectedStatuses) {
        expect(VALID_TRANSITIONS).toHaveProperty(status);
      }
    });
  });

  describe('canTransition', () => {
    it.each([
      ['scheduled', 'queued'],
      ['queued', 'publishing'],
      ['publishing', 'published'],
      ['publishing', 'failed'],
      ['failed', 'queued'],
      ['draft', 'review'],
      ['review', 'approved'],
      ['review', 'draft'],
      ['approved', 'scheduled'],
      ['approved', 'queued'],
    ] as [ContentStatus, ContentStatus][])(
      'should return true for valid transition %s -> %s',
      (from, to) => {
        expect(canTransition(from, to)).toBe(true);
      },
    );

    it.each([
      ['draft', 'published'],
      ['published', 'queued'],
      ['queued', 'scheduled'],
      ['scheduled', 'published'],
    ] as [ContentStatus, ContentStatus][])(
      'should return false for invalid transition %s -> %s',
      (from, to) => {
        expect(canTransition(from, to)).toBe(false);
      },
    );

    it('should return false for an unknown status', () => {
      expect(canTransition('nonexistent' as ContentStatus, 'draft')).toBe(false);
    });

    it('should return false for all transitions from published (terminal state)', () => {
      const allStatuses: ContentStatus[] = [
        'draft', 'review', 'approved', 'scheduled', 'queued',
        'publishing', 'published', 'posted', 'failed',
      ];
      for (const to of allStatuses) {
        expect(canTransition('published', to)).toBe(false);
      }
    });

    it('should have no outgoing transitions from terminal states', () => {
      expect(VALID_TRANSITIONS.published).toEqual([]);
      expect(VALID_TRANSITIONS.posted).toEqual([]);
    });
  });
});
