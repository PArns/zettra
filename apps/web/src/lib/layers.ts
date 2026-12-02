/**
 * The stack of open layers (dialogs, menus, popovers, the "+" sheet). Escape belongs to the
 * topmost one only, and global shortcuts stay quiet while any layer is open.
 */
const stack: object[] = [];

export function pushLayer(): object {
  const token = {};
  stack.push(token);
  return token;
}

export function popLayer(token: object): void {
  const i = stack.indexOf(token);
  if (i >= 0) stack.splice(i, 1);
}

export function isTopLayer(token: object): boolean {
  return stack[stack.length - 1] === token;
}

export function anyLayerOpen(): boolean {
  return stack.length > 0;
}
