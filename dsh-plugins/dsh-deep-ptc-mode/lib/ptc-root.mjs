// Mount the official PTC registry and retain its public binding view for this root's lifetime.
// The same program definition can be wrapped by the execution-host registry (origin chain).
import { importHost } from './host.mjs';
import { rememberRoot } from './bindings.mjs';

export const name = 'deep-ptc-program-registry';
export const inject = ['tools', 'systemPrompt', 'ptcRuntime'];

export async function apply(ctx, config) {
  const { PtcToolRegistry } = await importHost('@deepseek-ai/dsh-tool-registry-ptc');
  const root = new PtcToolRegistry(ctx, { name: 'run_code', config, host: 'bound' });
  ctx.effect(() => rememberRoot(root), 'Deep PTC: program bindings');
  root.mountRoot();
}
