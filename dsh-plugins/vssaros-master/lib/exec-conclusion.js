import path from 'node:path';

// Keep the complete diagram below the execution preset’s 8192-character pruning threshold.
const MAX_SVG_CHARS = 7000;

export function hasProtectedConclusionAttachment(exec, result, decision, roots, pathImpl = path) {
  if (exec?.name !== 'present' || result?.isError || decision?.kind === 'block') return false;
  const isProtected = file => roots.some(root => {
    const relative = pathImpl.relative(root, file);
    return !relative || relative !== '..' && !relative.startsWith('..' + pathImpl.sep) && !pathImpl.isAbsolute(relative);
  });
  for (const value of [result?.value, decision?.value]) {
    if (Array.isArray(value?.files) && value.files.some(file => typeof file?.path === 'string' && isProtected(file.path))) return true;
  }
  return false;
}

export function conclusionSvg(role, exec, result, decision) {
  if (decision && (decision.kind !== 'accept' || Object.hasOwn(decision, 'value'))) return undefined;
  if (role !== 'exec' || exec?.name !== 'render_diagram' || exec.arguments?.includeSvg !== true
      || exec.arguments?.saveTo || result?.isError || result?.value?.ok !== true) return undefined;
  const svg = result.value.svg;
  if (typeof svg !== 'string' || svg.length > MAX_SVG_CHARS || !/^<svg(?:\s|>)/u.test(svg)
      || !svg.endsWith('</svg>')) return undefined;
  return svg;
}
