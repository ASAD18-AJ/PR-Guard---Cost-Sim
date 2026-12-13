export function workspacePath(demo: boolean, path = '') {
  return (demo ? '/demo' : '/dashboard') + path
}
