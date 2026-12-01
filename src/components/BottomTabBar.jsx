import { useState, useEffect } from 'react';
import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { usePagePrivacy } from '../lib/pagePrivacyContext';
import { pageKey } from '../lib/pagePrivacy';
import styles from './BottomTabBar.module.css';
import { useSharedWedding } from '../hooks/useSharedWedding';

const OWNER_EMAIL = 'baldaufdan@gmail.com';

// Inline stroke icons (no icon dependency). 24x24, currentColor.
const svg = (children) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>
);
const icons = {
  home: svg(<><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5" /></>),
  today: svg(<><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M3 9h18M8 2v4M16 2v4" /><circle cx="12" cy="15" r="1.6" fill="currentColor" stroke="none" /></>),
  calendar: svg(<><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M3 9h18M8 2v4M16 2v4" /></>),
  plans: svg(<><path d="M8 6h12M8 12h12M8 18h12" /><circle cx="3.5" cy="6" r="1.2" fill="currentColor" stroke="none" /><circle cx="3.5" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="3.5" cy="18" r="1.2" fill="currentColor" stroke="none" /></>),
  more: svg(<><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>),
  repeating: svg(<><path d="M17 2.5 20.5 6 17 9.5" /><path d="M3.5 12V9a3 3 0 0 1 3-3h14" /><path d="M7 21.5 3.5 18 7 14.5" /><path d="M20.5 12v3a3 3 0 0 1-3 3h-14" /></>),
  friends: svg(<><circle cx="9" cy="8" r="3.2" /><path d="M3.5 20a5.5 5.5 0 0 1 11 0" /><path d="M16 5.2a3.2 3.2 0 0 1 0 5.6M17.5 20a5.5 5.5 0 0 0-3-4.9" /></>),
  wedding: svg(<path d="M12 21s-7-4.6-9.3-9C1.2 9 2.6 5.5 6 5.5c2 0 3.2 1.2 4 2.4.8-1.2 2-2.4 4-2.4 3.4 0 4.8 3.5 3.3 6.5C19 16.4 12 21 12 21z" />),
  travel: svg(<><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M12 11v5" /></>),
  holidays: svg(<><rect x="3" y="8" width="18" height="5" rx="1" /><path d="M5 13v8h14v-8M12 8v13M12 8S9 3 6.5 4.5 9 8 12 8zM12 8s3-5 5.5-3.5S15 8 12 8z" /></>),
  // Two people, for the page of things to do with her.
  // A balance scale.
  prosCons: svg(<><path d="M12 4v16" /><path d="M8 20h8" /><path d="M5 7h14" /><path d="M5 7l-3 6a3 3 0 0 0 6 0z" /><path d="M19 7l-3 6a3 3 0 0 0 6 0z" /></>),
  joanne: svg(<><circle cx="9" cy="8" r="3.2" /><path d="M3.5 20a5.5 5.5 0 0 1 11 0" /><path d="M16 5.5a3 3 0 0 1 0 5.8" /><path d="M17.5 14.2a5.5 5.5 0 0 1 3 4.8" /></>),
  doctors: svg(<><path d="M6 3v5a5 5 0 0 0 10 0V3" /><path d="M11 13v3a4 4 0 0 0 8 0v-2" /><circle cx="19" cy="12" r="2.2" /></>),
  pto: svg(<><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18" /></>),
  admin: svg(<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" />),
  reachout: svg(<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />),
  expenses: svg(<><path d="M5 3h14v18l-2.5-1.5L14 21l-2-1.5L10 21l-2.5-1.5L5 21z" /><path d="M9 8h6M9 12h4" /></>),
  gear: svg(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></>),
};

export function BottomTabBar() {
  const { user, logOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [moreOpen, setMoreOpen] = useState(false);
  const isOwner = user?.email === OWNER_EMAIL;
  const privatePages = usePagePrivacy();
  // The owner sees every tab, including the ones they've hidden — that's how
  // they get back to a page to unhide it.
  const hiddenPages = isOwner || !privatePages ? {} : privatePages;
  // Someone the wedding is shared with gets its tab too (useSharedWedding).
  const sharedLook = useSharedWedding();
  const sharedWedding = !isOwner && sharedLook === true;

  useEffect(() => {
    document.body.classList.add('has-tabbar');
    return () => document.body.classList.remove('has-tabbar');
  }, []);

  // Reach Out leads the bar — it's the one tab with a daily deadline, so it gets
  // the easiest thumb reach. Owner-only, so everyone else still starts at Home.
  const primary = [
    ...(isOwner ? [{ to: '/reachout', label: 'Reach Out', icon: icons.reachout }] : []),
    { to: '/', label: 'Home', icon: icons.home, end: true },
    { to: '/calendar', label: 'Rally Cal', icon: icons.calendar },
    { to: '/plans', label: 'Plans', icon: icons.plans },
  ];
  const moreItems = [
    { to: '/friends', label: 'Friends', icon: icons.friends },
    { to: '/expenses', label: 'Trip Expenses', icon: icons.expenses },
    { to: '/recurring', label: 'Recurring', icon: icons.repeating },
    ...(sharedWedding ? [{ to: '/wedding', label: 'Wedding', icon: icons.wedding, shared: true }] : []),
    ...(isOwner ? [
      { to: '/wedding', label: 'Wedding', icon: icons.wedding },
      { to: '/travel-list', label: 'Travel List', icon: icons.travel },
      { to: '/pto', label: 'PTO', icon: icons.pto },
      { to: '/holidays', label: 'Holidays', icon: icons.holidays },
      { to: '/doctors', label: 'Doctors', icon: icons.doctors },
      { to: '/joanne', label: 'Joanne', icon: icons.joanne },
      { to: '/pros-cons', label: 'Pros & Cons', icon: icons.prosCons },
    ] : []),
  ];
  // Owner-only tools live behind the gear/Settings section of the sheet.
  const settingsItems = isOwner ? [
    { to: '/admin', label: 'Admin', icon: icons.admin },
  ] : [];
  // A page the owner has hidden shouldn't leave a tab behind that only leads to
  // "not available" — and the label alone would give away what's there.
  const visible = (items) => items.filter(i => i.shared || !hiddenPages[pageKey(i.to)]);
  const moreRoutes = [...visible(moreItems), ...visible(settingsItems)].map(i => i.to);
  const moreActive = moreOpen || moreRoutes.includes(location.pathname);

  async function handleSignOut() {
    setMoreOpen(false);
    await logOut();
    navigate('/login');
  }

  return (
    <>
      {moreOpen && <div className={styles.scrim} onClick={() => setMoreOpen(false)} />}
      {moreOpen && (
        <div className={styles.sheet} role="dialog" aria-label="More">
          <div className={styles.sheetHandle} />
          <div className={styles.sheetGrid}>
            {visible(moreItems).map(it => (
              <NavLink
                key={it.to}
                to={it.to}
                onClick={() => setMoreOpen(false)}
                className={({ isActive }) => isActive ? styles.sheetItemActive : styles.sheetItem}
              >
                <span className={styles.sheetIcon}>{it.icon}</span>
                {it.label}
              </NavLink>
            ))}
          </div>
          {visible(settingsItems).length > 0 && (
            <div className={styles.sheetSection}>
              <div className={styles.sheetSectionLabel}>
                <span className={styles.sheetSectionIcon}>{icons.gear}</span> Settings
              </div>
              <div className={styles.sheetGrid}>
                {visible(settingsItems).map(it => (
                  <NavLink
                    key={it.to}
                    to={it.to}
                    onClick={() => setMoreOpen(false)}
                    className={({ isActive }) => isActive ? styles.sheetItemActive : styles.sheetItem}
                  >
                    <span className={styles.sheetIcon}>{it.icon}</span>
                    {it.label}
                  </NavLink>
                ))}
              </div>
            </div>
          )}
          <div className={styles.sheetAccount}>
            <span className={styles.sheetEmail}>{user?.email}</span>
            <button type="button" className={styles.signOut} onClick={handleSignOut}>Sign out</button>
          </div>
        </div>
      )}

      <nav className={styles.tabbar} aria-label="Primary">
        {visible(primary).map(it => (
          <NavLink
            key={it.to}
            to={it.to}
            end={it.end}
            className={({ isActive }) => isActive ? styles.tabActive : styles.tab}
          >
            <span className={styles.tabIcon}>{it.icon}</span>
            <span className={styles.tabLabel}>{it.label}</span>
          </NavLink>
        ))}
        <button
          type="button"
          className={moreActive ? styles.tabActive : styles.tab}
          onClick={() => setMoreOpen(v => !v)}
          aria-expanded={moreOpen}
        >
          <span className={styles.tabIcon}>{icons.more}</span>
          <span className={styles.tabLabel}>More</span>
        </button>
      </nav>
    </>
  );
}
