// Remembers who is using this phone or computer, and holds the shared lists
// (employees, varieties, settings) loaded from the server.
// Only the chosen name is kept in the browser; all records live in Cloudflare.
// Administrators also keep a signed pass from the server after entering their
// password (the password itself is never stored).
const KEY = 'nursery.employeeId';
const ADMIN_KEY = 'nursery.adminToken';

function load(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export const session = {
  employeeId: Number(load(KEY)) || null,
  adminToken: load(ADMIN_KEY),
  employee: null,
  employees: [],
  varieties: [],
  settings: {},

  signIn(id, adminToken = null) {
    this.employeeId = id;
    this.adminToken = adminToken;
    try {
      localStorage.setItem(KEY, String(id));
      if (adminToken) localStorage.setItem(ADMIN_KEY, adminToken);
      else localStorage.removeItem(ADMIN_KEY);
    } catch {}
  },
  signOut() {
    this.employeeId = null;
    this.employee = null;
    this.adminToken = null;
    try {
      localStorage.removeItem(KEY);
      localStorage.removeItem(ADMIN_KEY);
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
