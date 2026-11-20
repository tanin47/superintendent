const isMac = navigator.userAgent.includes('Mac');

const MAC_SYMBOLS: Record<string, string> = { Mod: '⌘', Alt: '⌥', Shift: '⇧', Enter: '↵' };
const OTHER_NAMES: Record<string, string> = { Mod: 'Ctrl' };

export function shortcutLabel(...keys: string[]): string {
  if (isMac) return keys.map((key) => MAC_SYMBOLS[key] ?? key).join('');
  return keys.map((key) => OTHER_NAMES[key] ?? key).join('+');
}
