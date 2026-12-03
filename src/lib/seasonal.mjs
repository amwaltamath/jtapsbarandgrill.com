/**
 * Seasonal site features (snowfall, promos). Set SNOW_FORCE_ENABLED to false to
 * turn off snow sitewide regardless of date. Season runs through Jan 6 (US Eastern).
 */
export const SNOW_FORCE_ENABLED = true;

const SNOW_EXCLUDED_PREFIXES = [
  '/admin',
  '/dashboard',
  '/login',
  '/loyalty-card',
  '/beer-menu-tv',
];

export function isSnowSeasonActive(now = new Date()) {
  if (!SNOW_FORCE_ENABLED) return false;
  const et = getEasternParts(now);
  // Roughly Nov 15 – Jan 6: active from Nov 15 through end of Jan 6
  if (et.month === 10 && et.day >= 15) return true; // Nov
  if (et.month === 11) return true; // Dec
  if (et.month === 0 && et.day <= 6) return true; // Jan 1–6
  return false;
}

export function isSnowAllowedPath(pathname) {
  const normalized = (pathname || '/').replace(/\/+$/, '') || '/';
  return !SNOW_EXCLUDED_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

function getEasternParts(date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get('year'), month: get('month') - 1, day: get('day') };
}