// Phone numbers in the contact pop-ups: a country code and a formatted number.
// Pure; PhoneField.jsx draws it.
//
// The contact still holds one string. A US or Canadian number is saved without
// its +1, "(917) 555-0142", as they always have been here: events and imports
// match people on the digits, so adding a 1 would stop them matching, and
// everything that dials already takes a bare number as +1 (textDraft.js).
// Any other country is saved with its code, "+44 7911 123456".

export const HOME_CODE = '1';
// Not one of the countries below: the number is kept exactly as typed.
export const OTHER_CODE = '';

// `groups`: how the digits after the code are spaced; threes when not given.
export const COUNTRIES = [
  { code: '1', name: 'US / Canada' },
  { code: '54', name: 'Argentina', groups: [2, 4, 4] },
  { code: '61', name: 'Australia', groups: [3, 3, 3] },
  { code: '43', name: 'Austria', groups: [3, 3, 4] },
  { code: '32', name: 'Belgium', groups: [3, 2, 2, 2] },
  { code: '55', name: 'Brazil', groups: [2, 5, 4] },
  { code: '56', name: 'Chile', groups: [1, 4, 4] },
  { code: '86', name: 'China', groups: [3, 4, 4] },
  { code: '57', name: 'Colombia', groups: [3, 3, 4] },
  { code: '506', name: 'Costa Rica', groups: [4, 4] },
  { code: '385', name: 'Croatia', groups: [2, 3, 4] },
  { code: '420', name: 'Czechia', groups: [3, 3, 3] },
  { code: '45', name: 'Denmark', groups: [2, 2, 2, 2] },
  { code: '20', name: 'Egypt', groups: [3, 3, 4] },
  { code: '358', name: 'Finland', groups: [2, 3, 4] },
  { code: '33', name: 'France', groups: [1, 2, 2, 2, 2] },
  { code: '49', name: 'Germany', groups: [3, 4, 4] },
  { code: '30', name: 'Greece', groups: [3, 3, 4] },
  { code: '852', name: 'Hong Kong', groups: [4, 4] },
  { code: '36', name: 'Hungary', groups: [2, 3, 4] },
  { code: '354', name: 'Iceland', groups: [3, 4] },
  { code: '91', name: 'India', groups: [5, 5] },
  { code: '62', name: 'Indonesia', groups: [3, 4, 4] },
  { code: '353', name: 'Ireland', groups: [2, 3, 4] },
  { code: '972', name: 'Israel', groups: [2, 3, 4] },
  { code: '39', name: 'Italy', groups: [3, 3, 4] },
  { code: '81', name: 'Japan', groups: [2, 4, 4] },
  { code: '60', name: 'Malaysia', groups: [2, 4, 4] },
  { code: '52', name: 'Mexico', groups: [2, 4, 4] },
  { code: '31', name: 'Netherlands', groups: [1, 4, 4] },
  { code: '64', name: 'New Zealand', groups: [2, 3, 4] },
  { code: '47', name: 'Norway', groups: [3, 2, 3] },
  { code: '51', name: 'Peru', groups: [3, 3, 3] },
  { code: '63', name: 'Philippines', groups: [3, 3, 4] },
  { code: '48', name: 'Poland', groups: [3, 3, 3] },
  { code: '351', name: 'Portugal', groups: [3, 3, 3] },
  { code: '40', name: 'Romania', groups: [3, 3, 3] },
  { code: '65', name: 'Singapore', groups: [4, 4] },
  { code: '27', name: 'South Africa', groups: [2, 3, 4] },
  { code: '82', name: 'South Korea', groups: [2, 4, 4] },
  { code: '34', name: 'Spain', groups: [3, 3, 3] },
  { code: '46', name: 'Sweden', groups: [2, 3, 4] },
  { code: '41', name: 'Switzerland', groups: [2, 3, 2, 2] },
  { code: '886', name: 'Taiwan', groups: [3, 3, 3] },
  { code: '66', name: 'Thailand', groups: [2, 3, 4] },
  { code: '90', name: 'Turkey', groups: [3, 3, 4] },
  { code: '380', name: 'Ukraine', groups: [2, 3, 4] },
  { code: '971', name: 'UAE', groups: [2, 3, 4] },
  { code: '44', name: 'United Kingdom', groups: [4, 6] },
  { code: '84', name: 'Vietnam', groups: [2, 3, 4] },
];
const BY_CODE = new Map(COUNTRIES.map((c) => [c.code, c]));

export const digitsOf = (v) => String(v ?? '').replace(/\D/g, '');

/* The digits after the country code, without the prefix only used inside the
   country: 1 in the US, 0 nearly everywhere else (Italy's 0 is part of the number). */
function nationalDigits(code, text) {
  const d = digitsOf(text);
  if (code === HOME_CODE) return d.replace(/^1/, '');
  return code === '39' ? d : d.replace(/^0/, '');
}

/* The number as shown beside its country code. Works on a half-typed one, and
   never ends in punctuation, so Backspace always takes a digit. */
export function formatNational(code, text) {
  if (code === OTHER_CODE) return String(text ?? '');
  const d = nationalDigits(code, text);
  if (code === HOME_CODE) {
    if (d.length <= 3 || d.length > 10) return d;
    if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
    return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  }
  const out = [];
  let at = 0;
  for (const n of BY_CODE.get(code)?.groups || []) {
    if (at >= d.length) break;
    out.push(d.slice(at, at + n));
    at += n;
  }
  // Longer than usual: the extra digits stay on the last group.
  return out.join(' ') + d.slice(at);
}

/* A saved or pasted number as { code, text }. Anything that can't be read
   safely — an extension, a country not listed — is OTHER_CODE, as written. */
export function splitPhone(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return { code: HOME_CODE, text: '' };
  const other = { code: OTHER_CODE, text: value };
  if (/[^\d\s()+.\-\u00a0\u2010-\u2015/]/.test(value)) return other;
  const d = digitsOf(value);
  if (value.startsWith('+')) {
    // No calling code starts with another, so at most one fits.
    const country = COUNTRIES.find((c) => d.startsWith(c.code));
    if (!country) return other;
    return { code: country.code, text: formatNational(country.code, d.slice(country.code.length)) };
  }
  if (d.length === 7) return { code: HOME_CODE, text: `${d.slice(0, 3)}-${d.slice(3)}` };
  if (d.length === 10 || (d.length === 11 && d.startsWith('1'))) return { code: HOME_CODE, text: formatNational(HOME_CODE, d) };
  return other;
}

/* What to save for a country code and what's in the box. */
export function joinPhone(code, text) {
  const shown = String(text ?? '').trim();
  if (code === OTHER_CODE || code === HOME_CODE || !shown) return shown;
  return `+${code} ${shown}`;
}
