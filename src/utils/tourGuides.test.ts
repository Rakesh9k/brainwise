import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOUR_GUIDES,
  SEEN_TOURS_STORAGE_KEY,
  getSeenTours,
  hasSeenTour,
  markTourSeen,
  resetSeenTours,
  getTourForRoute,
  resolveAvailableTourSteps,
} from './tourGuides.ts';

function createMemoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
  };
}

test('TOUR_GUIDES covers landing, dashboard, and every core department route', () => {
  assert.equal(getTourForRoute('landing'), 'landing');
  assert.equal(getTourForRoute('dashboard'), 'dashboard');
  assert.equal(getTourForRoute('idea-intelligence'), 'idea-intelligence');
  assert.equal(getTourForRoute('business-brain'), 'business-brain');
  assert.equal(getTourForRoute('brand-studio'), 'brand-studio');
  assert.equal(getTourForRoute('growth-director'), 'growth-director');
  assert.equal(getTourForRoute('settings'), null);
  assert.equal(getTourForRoute('login'), null);
  assert.ok(TOUR_GUIDES.landing.steps.length >= 2);
  assert.ok(TOUR_GUIDES.dashboard.steps.length >= 3);
});

test('seen tour persistence cleanly tracks, deduplicates, resets, and handles corrupted storage', () => {
  const storage = createMemoryStorage();
  assert.deepEqual(getSeenTours(storage), []);
  assert.equal(hasSeenTour('landing', storage), false);

  markTourSeen('landing', storage);
  markTourSeen('landing', storage);
  markTourSeen('dashboard', storage);
  assert.deepEqual(getSeenTours(storage), ['landing', 'dashboard']);
  assert.equal(hasSeenTour('landing', storage), true);
  assert.equal(hasSeenTour('idea-intelligence', storage), false);

  // Handles corrupted JSON safely
  storage.setItem(SEEN_TOURS_STORAGE_KEY, '{bad json');
  assert.deepEqual(getSeenTours(storage), []);

  // Filters unknown tour IDs safely
  storage.setItem(SEEN_TOURS_STORAGE_KEY, JSON.stringify(['landing', 'nonexistent-tour']));
  assert.deepEqual(getSeenTours(storage), ['landing']);

  resetSeenTours(storage);
  assert.deepEqual(getSeenTours(storage), []);
  assert.equal(getSeenTours(null).length, 0);
});

test('resolveAvailableTourSteps keeps only mounted targets in original order', () => {
  const present = new Set(['idea-prompt-box', 'exec-status-pills']);
  const filtered = resolveAvailableTourSteps(
    TOUR_GUIDES['idea-intelligence'].steps,
    (id) => present.has(id)
  );
  assert.deepEqual(
    filtered.map((s) => s.targetId),
    ['idea-prompt-box', 'exec-status-pills']
  );
});
