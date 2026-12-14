// The control PIN is remembered per device (kept in the browser's localStorage).
const KEY = 'control-pin';
export function getPin() { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } }
export function setPin(pin) { try { localStorage.setItem(KEY, pin); } catch {} }
export function clearPin() { try { localStorage.removeItem(KEY); } catch {} }
