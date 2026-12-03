/**
 * When HMR is disabled (`DISABLE_HMR=true`), Vite 8's middleware still serves `/@vite/client`
 * with an unguarded `transport.connect(createHMRHandler(handleMessage))` call that tries
 * to open a WebSocket on port 24678 and throws an unhandled Promise rejection
 * ("WebSocket closed without opened.") in reverse-proxied / single-port environments.
 *
 * Stripping only that top-level connect call preserves all CSS/module runtime exports
 * (`updateStyle`, `removeStyle`, `createHotContext`, `injectQuery`, `ErrorOverlay`)
 * while completely preventing stray WebSocket errors.
 */
const VITE_CLIENT_HMR_CONNECT_RE =
  /\btransport\.connect\(\s*createHMRHandler\(\s*handleMessage\s*\)\s*\)\s*;?/g;

export function sanitizeViteClientForDisabledHmr(code: string): string {
  return code.replace(VITE_CLIENT_HMR_CONNECT_RE, '/* HMR disabled */ void 0;');
}
