// Recently-visited tracking for the dashboard, per browser (like the other
// per-device prefs in App.tsx). Boards themselves never touch browser
// storage; this is only "which boards did I open here, when".
const KEY = "boards.visited";

export function loadVisits(): Record<string, number> {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, t]) => typeof t === "number" && Number.isFinite(t)));
  } catch {
    return {};
  }
}

export function recordVisit(id: string) {
  try {
    const visits = loadVisits();
    visits[id] = Date.now();
    localStorage.setItem(KEY, JSON.stringify(visits));
  } catch {
    // private mode: recents just do not stick
  }
}
