import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './contexts/AuthContext';
import { LoginPage } from './components/LoginPage';
import { DashboardPage } from './components/DashboardPage';
import { EventDetail } from './components/EventDetail';
import { TripDetail } from './components/TripDetail';
import { CalendarView } from './components/CalendarView';
import { Plans } from './components/Plans';
import { InvitePage } from './components/InvitePage';
import { PollPage } from './components/PollPage';
import { SecretSantaReveal } from './components/SecretSantaReveal';
import { WishlistPage } from './components/WishlistPage';
import { BoatDayPage } from './components/BoatDayPage';
import { FoodPage } from './components/FoodPage';
import { FriendsPage } from './components/FriendsPage';
import { SharePage } from './components/SharePage';
import { WeddingPage } from './components/WeddingPage';
import { TravelListPage } from './components/TravelListPage';
import { HolidaysPage } from './components/HolidaysPage';
import { RecurringPage } from './components/RecurringPage';
import { PTOPage } from './components/PTOPage';
import { DoctorsPage } from './components/DoctorsPage';
import { ProsConsPage } from './components/ProsConsPage';
import { JoannePage } from './components/JoannePage';
import { VotingPage } from './components/VotingPage';
import { AdminPage } from './components/AdminPage';
import { ReachOutPage } from './components/ReachOutPage';
import { SportsPage } from './components/SportsPage';
import { ExpensesPage } from './components/ExpensesPage';
// Today is now a subtab of Plans; keep its old URL working via redirect below.
import { NavBar } from './components/NavBar';
import { BottomTabBar } from './components/BottomTabBar';
import { InstallPrompt } from './components/InstallPrompt';
import { UpdateBanner } from './components/UpdateBanner';
import { GoogleCalendarAutoSyncRunner } from './hooks/useGoogleCalendarAutoSync';
import { ReachOutBadgeRunner } from './hooks/useReachOutBadge';
import { PushRegistrationRunner } from './hooks/usePushRegistration';
import { NativeLandingRunner } from './hooks/useNativeLanding';
import { useShareDeepLink } from './hooks/useShareDeepLink';
import { PagePrivacyProvider } from './components/PagePrivacyProvider';
import { usePagePrivacy } from './lib/pagePrivacyContext';
import { PagePrivacyToggle } from './components/PagePrivacyToggle';
import { isOwnerEmail, pageKey } from './lib/pagePrivacy';
import { useSharedWedding } from './hooks/useSharedWedding';

const centered = { display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', color: 'var(--color-text-muted)' };

/* Signed in, and allowed to see this particular page.

   The owner can mark any page private (see PagePrivacyToggle); everyone else
   gets a flat "not available" here rather than a redirect, so a stale link
   doesn't silently dump someone on the dashboard wondering what happened. The
   wording deliberately says nothing about what the page is. */
function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();
  const { pathname } = useLocation();
  const privatePages = usePagePrivacy();
  // The wedding, shared with someone, is theirs to open even while the page is private.
  const sharedWedding = useSharedWedding();
  const key = pageKey(pathname);

  if (loading) return <div style={centered}>Loading...</div>;
  if (!user) return <Navigate to="/login" replace />;

  if (!isOwnerEmail(user.email) && !(key === 'wedding' && sharedWedding === true)) {
    if (key === 'wedding' && sharedWedding === null) return <div style={centered}>Loading...</div>;
    // null means the config hasn't arrived. Hold rather than render the page,
    // otherwise a private page is briefly visible to everyone on every load.
    if (privatePages === null) return <div style={centered}>Loading...</div>;
    if (privatePages[key]) {
      return (
        <div style={{ ...centered, flexDirection: 'column', gap: '0.5rem', padding: '2rem', textAlign: 'center' }}>
          <div style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--color-text)' }}>This page isn’t available</div>
          <div style={{ fontSize: '0.88rem' }}>Ask Dan if you think you should have access.</div>
        </div>
      );
    }
  }
  return children;
}

