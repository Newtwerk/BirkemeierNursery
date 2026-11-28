// Remembers who is using this phone or computer, and holds the shared lists
// (employees, varieties, settings) loaded from the server.
// Only the chosen name is kept in the browser; all records live in Cloudflare.
const KEY = 'nursery.employeeId';

function load() {
  try {
    return Number(localStorage.getItem(KEY)) || null;
  } catch {
    return null;
  }
}

export const session = {
  employeeId: load(),
  employee: null,
  employees: [],
  varieties: [],
  settings: {},

  signIn(id) {
    this.employeeId = id;
    try {
      localStorage.setItem(KEY, String(id));
    } catch {}
  },
  signOut() {
    this.employeeId = null;
    this.employee = null;
    try {
      localStorage.removeItem(KEY);
    } catch {}
  },
  can(permission) {
    const e = this.employee;
    return !!e && (!!e.is_admin || (permission !== 'is_admin' && !!e[permission]));
  },
  variety(id) {
    return this.varieties.find((v) => v.id === Number(id));
  },
  activeVarieties() {
    return this.varieties.filter((v) => v.active);
  },
  boxSizeChoices() {
    return String(this.settings.box_size_choices || '500,600')
      .split(',')
      .map(Number)
      .filter((n) => n > 0);
  },
};
