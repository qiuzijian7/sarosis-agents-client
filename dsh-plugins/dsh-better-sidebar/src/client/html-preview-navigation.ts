/** A fresh opaque-origin frame receives current-document route metadata and a
 * browser gesture handler. It never navigates the original file route. */
export function prepareHtmlNavigation(currentPath: string, directory: string): string {
  const e = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${e(currentPath)}"><a data-dsh-reference data-dsh-local-reference="${e(directory)}" href="${e(currentPath)}" hidden></a>`
}
