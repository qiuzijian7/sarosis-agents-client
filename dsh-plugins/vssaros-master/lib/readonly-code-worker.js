import { parentPort, workerData } from 'node:worker_threads';
import { newAsyncRuntime } from 'quickjs-emscripten';
const rt = await newAsyncRuntime();
rt.setMemoryLimit(8 * 1024 * 1024);
rt.setMaxStackSize(256 * 1024);
const vm = rt.newContext();
let sequence = 0;
try {
  const bindings = vm.newObject();
  try {
    for (const name of ['read', 'grep']) {
      const fn = vm.newAsyncifiedFunction(name, async (...args) => {
        if (args.length !== (name === 'read' ? 1 : 2) || args.some(arg => vm.typeof(arg) !== 'string')) throw new Error('Expected string arguments');
        const id = ++sequence;
        const values = args.map(arg => vm.getString(arg));
        const result = await new Promise(resolve => {
          function receive(message) {
            if (message.id !== id) return;
            parentPort.off('message', receive);
            resolve(message);
          }
          parentPort.on('message', receive);
          parentPort.postMessage({ name, values, id });
        });
        if (result.error) throw new Error(result.error);
        return vm.newString(result.text);
      });
      try { vm.setProp(bindings, name, fn); } finally { fn.dispose(); }
    }
    vm.setProp(vm.global, 'tools', bindings);
  } finally { bindings.dispose(); }
  const result = await vm.evalCodeAsync(workerData.code);
  if (result.error) {
    result.error.dispose();
    throw new Error('Script failed (invalid code, denied operation or engine limit)');
  }
  try {
    if (vm.typeof(result.value) !== 'string') throw new Error('Script must end with a string expression');
    const output = vm.getString(result.value);
    if (Buffer.byteLength(output) > workerData.maxOutput) throw new Error('Output limit exceeded');
    parentPort.postMessage({ output });
  } finally { result.value.dispose(); }
} catch (error) {
  parentPort.postMessage({ error: String(error.message).slice(0, 240) });
} finally { vm.dispose(); rt.dispose(); parentPort.close(); }