export default function App() {
  const { user, loading } = useAuth();
  const { pathname } = useLocation();
  useShareDeepLink();
  // The Secret Santa reveal and wishlist pages stand alone: a guest who
  // happens to be signed in gets no menu, tab bar or install prompt around them.
  const chrome = !!user && pathname !== '/santa' && !pathname.startsWith('/wishlist/');

  if (loading) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', color: 'var(--color-text-muted)', gap: '1rem' }}>
        <div style={{ fontSize: '1.5rem', fontWeight: 700, color: 'var(--color-accent)' }}>Rally</div>
        <div>Loading...</div>
        <button onClick={() => window.location.href = '/login'} style={{ marginTop: '1rem', padding: '0.5rem 1.5rem', border: '1px solid var(--color-border)', borderRadius: '8px', background: 'var(--color-surface)', cursor: 'pointer', fontFamily: 'inherit', fontSize: '0.85rem' }}>
          Go to Login
        </button>
      </div>
    );
  }

  return (
    <PagePrivacyProvider>
      {chrome && <NavBar />}
      {chrome && <BottomTabBar />}
      {user && <GoogleCalendarAutoSyncRunner />}
      {user && <ReachOutBadgeRunner />}
      {user && <PushRegistrationRunner />}
      {user && <NativeLandingRunner />}
      {chrome && <InstallPrompt />}
      <UpdateBanner />
      <Routes>
        <Route path="/login" element={user ? <Navigate to="/" replace /> : <LoginPage />} />
        <Route path="/invite/:token" element={<InvitePage />} />
        <Route path="/poll/:eventId" element={<PollPage />} />
        <Route path="/santa" element={<SecretSantaReveal />} />
        <Route path="/wishlist/:eventId" element={<WishlistPage />} />
        <Route path="/boat/:eventId" element={<BoatDayPage />} />
        <Route path="/food/:eventId" element={<FoodPage />} />
        <Route path="/" element={<ProtectedRoute><DashboardPage /></ProtectedRoute>} />
        <Route path="/today" element={<Navigate to="/plans?view=today" replace />} />
        <Route path="/calendar" element={<ProtectedRoute><CalendarView /></ProtectedRoute>} />
        <Route path="/plans" element={<ProtectedRoute><Plans /></ProtectedRoute>} />
        <Route path="/recurring" element={<ProtectedRoute><RecurringPage /></ProtectedRoute>} />
        <Route path="/voting" element={<ProtectedRoute><VotingPage /></ProtectedRoute>} />
        <Route path="/friends" element={<ProtectedRoute><FriendsPage /></ProtectedRoute>} />
        <Route path="/expenses" element={<ProtectedRoute><ExpensesPage /></ProtectedRoute>} />
        <Route path="/wedding" element={<ProtectedRoute><WeddingPage /></ProtectedRoute>} />
        <Route path="/travel-list" element={<ProtectedRoute><TravelListPage /></ProtectedRoute>} />
        <Route path="/holidays" element={<ProtectedRoute><HolidaysPage /></ProtectedRoute>} />
        <Route path="/pto" element={<ProtectedRoute><PTOPage /></ProtectedRoute>} />
        <Route path="/doctors" element={<ProtectedRoute><DoctorsPage /></ProtectedRoute>} />
        <Route path="/joanne" element={<ProtectedRoute><JoannePage /></ProtectedRoute>} />
        <Route path="/pros-cons" element={<ProtectedRoute><ProsConsPage /></ProtectedRoute>} />
        <Route path="/reachout" element={<ProtectedRoute><ReachOutPage /></ProtectedRoute>} />
        <Route path="/sports" element={<ProtectedRoute><SportsPage /></ProtectedRoute>} />
        <Route path="/admin" element={<ProtectedRoute><AdminPage /></ProtectedRoute>} />
        <Route path="/share" element={<SharePage />} />
        <Route path="/event/:eventId" element={<ProtectedRoute><EventDetail /></ProtectedRoute>} />
        <Route path="/trip/:tripId" element={<ProtectedRoute><TripDetail /></ProtectedRoute>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      {/* Owner-only, and it renders nothing for anyone else — so the ability to
          hide pages isn't advertised to the people it hides them from. */}
      {user && <PagePrivacyToggle />}
    </PagePrivacyProvider>
  );
}
