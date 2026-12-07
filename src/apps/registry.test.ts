import { describe, expect, it } from 'vitest';
import { appList, appRegistry } from './registry';
import { sanitizePreferences, defaultPreferences } from '../lib/preferences';
import type { AppId } from '../types';

describe('app registry and preference app lists stay in sync', () => {
  const registryIds = Object.keys(appRegistry) as AppId[];

  it('covers every AppId exactly once', () => {
    expect(registryIds.length).toBe(appList.length);
    expect(new Set(registryIds).size).toBe(registryIds.length);
    expect(appList.map((app) => app.id).sort()).toEqual([...registryIds].sort());
  });

  it('gives every app a complete definition', () => {
    for (const app of appList) {
      expect(app.title, app.id).toBeTruthy();
      expect(app.description, app.id).toBeTruthy();
      expect(app.icon, app.id).toBeTruthy();
      expect(app.component, app.id).toBeTruthy();
      expect(app.defaultWidth).toBeGreaterThan(0);
      expect(app.defaultHeight).toBeGreaterThan(0);
    }
  });

  // sanitizePreferences keeps its own hand-maintained AppId list; if a new app is
  // added to the registry without updating it, dock pinning and removed-app
  // filtering silently drop that app. This pins the two lists together.
  it('accepts every registered app for dock pinning', () => {
    for (const id of registryIds) {
      expect(sanitizePreferences({ dockPinned: [id] }).dockPinned, id).toEqual([id]);
    }
  });

  it('accepts every non-protected registered app as removable', () => {
    const protectedApps: AppId[] = ['settings', 'app-center', 'browser', 'task-manager'];
    const removable = registryIds.filter((id) => !protectedApps.includes(id));
    const sanitized = sanitizePreferences({ removedApps: [...removable, ...protectedApps] });
    expect([...sanitized.removedApps].sort()).toEqual([...removable].sort());
  });

  it('keeps default dock pins inside the registry', () => {
    for (const id of defaultPreferences.dockPinned) {
      expect(registryIds).toContain(id);
    }
  });
});
