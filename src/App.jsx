import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation, useParams } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from '@/components/ui/sonner';
// The Drive upload pill: a gallery's photos keep uploading while the owner moves between pages (0109).
import DriveUploadPill from '@/components/DriveUploadPill';
import { ConfirmHost, GalleryConfirmBridge } from '@/components/ui/confirm-dialog';
import { queryClientInstance } from '@/lib/query-client';
import { AuthProvider, useAuth } from '@/lib/SupabaseAuthContext';
import { isAdmin, isLeadCoordinator, isPhotographerRole, isAlbumManagerRole, isEditorRole } from '@/lib/permissions';
import UserNotRegisteredError from '@/components/UserNotRegisteredError';
import AuthConnectionError from '@/components/AuthConnectionError';
import PageNotFound from '@/lib/PageNotFound';
import Layout from './pages/Layout';

// PERF: every page below used to be a static import, so visiting any single route
// (including the two public, unauthenticated ones hit by couples with no login --
// ContractPage and EventQuestionnaire) downloaded one ~2.9MB JS bundle containing the
// entire admin app (Dashboard, Reports, Settings, every automation page, etc.) plus
// heavy libs like jsPDF/html2canvas that only ContractPage actually uses. React.lazy
// below turns each page into its own chunk, fetched only when that route is visited --
// most importantly, this means the public contract-signing/questionnaire links (the
// same flow that had the html2canvas hang bug) no longer pull in unrelated admin code,
// which meaningfully cuts load time+memory pressure on the slower mobile networks/older
// phones those pages are actually used from.
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Leads = lazy(() => import('./pages/Leads'));
const Calendar = lazy(() => import('./pages/Calendar'));
const Events = lazy(() => import('./pages/Events'));
const Packages = lazy(() => import('./pages/Packages'));
const TeamMembers = lazy(() => import('./pages/TeamMembers'));
const StaffScheduling = lazy(() => import('./pages/StaffScheduling'));
const ProgressStatus = lazy(() => import('./pages/ProgressStatus'));
const VideoEditing = lazy(() => import('./pages/VideoEditing'));
const EditorPortal = lazy(() => import('./pages/EditorPortal'));
const PhotographerPortal = lazy(() => import('./pages/PhotographerPortal'));
const Reports = lazy(() => import('./pages/Reports'));
const Payments = lazy(() => import('./pages/Payments'));
const AllInvoicesPage = lazy(() => import('./pages/AllInvoicesPage'));
// Every transfer to a team member with the invoice that closes it (2026-11-02; 0106).
const StaffInvoices = lazy(() => import('./pages/StaffInvoices'));
const Expenses = lazy(() => import('./pages/Expenses'));
const ContractPage = lazy(() => import('./pages/ContractPage'));
const EventQuestionnaire = lazy(() => import('./pages/EventQuestionnaire'));
const Login = lazy(() => import('./pages/Login'));
const AcceptInvite = lazy(() => import('./pages/AcceptInvite'));
const Settings = lazy(() => import('./pages/Settings'));
const AutomationsDashboard = lazy(() => import('./pages/AutomationsDashboard'));
const GoogleCalendarSync = lazy(() => import('./pages/GoogleCalendarSync'));
const AutomationLogs = lazy(() => import('./pages/AutomationLogs'));
const PendingApprovals = lazy(() => import('./pages/PendingApprovals'));
const SystemAdvisor = lazy(() => import('./pages/SystemAdvisor'));
const BotControlCenter = lazy(() => import('./pages/BotControlCenter'));
// "אווירה צ'אט" (2026-10-05): the WhatsApp inbox as its own app — no system sidebar,
// installable on the iPhone home screen (chat.html + public/manifest-chat.json).
const ChatApp = lazy(() => import('./pages/chat/ChatApp'));
const Guide = lazy(() => import('./pages/Guide'));
const MyEvents = lazy(() => import('./pages/MyEvents'));

