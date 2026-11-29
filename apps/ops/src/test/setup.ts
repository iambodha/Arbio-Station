// Test-only setup. Component tests (jsdom) get RTL cleanup and a clean storage per test.
import { afterEach } from 'vitest';

if (typeof document !== 'undefined') {
  const { cleanup, configure } = await import('@testing-library/react');
  // Full-app renders chain several fake requests; give them room on a busy CI machine.
  configure({ asyncUtilTimeout: 5000 });
  afterEach(() => {
    cleanup();
    try {
      localStorage.clear();
    } catch {
      // no storage in this environment
    }
  });
}
