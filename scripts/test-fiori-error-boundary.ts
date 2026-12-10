import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import esbuild from 'esbuild';
import fs from 'node:fs';
import { FioriErrorBoundary, FioriErrorBoundaryScope } from '../src/components/fiori/ui/FioriErrorBoundary';

/**
 * Browser installation requirement:
 *   npx playwright install chromium
 *
 * When running in container environments with pre-provisioned Playwright binaries
 * (e.g., /ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell) or
 * an explicit PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH override, resolve the binary cleanly.
 */
function resolveChromiumExecutablePath(browserType: { executablePath: () => string }): string | undefined {
  const envPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (envPath && fs.existsSync(envPath)) {
    return envPath;
  }

  try {
    const defaultPath = browserType.executablePath();
    if (defaultPath && fs.existsSync(defaultPath)) {
      return undefined; // Let Playwright use its default installed browser
    }
  } catch {
    // Fall through to container binary probe
  }

  const preinstalledCandidates = [
    '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ];
  for (const candidate of preinstalledCandidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

async function runRealDomReconciliationTest(): Promise<void> {
  // Use esbuild (already in project dependencies) to bundle a self-contained React 19 DOM test harness
  // and execute it inside a real headless Chromium browser DOM via Playwright.
  const pwModName = 'playwright';
  const { chromium } = await import(pwModName);
  const executablePath = resolveChromiumExecutablePath(chromium);

  const entrySource = `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { FioriErrorBoundary } from './src/components/fiori/ui/FioriErrorBoundary';

    function VolatileChild({ shouldThrow }: { shouldThrow: boolean }) {
      if (shouldThrow) {
        throw new Error('SENSITIVE_DB_SECRET_STACK_999_DO_NOT_LEAK');
      }
      return React.createElement('div', { id: 'recovered-live-child' }, 'زیرماژول با موفقیت بازیابی شد');
    }

    function Harness() {
      const [shouldThrow, setShouldThrow] = useState(true);
      const [resetKey, setResetKey] = useState('route-1');

      (window as any).__testControls = {
        fixChild: () => setShouldThrow(false),
        breakChild: () => setShouldThrow(true),
        changeResetKey: (nextKey: string) => {
          setShouldThrow(false);
          setResetKey(nextKey);
        },
      };

      return React.createElement(
        FioriErrorBoundary,
        {
          scope: 'module',
          moduleName: 'تست آشتی واقعی React DOM',
          resetKey,
        },
        React.createElement(VolatileChild, { shouldThrow })
      );
    }

    const container = document.getElementById('root')!;
    const root = createRoot(container);
    root.render(React.createElement(Harness));
  `;

  const buildResult = await esbuild.build({
    stdin: {
      contents: entrySource,
      resolveDir: process.cwd(),
      sourcefile: 'error-boundary-dom-harness.tsx',
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
  });

  const bundleCode = buildResult.outputFiles[0].text;
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  try {
    const page = await browser.newPage();
    await page.setContent('<!DOCTYPE html><html><body><div id="root"></div></body></html>');
    await page.addScriptTag({ content: bundleCode });

    // 1. Child throws during initial React render -> FioriErrorBoundary catches via real React reconciler
    await page.waitForSelector('[data-error-boundary-fallback="true"]', { timeout: 5000 });
    const fallbackScope = await page.getAttribute('[data-error-boundary-fallback="true"]', 'data-error-boundary-scope');
    assert.equal(fallbackScope, 'module', 'Expected real DOM fallback scope to be "module"');

    const bodyHtml = await page.innerHTML('body');
    assert.ok(
      !bodyHtml.includes('SENSITIVE_DB_SECRET_STACK_999_DO_NOT_LEAK'),
      'Real DOM must NEVER contain raw error message or sensitive stack details'
    );
    assert.ok(
      bodyHtml.includes('تست آشتی واقعی React DOM'),
      'Real DOM fallback must display the localized module name'
    );

    // 2. Fix child state and click Retry button in real DOM -> boundary resets and remounts child
    await page.evaluate(() => (window as any).__testControls.fixChild());
    await page.click('[data-error-boundary-action="retry"]');
    await page.waitForSelector('#recovered-live-child', { timeout: 5000 });
    const recoveredText = await page.textContent('#recovered-live-child');
    assert.equal(recoveredText, 'زیرماژول با موفقیت بازیابی شد', 'Expected child to render after retry click');

    // 3. Trigger throw again, then change resetKey prop -> boundary automatically recovers on route change
    await page.evaluate(() => (window as any).__testControls.breakChild());
    await page.waitForSelector('[data-error-boundary-fallback="true"]', { timeout: 5000 });
    await page.evaluate(() => (window as any).__testControls.changeResetKey('route-2'));
    await page.waitForSelector('#recovered-live-child', { timeout: 5000 });
  } finally {
    await browser.close();
  }
}

async function runTests() {
  let passed = 0;

  // 1. Healthy child renders normally without fallback
  {
    const html = renderToStaticMarkup(
      React.createElement(
        FioriErrorBoundary,
        { scope: 'module', moduleName: 'ماژول آزمایشی' },
        React.createElement('div', { id: 'healthy-child' }, 'محتوای عادی ماژول')
      )
    );
    assert.ok(html.includes('healthy-child'), 'Expected healthy child to render');
    assert.ok(html.includes('محتوای عادی ماژول'), 'Expected child text to render');
    assert.ok(!html.includes('data-error-boundary-fallback="true"'), 'Fallback must not render when healthy');
    passed++;
  }

  // 2. Fallback rendering across app, module, and widget scopes (without leaking stack traces)
  {
    const scopes: FioriErrorBoundaryScope[] = ['app', 'module', 'widget'];
    const secretStackMarker = 'SUPER_SECRET_PRISMA_STACK_TRACE_LINE_999';

    for (const scope of scopes) {
      const instance = new FioriErrorBoundary({
        scope,
        moduleName: 'کلاف‌های ساپکو',
        children: React.createElement('div', null, 'child'),
      });
      const derived = FioriErrorBoundary.getDerivedStateFromError();
      instance.state = { ...instance.state, ...derived };

      const fallbackElement = instance.render();
      const html = renderToStaticMarkup(fallbackElement as React.ReactElement);

      assert.ok(html.includes('data-error-boundary-fallback="true"'), `[${scope}] fallback marker missing`);
      assert.ok(html.includes(`data-error-boundary-scope="${scope}"`), `[${scope}] scope attribute missing`);
      assert.ok(html.includes('data-error-boundary-action="retry"'), `[${scope}] retry button missing`);
      assert.ok(html.includes('تلاش مجدد'), `[${scope}] Persian retry label missing`);
      assert.ok(html.includes('KPIMS-'), `[${scope}] incident code missing`);
      assert.ok(!html.includes(secretStackMarker), `[${scope}] must never expose raw stack/secret`);

      if (scope === 'widget') {
        assert.ok(!html.includes('data-error-boundary-action="home"'), '[widget] should stay compact without home button');
      } else {
        assert.ok(html.includes('data-error-boundary-action="home"'), `[${scope}] home recovery button missing`);
      }

      if (scope === 'app') {
        assert.ok(html.includes('data-error-boundary-action="reload"'), '[app] reload button missing');
      }
    }
    passed++;
  }

  // 3. componentDidCatch logs via console.error and guards against throwing onError callbacks
  {
    const loggedCalls: unknown[][] = [];
    const originalConsoleError = console.error;
    console.error = (...args: unknown[]) => {
      loggedCalls.push(args);
    };

    try {
      let observerCalled = false;
      const instance = new FioriErrorBoundary({
        scope: 'module',
        moduleName: 'تست خطا',
        onError: () => {
          observerCalled = true;
          throw new Error('Observer failure must not crash boundary');
        },
        children: React.createElement('div', null, 'child'),
      });
      instance.state = { ...instance.state, ...FioriErrorBoundary.getDerivedStateFromError() };
      instance.componentDidCatch(new Error('Controlled synthetic test crash'), {
        componentStack: '\n    at CrashComponent\n    at FioriErrorBoundary',
      });

      assert.equal(observerCalled, true, 'Expected onError callback to be invoked');
      assert.equal(loggedCalls.length, 1, 'Expected exactly one diagnostic console.error call');
      assert.equal(loggedCalls[0][0], '[KPIMS ErrorBoundary]');
    } finally {
      console.error = originalConsoleError;
    }
    passed++;
  }

  // 4. Route resetKey change automatically clears error state
  {
    let lastStateUpdate: Partial<{ hasError: boolean; incidentCode: string; retryCounter: number }> | null = null;
    const instance = new FioriErrorBoundary({
      scope: 'module',
      resetKey: 'tab-b',
      children: React.createElement('div', null, 'child'),
    });
    instance.state = { hasError: true, incidentCode: 'KPIMS-101010', retryCounter: 0 };
    instance.setState = ((updater: any) => {
      lastStateUpdate = typeof updater === 'function' ? updater(instance.state, instance.props) : updater;
      instance.state = { ...instance.state, ...(lastStateUpdate || {}) };
    }) as any;

    instance.componentDidUpdate({
      scope: 'module',
      resetKey: 'tab-a',
      children: React.createElement('div', null, 'child'),
    });

    assert.equal(instance.state.hasError, false, 'Expected hasError to reset when resetKey changes');
    assert.equal(instance.state.incidentCode, '', 'Expected incidentCode to clear on reset');
    passed++;
  }

  // 5. Retry and Go Home handlers recover state cleanly and tolerate throwing callbacks
  {
    let retryCalled = 0;
    let homeCalled = 0;
    const instance = new FioriErrorBoundary({
      scope: 'module',
      onRetry: () => {
        retryCalled++;
        throw new Error('onRetry threw unexpectedly');
      },
      onGoHome: () => {
        homeCalled++;
        throw new Error('onGoHome threw unexpectedly');
      },
      children: React.createElement('div', null, 'recovered'),
    });
    instance.setState = ((updater: any) => {
      const next = typeof updater === 'function' ? updater(instance.state, instance.props) : updater;
      instance.state = { ...instance.state, ...(next || {}) };
    }) as any;

    instance.state = { hasError: true, incidentCode: 'KPIMS-112233', retryCounter: 0 };
    (instance as any).handleRetry();
    assert.equal(instance.state.hasError, false, 'Expected handleRetry to clear error state');
    assert.equal(instance.state.retryCounter, 1, 'Expected retryCounter to increment for clean remount');
    assert.equal(retryCalled, 1, 'Expected onRetry callback to execute');

    instance.state = { hasError: true, incidentCode: 'KPIMS-445566', retryCounter: 1 };
    (instance as any).handleGoHome();
    assert.equal(instance.state.hasError, false, 'Expected handleGoHome to clear error state');
    assert.equal(instance.state.retryCounter, 2, 'Expected retryCounter to increment on go home');
    assert.equal(homeCalled, 1, 'Expected onGoHome callback to execute');
    passed++;
  }

  // 6. Real React 19 DOM rendering & reconciliation test in headless Chromium (L-04)
  {
    await runRealDomReconciliationTest();
    passed++;
  }

  console.log(`PASS: All ${passed} FioriErrorBoundary verification suites (including real React 19 DOM reconciliation) passed.`);
}

runTests().catch(err => {
  console.error('FAIL:', err);
  process.exit(1);
});