// WhatsApp inbox (migration 0054_whatsapp_bot.sql) -- every conversation the studio's
// WhatsApp number is having, recorded by the whatsapp-webhook Edge Function. Reachable
// by full admins and by lead_coordinator (it is a lead-intake screen); RLS enforces the
// same four roles independently of this routing.
const WhatsAppInbox = lazy(() => import('./pages/WhatsAppInbox'));
const Meetings = lazy(() => import('./pages/Meetings'));
const WorkOrders = lazy(() => import('./pages/WorkOrders'));

// Wedding Albums module (see CLAUDE.md's "Wedding Albums module" section) — admin
// pages for the album_manager scoped role + full admin access, and the two public
// no-login pages (portal + print-shop delivery), lazy-loaded like every other route.
const AlbumOrders = lazy(() => import('./pages/AlbumOrders'));
// Photo galleries (2026-10-30, from Studio Plan's films module — docs/galleries-port/). The couple's pages are
// served by the gallery Worker (gallery-worker/); these are the studio's screens.
const FilmsGalleries = lazy(() => import('./pages/films/FilmsGalleries'));
const FilmsGalleryForm = lazy(() => import('./pages/films/FilmsGalleryForm'));
// A gallery's page starts fresh for every gallery (2026-11-07): going from one gallery straight to another (the upload
// pill's "לעמוד הגלריה", the browser's back) kept the first one's photos and Drive folder on screen, and an upload
// there went into the other couple's folder.
function GalleryPage() {
  const { id } = useParams();
  return <FilmsGalleryForm key={id} />;
}
const FilmsSettings = lazy(() => import('./pages/films/FilmsSettings'));
// A page per photographer for couples who ask to see his work (2026-11-02; 0102).
const PhotographerPages = lazy(() => import('./pages/films/PhotographerPages'));

// Avira has photo galleries only. Studio Plan's code links some places to /films (the Dropbox answer to
// /films/settings, the bell's "gallery locked", the face-off notice's /films/<id>): each lands on the same
// place under /photos, query and all.
function FilmsToPhotos() {
  const { pathname, search } = useLocation();
  return <Navigate to={`${pathname.replace(/^\/films/, '/photos')}${search}`} replace />;
}
const AlbumOrderDetail = lazy(() => import('./pages/AlbumOrderDetail'));
const AlbumDesignEditor = lazy(() => import('./pages/AlbumDesignEditor'));
const AlbumCatalogSettings = lazy(() => import('./pages/AlbumCatalogSettings'));
const AlbumPortal = lazy(() => import('./pages/AlbumPortal'));
const AlbumPrintAccess = lazy(() => import('./pages/AlbumPrintAccess'));

// Album Guide Page — separate, generic couple-facing informational page (not
// part of the album-portal purchase wizard above). See CLAUDE.md's Wedding
// Albums module section: reads (never writes) album_products/album_covers/
// album_addons, and has no relationship to the album_orders/... tables.
const AlbumGuideSettings = lazy(() => import('./pages/AlbumGuideSettings'));

// Two-way staff availability confirmation -- public, no-login response page opened
// from the WhatsApp link StaffAvailabilityModal.jsx sends.
const StaffAvailabilityResponse = lazy(() => import('./pages/StaffAvailabilityResponse'));
const StaffAvailabilityBatchResponse = lazy(() => import('./pages/StaffAvailabilityBatchResponse'));
const AlbumGuide = lazy(() => import('./pages/AlbumGuide'));

// Public, no-login privacy policy -- required by Google Cloud Console before the
// OAuth app can be published out of "Testing" status. Fully static, no data fetch.
const Privacy = lazy(() => import('./pages/Privacy'));

// Shared fallback while a lazy page chunk downloads -- matches the existing
// auth-loading spinner's look (fixed inset-0, same spinner classes) so route-change
// loading doesn't look visually different from the app's other loading states.
const PageLoadingFallback = () => (
  <div className="fixed inset-0 flex items-center justify-center bg-gray-950">
    <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
  </div>
);


