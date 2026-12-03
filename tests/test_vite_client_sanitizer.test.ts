import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeViteClientForDisabledHmr } from '../server/utils/viteClientSanitizer';

test('sanitizeViteClientForDisabledHmr removes top-level transport.connect while preserving exports and style helpers', () => {
  const sampleClient = `
    let bundledDevClient;
    transport.connect(createHMRHandler(handleMessage));
    setupForwardConsoleHandler(transport, forwardConsole);
    function updateStyle(id, content) { return id + content; }
    export { ErrorOverlay, createHotContext, injectQuery, removeStyle, updateStyle };
  `;

  const sanitized = sanitizeViteClientForDisabledHmr(sampleClient);

  assert.equal(sanitized.includes('transport.connect(createHMRHandler(handleMessage))'), false);
  assert.ok(sanitized.includes('/* HMR disabled */ void 0;'));
  assert.ok(sanitized.includes('function updateStyle(id, content)'));
  assert.ok(sanitized.includes('export { ErrorOverlay, createHotContext, injectQuery, removeStyle, updateStyle };'));
});
