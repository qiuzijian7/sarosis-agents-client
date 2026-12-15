// Tool lookups on ctx.tools describe model entries. PtcToolRegistry.bindings() describes
// programs' tools and pins their identities for a ToolStep. Never enumerate host private fields.
const roots = new WeakMap();

export function rememberRoot(root) {
  const entry = root.get('run_code');
  roots.set(entry, root);
  return () => roots.delete(entry);
}

function registeredRoot(tools, scope) {
  for (let entry = tools.get?.('run_code', scope); entry; entry = entry.origin) {
    const root = roots.get(entry);
    if (root) return root;
  }
}

export function bindingsOf(tools, scope, step) {
  const root = registeredRoot(tools, scope);
  if (root) return root.bindings(scope, step);
  return tools.getAll?.(scope) ?? [];
}

export function bindingOf(tools, name, scope, step) {
  if (typeof tools.definitions === 'function') return tools.get(name, scope, step);
  const root = registeredRoot(tools, scope);
  return root ? root.bindings(scope, step).find(def => def.name === name) : tools.get?.(name, scope);
}

export function bindingView(tools) {
  return { definitions: (scope, step) => bindingsOf(tools, scope, step),
    get: (name, scope, step) => bindingOf(tools, name, scope, step) };
}