const AuthenticatedApp = () => {
  const { isLoadingAuth, isLoadingPublicSettings, authError, navigateToLogin, user, isAuthenticated, logout } = useAuth();
  const location = useLocation();

  if (isLoadingPublicSettings || isLoadingAuth) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-gray-950">
        <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
      </div>
    );
  }

  if (authError) {
    if (authError.type === 'connection') {
      return <AuthConnectionError error={authError} />;
    } else if (authError.type === 'user_not_registered') {
      return <UserNotRegisteredError />;
    } else if (authError.type === 'auth_required') {
      navigateToLogin();
      return null;
    }
  }

  // Hard block: if not authenticated, redirect to login regardless of app public settings
  if (!isLoadingAuth && !isAuthenticated) {
    navigateToLogin();
    return null;
  }

  // "אווירה צ'אט" — full screen, outside Layout. Same roles as the WhatsApp inbox
  // (admin roles + lead_coordinator), matching 0054/0068's RLS, which is the real boundary.
  if (location.pathname === '/chat' || location.pathname.startsWith('/chat/')) {
    if (isAdmin(user) || isLeadCoordinator(user)) {
      return (
        <Suspense fallback={<PageLoadingFallback />}>
          <ChatApp />
        </Suspense>
      );
    }
    return <PageNotFound />;
  }

  // Scoped role: lead_coordinator gets the full Leads page (same one owner/admin use --
  // all tenant leads, financial fields included, can create/edit) but nothing else from
  // the admin panel is reachable, and RLS (0030_lead_coordinator_full_leads_access.sql)
  // blocks lead deletion server-side regardless of what this route shows. The original
  // narrow LeadsCoordinator.jsx page + coordinator-leads edge function are left in place,
  // unused, in case this needs reverting.
  if (!isLoadingAuth && isAuthenticated && isLeadCoordinator(user)) {
    return (
      <Layout>
        <Suspense fallback={<PageLoadingFallback />}>
          <Routes>
            <Route path="/" element={<Leads />} />
            <Route path="/Leads" element={<Leads />} />
            <Route path="/LeadsCoordinator" element={<Leads />} />
            {/* WhatsApp inbox — first-contact inquiries are lead intake, which is
                exactly this role's job. Matches the role list in
                0054_whatsapp_bot.sql's RLS policies (owner/admin/studio_manager/
                lead_coordinator); RLS, not this route, is the real boundary. */}
            <Route path="/WhatsAppInbox" element={<WhatsAppInbox />} />
          <Route path="/Meetings" element={<Meetings />} />
            <Route path="*" element={<PageNotFound />} />
          </Routes>
        </Suspense>
      </Layout>
    );
  }

  // Scoped role: photographer gets a strictly read-only view of only their own
  // assigned events -- no pricing/payments, one dedicated route.
  if (!isLoadingAuth && isAuthenticated && isPhotographerRole(user)) {
    return (
      <Layout>
        <Suspense fallback={<PageLoadingFallback />}>
          <Routes>
            <Route path="/" element={<MyEvents />} />
            <Route path="/MyEvents" element={<MyEvents />} />
            <Route path="*" element={<PageNotFound />} />
          </Routes>
        </Suspense>
      </Layout>
    );
  }

  // Scoped role: editor (2026-08-21) -- same read-only "my schedule" view as
  // photographer, same page/route/edge function (photographer-events now accepts both
  // roles via isCrewRole -- see supabase/functions/_shared/permissions.ts). There is
  // deliberately no separate "videographer" role: videographers already get full access
  // today via the photographer role above, since crew matching is by staff name, not by
  // the literal team[].role string.
  if (!isLoadingAuth && isAuthenticated && isEditorRole(user)) {
    return (
      <Layout>
        <Suspense fallback={<PageLoadingFallback />}>
          <Routes>
            <Route path="/" element={<MyEvents />} />
            <Route path="/MyEvents" element={<MyEvents />} />
            <Route path="*" element={<PageNotFound />} />
          </Routes>
        </Suspense>
      </Layout>
    );
  }

  // Scoped role: album_manager (Wedding Albums module) gets order list + order detail
  // + catalog settings -- nothing else from the admin panel. Fully separate module,
  // see CLAUDE.md's "Wedding Albums module" section; RLS (0031_wedding_albums.sql)
  // independently enforces the same scope regardless of what this route shows.
  if (!isLoadingAuth && isAuthenticated && isAlbumManagerRole(user)) {
    return (
      <Layout>
        <Suspense fallback={<PageLoadingFallback />}>
          <Routes>
            <Route path="/" element={<AlbumOrders />} />
            <Route path="/AlbumOrders" element={<AlbumOrders />} />
            <Route path="/AlbumOrders/:orderId" element={<AlbumOrderDetail />} />
            <Route path="/AlbumOrders/:orderId/design" element={<AlbumDesignEditor />} />
            <Route path="/AlbumCatalogSettings" element={<AlbumCatalogSettings />} />
            <Route path="/AlbumGuideSettings" element={<AlbumGuideSettings />} />
            <Route path="*" element={<PageNotFound />} />
          </Routes>
        </Suspense>
      </Layout>
    );
  }

  // Hard block: only owner/admin/studio_manager (ADMIN_ROLES) get the full admin panel;
  // other roles (editor) have no scoped view yet, so stay blocked.
  if (!isLoadingAuth && isAuthenticated && !isAdmin(user)) {
    return (
      <div className="fixed inset-0 flex flex-col items-center justify-center bg-gray-950 text-center p-8">
        <div className="text-5xl mb-4">🔒</div>
        <h2 className="text-2xl font-bold text-white mb-2">גישה אסורה</h2>
        <p className="text-gray-400 mb-6">אין לך הרשאות אדמין לגשת למערכת זו.</p>
        <button onClick={() => logout()} className="px-6 py-2 bg-yellow-400 hover:bg-yellow-500 text-gray-900 font-bold rounded-lg">התנתק</button>
      </div>
    );
  }

  return (
    <Layout>
      <Suspense fallback={<PageLoadingFallback />}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/Leads" element={<Leads />} />
          <Route path="/Calendar" element={<Calendar />} />
          <Route path="/Events" element={<Events />} />
          <Route path="/Packages" element={<Packages />} />
          <Route path="/TeamMembers" element={<TeamMembers />} />
          <Route path="/StaffScheduling" element={<StaffScheduling />} />
          <Route path="/ProgressStatus" element={<ProgressStatus />} />
          <Route path="/VideoEditing" element={<VideoEditing />} />
          <Route path="/Reports" element={<Reports />} />
          <Route path="/Payments" element={<Payments />} />
          <Route path="/AllInvoicesPage" element={<AllInvoicesPage />} />
          <Route path="/StaffInvoices" element={<StaffInvoices />} />
          <Route path="/Expenses" element={<Expenses />} />
          <Route path="/Settings" element={<Settings />} />
          <Route path="/AutomationsDashboard" element={<AutomationsDashboard />} />
          <Route path="/GoogleCalendarSync" element={<GoogleCalendarSync />} />
          <Route path="/AutomationLogs" element={<AutomationLogs />} />
          <Route path="/PendingApprovals" element={<PendingApprovals />} />
          <Route path="/WhatsAppInbox" element={<WhatsAppInbox />} />
          <Route path="/Meetings" element={<Meetings />} />
          <Route path="/BotControlCenter" element={<BotControlCenter />} />
          {/* ספר הזמנות (2026-10-21) — admin block only; RLS on work_orders is the real boundary */}
          <Route path="/WorkOrders" element={<WorkOrders />} />
          <Route path="/SystemAdvisor" element={<SystemAdvisor />} />

          {/* דף מדריך סטטי, admin-only — ההגנה כאן היא רק בכך שהראוט הזה נמצא בבלוק
              ה-Routes הסופי (נגיש רק אחרי שנכשלה בדיקת !isAdmin(user) למעלה). אסור
              להוסיף את אותו path לאחד מבלוקי ה-Routes של תפקידים מוגבלים למעלה
              (lead_coordinator/photographer/editor/album_manager), אחרת זה מפסיק
              להיות admin-only. */}
          <Route path="/Guide" element={<Guide />} />

          {/* Wedding Albums module admin pages -- also reachable by full admin/owner/
              studio_manager, not just the scoped album_manager role above. */}
          <Route path="/AlbumOrders" element={<AlbumOrders />} />
          <Route path="/AlbumOrders/:orderId" element={<AlbumOrderDetail />} />
          <Route path="/AlbumOrders/:orderId/design" element={<AlbumDesignEditor />} />
          <Route path="/AlbumCatalogSettings" element={<AlbumCatalogSettings />} />
          <Route path="/AlbumGuideSettings" element={<AlbumGuideSettings />} />

          {/* Photo galleries (owner/admin/studio_manager, like in Studio Plan). */}
          <Route path="/photos" element={<FilmsGalleries key="pg" />} />
          <Route path="/photos/new" element={<FilmsGalleryForm key="pn" />} />
          <Route path="/photos/settings" element={<FilmsSettings key="ps" />} />
          <Route path="/photos/photographers" element={<PhotographerPages />} />
          <Route path="/photos/:id" element={<GalleryPage />} />
          <Route path="/films" element={<FilmsToPhotos />} />
          <Route path="/films/*" element={<FilmsToPhotos />} />

          <Route path="*" element={<PageNotFound />} />
        </Routes>
      </Suspense>
    </Layout>
  );
};

function App() {
  return (
    <AuthProvider>
      <QueryClientProvider client={queryClientInstance}>
        <BrowserRouter>
          <Suspense fallback={<PageLoadingFallback />}>
            <Routes>
              {/* Public routes */}
              <Route path="/contract/:leadId" element={<ContractPage />} />
              <Route path="/questionnaire/:id" element={<EventQuestionnaire />} />
              <Route path="/questionnaire" element={<EventQuestionnaire />} />
              <Route path="/login" element={<Login />} />
              <Route path="/accept-invite" element={<AcceptInvite />} />

              {/* Wedding Albums module -- public, no-login pages (couple review/purchase
                  portal + print-shop delivery), token-validated server-side on every
                  request via album-portal / album-print-access Edge Functions. See
                  CLAUDE.md's "Wedding Albums module" section. */}
              <Route path="/album/:token" element={<AlbumPortal />} />
              <Route path="/print-access/:token" element={<AlbumPrintAccess />} />

              {/* The video editor's own page (2026-11-06) -- public, phone + password; every request is checked
                  server-side by the editor-portal Edge Function against a hashed session token. */}
              <Route path="/editor" element={<EditorPortal />} />
              {/* The photographers' upload page (2026-12-24) -- public, the same phone + password sign-in; the photos go to
                  the studio's Google Drive through the photographer-portal Edge Function. */}
              <Route path="/photographer" element={<PhotographerPortal />} />

              {/* Album Guide Page -- separate, generic (identical per couple) informational
                  page, sent as a companion link alongside the gallery link. Public,
                  no-login, read-only. Not part of the album-portal purchase wizard above. */}
              <Route path="/album-guide/:tenantId" element={<AlbumGuide />} />

              {/* Two-way staff availability confirmation -- public, no-login page opened
                  from the WhatsApp link StaffAvailabilityModal.jsx sends. Token-validated
                  server-side on every request via respond-staff-availability-public. */}
              <Route path="/staff-availability/b/:token" element={<StaffAvailabilityBatchResponse />} />
              <Route path="/staff-availability/:token" element={<StaffAvailabilityResponse />} />

              {/* Privacy policy -- public, no-login, static. The URL pasted into Google
                  Cloud Console's "Application privacy policy link" Branding field. */}
              <Route path="/privacy" element={<Privacy />} />

              {/* Protected routes */}
              <Route path="/*" element={<AuthenticatedApp />} />
            </Routes>
          </Suspense>
          <Toaster />
          <DriveUploadPill />
          <ConfirmHost />
          <GalleryConfirmBridge />
        </BrowserRouter>
      </QueryClientProvider>
    </AuthProvider>
  );
}

export default App;