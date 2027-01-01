import React, { useState, useEffect } from "react";
import { PublishTag } from "@/components/events/PublishLimit";
import { contractViewInfo } from "@/lib/contractViews";
import { useLocation } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Plus, Search, X, Trash2, FileText, Receipt, Pencil, RefreshCw, Link, Banknote, MoreHorizontal, ClipboardList, Sparkles, Send, Hourglass, Signature, FileSignature, Ban } from "lucide-react";
import { format } from "date-fns";
import LeadFormDialog from "../components/leads/LeadFormDialog";
import ManualPaymentModal from "../components/leads/ManualPaymentModal";
import LeadCSVImportDialog from "../components/leads/LeadCSVImportDialog";
import MobileMoreMenu from "../components/leads/MobileMoreMenu";
import LeadContractDialog from "../components/leads/LeadContractDialog";
import QuestionnaireAnswersDialog from "../components/leads/QuestionnaireAnswersDialog";
import FollowUpReminderDialog from "../components/leads/FollowUpReminderDialog";
import UnifiedSidePanel from "../components/unified/UnifiedSidePanel";
import InvoiceDialog from "../components/invoice/InvoiceDialog";
import { toast } from "sonner";
import { openSignedContract } from "@/lib/signedContract";
import { useAuth } from "@/lib/SupabaseAuthContext";
import { isAdmin } from "@/lib/permissions";
import { leadSyncOutcome, settledCounts } from "@/lib/actionOutcome";
import { packagePrices } from "@/lib/packagePrices";
import { dateMatches } from "@/lib/searchDate";
import { confirmDialog } from "@/components/ui/confirm-dialog";


const statusConfig = {
  "חדש":          { badge: "bg-blue-900/60 text-blue-300 border-blue-700",    card: "bg-blue-950/80 border-blue-800",   num: "text-blue-300",   tone: "blue",   icon: Sparkles },
  "נשלחה הצעה":  { badge: "bg-pink-900/60 text-pink-300 border-pink-700", card: "bg-pink-950/80 border-pink-800", num: "text-pink-300", tone: "purple", icon: Send },
  "פולו-אפ":      { badge: "bg-orange-900/60 text-orange-300 border-orange-700", card: "bg-orange-950/80 border-orange-800",  num: "text-orange-300", tone: "red", icon: Hourglass },
  "נסגר/חתימה":  { badge: "bg-green-900/60 text-green-300 border-green-700",  card: "bg-green-950/80 border-green-800",   num: "text-green-300", tone: "green", icon: Signature },
  "חוזה":       { badge: "bg-yellow-900/60 text-yellow-300 border-yellow-700", card: "bg-yellow-950/80 border-yellow-800", num: "text-yellow-300", tone: "amber", icon: FileSignature },
  "לא רלוונטי":  { badge: "bg-gray-800/60 text-gray-400 border-gray-600",     card: "bg-gray-900/80 border-gray-700",     num: "text-gray-400", tone: "navy", icon: Ban },
};

// Design E (2026-10-07, the owner's reference image): each status count is a glowing
// gradient tile with its icon. Display only — the counts and the click-to-filter are as before.
const TILE_TONES = {
  blue:   { tile: "from-[#13306A] to-[#0B1630] border-[#3B82F6]/55 shadow-[0_0_26px_-10px_rgba(59,130,246,0.8)]", icon: "border-[#3B82F6]/50 bg-[#3B82F6]/15 text-sky-300" },
  purple: { tile: "from-[#3A1A5A] to-[#150D28] border-[#A855F7]/55 shadow-[0_0_26px_-10px_rgba(168,85,247,0.8)]", icon: "border-[#A855F7]/50 bg-[#A855F7]/15 text-fuchsia-300" },
  red:    { tile: "from-[#4A1626] to-[#1A0B14] border-[#F05B70]/55 shadow-[0_0_26px_-10px_rgba(240,91,112,0.8)]", icon: "border-[#F05B70]/50 bg-[#F05B70]/15 text-rose-300" },
  green:  { tile: "from-[#0E3A2C] to-[#081A16] border-[#22C987]/55 shadow-[0_0_26px_-10px_rgba(34,201,135,0.8)]", icon: "border-[#22C987]/50 bg-[#22C987]/15 text-emerald-300" },
  amber:  { tile: "from-[#3D2A0B] to-[#171108] border-[#F59E0B]/55 shadow-[0_0_26px_-10px_rgba(245,158,11,0.8)]", icon: "border-[#F59E0B]/50 bg-[#F59E0B]/15 text-amber-300" },
  navy:   { tile: "from-[#13254A] to-[#0A1428] border-[#4F7BFF]/40 shadow-[0_0_26px_-12px_rgba(79,123,255,0.7)]", icon: "border-[#4F7BFF]/40 bg-[#4F7BFF]/12 text-sky-200" },
};

export default function Leads() {
  const { user } = useAuth();
  const location = useLocation();
  // lead_coordinator (2026-08-20: given full access to this same page — sees all
  // tenant leads with financial data, can create/edit — but must never be able to
  // delete a lead) hits this page too now, not just owner/admin/studio_manager. RLS
  // (leads_delete policy) already blocks the delete at the DB layer regardless, but
  // hiding the buttons too avoids a confusing "you clicked delete but nothing
  // happened" experience for that role.
  const canDelete = isAdmin(user);
  const [leads, setLeads] = useState([]);
  const [events, setEvents] = useState([]);
  const [staffMembers, setStaffMembers] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingLead, setEditingLead] = useState(null);
  const [convertingId, setConvertingId] = useState(null);
  const [contractLead, setContractLead] = useState(null);
  const [questionnaireLead, setQuestionnaireLead] = useState(null);
  const [copiedId, setCopiedId] = useState(null);
  const [invoiceLead, setInvoiceLead] = useState(null);
  const [selectedLead, setSelectedLead] = useState(null);
  const [statusFilter, setStatusFilter] = useState(null);
  const [showDormant, setShowDormant] = useState(false);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [manualPaymentLead, setManualPaymentLead] = useState(null);
  const [isCSVImportOpen, setIsCSVImportOpen] = useState(false);
  const [sortOrder, setSortOrder] = useState(() => localStorage.getItem('leads_sort') || 'event_asc');
  const [quickFilter, setQuickFilter] = useState('all');
  const [duplicates, setDuplicates] = useState([]);
  const [showDuplicateDialog, setShowDuplicateDialog] = useState(false);
  const [bulkStatusDialogOpen, setBulkStatusDialogOpen] = useState(false);
  const [followUpDialogOpen, setFollowUpDialogOpen] = useState(false);

  const [selectedBulkStatus, setSelectedBulkStatus] = useState(null);

  // CHANGED: was hardcoded to a domain nothing is actually hosted on, so every copied
  // link 404'd. window.location.origin always points at wherever the app is running.
  const getContractLink = (leadId) => `${window.location.origin}/contract/${leadId}`;

  const safeFormat = (dateStr, fmt) => {
    if (!dateStr) return '—';
    const d = new Date(dateStr);
    return isNaN(d.getTime()) ? '—' : format(d, fmt);
  };

  const handleCopyLink = async (lead) => {
    navigator.clipboard.writeText(getContractLink(lead.id));
    setCopiedId(lead.id);
    setTimeout(() => setCopiedId(null), 2000);
    if (!lead.contractSent) {
      await base44.entities.Lead.update(lead.id, { contractSent: true });
      loadLeads();
    }
  };

  // The row-level "חוזה" button previously always opened LeadContractDialog (an
  // internal, unsigned template dialog) even for leads that already signed via
  // their own public link -- forcing the studio to dig through UnifiedSidePanel to
  // actually see what was signed. Now: if a signed PDF already exists, open it
  // directly; only fall back to the manual-sign dialog for not-yet-signed leads.
  const handleContractButtonClick = (lead) => {
    if (lead.signedContractPdfUrl) {
      // PII-02: private bucket — opens a short-lived signed link.
      openSignedContract(lead.signedContractPdfUrl).catch((e) =>
        toast.error("פתיחת החוזה החתום נכשלה", { description: e?.message })
      );
      return;
    }
    setContractLead(lead);
  };

  // New row-level "שאלון" button -- opens a read-only viewer of the couple's
  // actual submitted answers (QuestionnaireAnswersDialog), matching the same
  // "show me what they actually filled in" intent as handleContractButtonClick.
  const handleQuestionnaireButtonClick = (lead) => {
    if (!lead.productionFormFilledAt) {
      toast.error("הזוג טרם מילא את השאלון");
      return;
    }
    setQuestionnaireLead(lead);
  };

  useEffect(() => { loadData(); }, []);
  // A lead made from the "+" menu (QuickActionsFab, 2026-10-27) while this page is open.
  useEffect(() => {
    const onSaved = () => loadData();
    window.addEventListener("avira:lead-saved", onSaved);
    return () => window.removeEventListener("avira:lead-saved", onSaved);
  }, []);

  // Global search "jump to" support (2026-08-21) -- src/components/layout/GlobalSearch.jsx
  // navigates here with ?openLeadId=<id>; once leads are loaded, auto-open that lead's
  // UnifiedSidePanel the same way clicking its name would, then strip the param so a
  // refresh/back-nav doesn't reopen it.
  // CHANGED (2026-08-26): also reused by NotificationBell.jsx's deep-link. This effect
  // used to depend on [leads, isLoading] only -- so when already mounted on /Leads with
  // data loaded, a navigate() call that only changes the query string (no remount)
  // never re-triggered it; only a full page refresh did. Depending on location.search
  // too makes it re-fire on every URL-only navigation, not just on mount.
  useEffect(() => {
    if (isLoading || leads.length === 0) return;
    const params = new URLSearchParams(location.search);
    const openLeadId = params.get('openLeadId');
    if (!openLeadId) return;
    const lead = leads.find(l => l.id === openLeadId);
    if (lead) setSelectedLead(lead);
    params.delete('openLeadId');
    const newSearch = params.toString();
    window.history.replaceState({}, '', window.location.pathname + (newSearch ? `?${newSearch}` : ''));
  }, [leads, isLoading, location.search]);

  const loadData = async () => {
    setIsLoading(true);
    try {
      // New (2026-08-13): opportunistically auto-flip any lead stuck in "נשלחה הצעה"
      // (contract sent, unsigned) for 48h+ to "פולו-אפ" before loading the list, so the
      // status shown always reflects the 48h rule without needing cron infrastructure
      // (see sync-lead-followups edge function for why this runs here instead of on a
      // schedule). Best-effort — a failure here must never block the page from loading.
      try { await base44.functions.invoke('syncLeadFollowups', {}); } catch (syncErr) { console.error('syncLeadFollowups failed:', syncErr); }

      const [leadsData, eventsData, staffData] = await Promise.all([
        base44.entities.Lead.list("-created_date"),
        base44.entities.Event.list(),
        base44.entities.StaffMember.list()
      ]);
      setLeads(leadsData);
      setEvents(eventsData);
      setStaffMembers(staffData);
    } catch (error) {
      console.error("Error loading data:", error);
    }
    setIsLoading(false);
  };

  const loadLeads = () => loadData();

  // Lightweight staff-only refetch -- used after toggling a "favorite" photographer/
  // videographer in StaffAvailabilityModal's "בחירת מועדפים" screen, so the change is
  // reflected without re-running loadData()'s full leads/events reload (and its
  // isLoading flash) just for a small preference toggle.
  const refetchStaffMembers = async () => {
    try {
      const staffData = await base44.entities.StaffMember.list();
      setStaffMembers(staffData);
    } catch (error) {
      console.error("Error refetching staff members:", error);
    }
  };

  const handleAssignStudioIds = async () => {
    try {
      toast.info('מבצע שיוך מספרי ID...');
      const res = await base44.functions.invoke('assignStudioIds', {});
      toast.success(`שויכו ${res.data?.assigned || 0} רשומות`);
      loadData();
    } catch (e) {
      toast.error('שגיאה בשיוך IDs');
    }
  };

  const handleSyncAllSigned = async () => {
    try {
      setConvertingId('sync');
      const response = await base44.functions.invoke('syncAllSignedLeads', {});
      const { created = 0, linked = 0, alreadyLinked = 0 } = response.data || {};
      toast.success(`סונכרנו בהצלחה: ${created} חדשים, ${linked} קושרו, ${alreadyLinked} כבר מקושרים`);
      loadLeads();
    } catch (error) {
      toast.error('שגיאה בסנכרון: ' + error.message);
    } finally {
      setConvertingId(null);
    }
  };


  const handleDeleteDuplicates = async () => {
    try {
      let deletedCount = 0;
      for (const dup of duplicates) {
        // שמור את האחרון (החדש ביותר), מחק את השאר
        for (let i = 1; i < dup.events.length; i++) {
          // Clean up Google Calendar BEFORE deleting the row — best-effort,
          // never blocks the actual deletion.
          try {
            await base44.functions.invoke('deleteEventFromCalendar', { eventId: dup.events[i].id });
          } catch (calendarErr) {
            console.error('Failed to clean up Google Calendar for event', dup.events[i].id, calendarErr);
          }
          await base44.entities.Event.delete(dup.events[i].id);
          deletedCount++;
        }
      }
      toast.success(`נמחקו ${deletedCount} אירועים כפולים`);
      setShowDuplicateDialog(false);
      setDuplicates([]);
      loadLeads();
    } catch (error) {
      toast.error('שגיאה במחיקת כפילויות: ' + error.message);
    }
  };

  const handleFixMissingEvents = async () => {
    try {
      setConvertingId('fix');
      const response = await base44.functions.invoke('fixMissingEventForLead', {});
      toast.success(response.message);
      loadLeads();
    } catch (error) {
      toast.error('שגיאה בתיקון: ' + error.message);
    } finally {
      setConvertingId(null);
    }
  };

  const handleStatusChange = async (lead, newStatus) => {
    try {
      setConvertingId(lead.id);
      await base44.entities.Lead.update(lead.id, { status: newStatus, lastContactDate: new Date().toISOString() });
      if (newStatus === "נסגר/חתימה") {
        const res = await base44.functions.invoke('syncLeadToEvent', { leadId: lead.id });
        const out = leadSyncOutcome(res?.data);
        if (out.ok) toast.success("הסטטוס עודכן — סינכרון לאירוע בוצע בהצלחה 🎉");
        else toast.warning(`הסטטוס עודכן, אבל ${out.text}`);
      } else {
        toast.success("הסטטוס עודכן בהצלחה");
      }
      loadLeads();
    } catch (error) {
      console.error('Error in handleStatusChange:', error);
      toast.error("שגיאה בעדכון");
    } finally {
      setConvertingId(null);
    }
  };

  const handleDelete = async (leadId) => {
    if (!canDelete) { toast.error('אין לך הרשאה למחוק לידים'); return; }
    if (!await confirmDialog('האם למחוק ליד זה?')) return;
    try {
      await base44.entities.Lead.delete(leadId);
      loadLeads();
    } catch (error) {
      toast.error('שגיאה במחיקה');
    }
  };

  // Deprecated - kept for backwards compat
  // const handleDelete_old = async (leadId) => {

  const handleBulkDelete = async () => {
    if (!canDelete) { toast.error('אין לך הרשאה למחוק לידים'); return; }
    if (selectedIds.size === 0) return;
    if (!await confirmDialog(`האם למחוק ${selectedIds.size} לידים מסומנים?`)) return;
    try {
      // E2: report the deletions that really happened (allSettled), not the selection size.
      const ids = [...selectedIds];
      const res = await Promise.allSettled(ids.map(id => base44.entities.Lead.delete(id)));
      const { ok, failed } = settledCounts(res, () => true);
      setSelectedIds(new Set());
      if (failed) toast.warning(`נמחקו ${ok} מתוך ${ids.length} לידים · נכשלו ${failed}`);
      else toast.success(`נמחקו ${ok} לידים`);
      loadLeads();
    } catch (error) {
      toast.error('שגיאה במחיקה');
    }
  };

  // Records a ₪500 deposit against the selected leads.
  //
  // ⚠️ This used to write `totalPaid: 500` as a flat overwrite, without reading the
  // existing value or `invoicesList`. Including one lead who had already paid ₪8,000
  // in the selection rewrote them as having paid ₪500 — silently, with no undo, and
  // `leads` is not covered by the audit trigger (0024 covers settings tables only).
  // It also set `depositInvoiceIssued: true` while issuing no invoice at all.
  //
  // It now ADDS to what is already recorded, and skips any lead that already has
  // payments on file — those need a real invoice through InvoiceDialog, not a bulk
  // flag. `generate-morning-invoice/index.ts` derives totalPaid by summing
  // `invoices_list`; this stays consistent with that rather than fighting it.
  const DEPOSIT_AMOUNT = 500;

  const handleBulkDeposit = async () => {
    if (selectedIds.size === 0) return;

    const selectedLeads = leads.filter(l => selectedIds.has(l.id));
    // Anyone with money already recorded is left alone. Guessing on top of a real
    // payment history is exactly how the old version corrupted data.
    const alreadyPaid = selectedLeads.filter(
      l => Number(l.totalPaid) > 0 || (Array.isArray(l.invoicesList) && l.invoicesList.length > 0)
    );
    const eligible = selectedLeads.filter(l => !alreadyPaid.includes(l));

    if (eligible.length === 0) {
      toast.error('לכל הלידים שנבחרו כבר רשומים תשלומים — יש להפיק להם חשבונית ידנית');
      return;
    }

    const skipNote = alreadyPaid.length
      ? `\n\n⚠️ ${alreadyPaid.length} לידים יידלגו כי כבר רשומים להם תשלומים:\n${alreadyPaid.slice(0, 5).map(l => l.coupleNames).join(', ')}`
      : '';
    if (!await confirmDialog(
      `לרשום מקדמה של ₪${DEPOSIT_AMOUNT} ל-${eligible.length} לידים?${skipNote}\n\n` +
      `שים לב: זו רק רישום במערכת — לא מופקת חשבונית.`
    )) return;

    try {
      setConvertingId('deposit');
      await Promise.all(eligible.map(lead => {
        const newTotal = Number(lead.totalPaid || 0) + DEPOSIT_AMOUNT;
        return base44.entities.Lead.update(lead.id, {
          manualPayment: DEPOSIT_AMOUNT,
          totalPaid: newTotal,
          remainingBalance: Math.max(0, Number(lead.finalPrice || 0) - newTotal),
          // NOT setting depositInvoiceIssued — no invoice was issued here. The old
          // code set it anyway, so the flag claimed a Green Invoice document existed
          // for leads that had never had one.
        });
      }));
      toast.success(`נרשמה מקדמה ₪${DEPOSIT_AMOUNT} ל-${eligible.length} לידים`);
      setSelectedIds(new Set());
      await loadData();
    } catch (error) {
      toast.error(`שגיאה בעדכון מקדמה: ${error?.message || 'שגיאה לא ידועה'}`);
    } finally {
      setConvertingId(null);
    }
  };

  const handleBulkStatusChange = async (newStatus) => {
    if (selectedIds.size === 0) return;
    if (!selectedBulkStatus) return;
    try {
      setConvertingId('bulk');
      const leadIds = [...selectedIds];
      // E2: count what really happened (allSettled), not how many were selected.
      const updated = await Promise.allSettled(
        leadIds.map(id =>
          base44.entities.Lead.update(id, { status: newStatus, lastContactDate: new Date().toISOString() })
        )
      );
      const upd = settledCounts(updated, () => true);
      let syncFailed = 0;
      if (newStatus === "נסגר/חתימה") {
        const okIds = leadIds.filter((_, i) => updated[i].status === "fulfilled");
        const synced = await Promise.allSettled(
          okIds.map(id => base44.functions.invoke('syncLeadToEvent', { leadId: id }))
        );
        syncFailed = settledCounts(synced, (v) => leadSyncOutcome(v?.data).ok).failed;
      }
      if (upd.failed || syncFailed) {
        toast.warning(`שונו ${upd.ok} מתוך ${leadIds.length} לידים` + (upd.failed ? ` · נכשלו ${upd.failed}` : '') + (syncFailed ? ` · ${syncFailed} לא סונכרנו לאירוע` : ''));
      } else {
        toast.success(`שונו ${upd.ok} לידים לסטטוס "${newStatus}"`);
      }
      setSelectedIds(new Set());
      setBulkStatusDialogOpen(false);
      setSelectedBulkStatus(null);
      loadLeads();
    } catch (error) {
      console.error('Error in handleBulkStatusChange:', error);
      toast.error('שגיאה בשינוי סטטוס');
    } finally {
      setConvertingId(null);
    }
  };

  const handleBulkSync = async () => {
    const signedLeads = leads.filter(l => selectedIds.has(l.id) && l.status === 'נסגר/חתימה');
    if (signedLeads.length === 0) {
      toast.error('אין לידים מסומנים בסטטוס נסגר/חתימה לסנכרון');
      return;
    }
    try {
      setConvertingId('sync');
      const synced = await Promise.allSettled(signedLeads.map(l => base44.functions.invoke('syncLeadToEvent', { leadId: l.id })));
      const { ok, failed } = settledCounts(synced, (v) => leadSyncOutcome(v?.data).ok);
      if (failed) toast.warning(`סונכרנו ${ok} מתוך ${signedLeads.length} לידים · נכשלו ${failed}`);
      else toast.success(`סונכרנו ${ok} לידים לאירועים בהצלחה`);
      setSelectedIds(new Set());
      loadLeads();
    } catch (error) {
      toast.error('שגיאה בסנכרון: ' + error.message);
    } finally {
      setConvertingId(null);
    }
  };

  // Deprecated - kept for backwards compat
  // const handleBulkDelete_old = async () => {

  const toggleSelect = (id) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === filteredLeads.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredLeads.map(l => l.id)));
    }
  };

  const STATUS_ORDER = ['חוזה', 'נסגר/חתימה', 'פולו-אפ', 'נשלחה הצעה', 'חדש', 'לא רלוונטי'];
  // S1: lead → its event, for the "יומן" column.
  const eventByLeadId = React.useMemo(() => {
    const m = new Map();
    for (const e of events) {
      const id = e.sourceLeadId || e.leadId;
      if (id && !m.has(id)) m.set(id, e);
    }
    return m;
  }, [events]);

  const DORMANT_HOURS = 48;
  const filteredLeads = leads.filter((lead) => {
    if (searchTerm.trim()) {
      const match = lead.coupleNames?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        lead.phoneNumber?.includes(searchTerm) ||
        // "16/9/26" finds the leads on that date (2026-10-07).
        dateMatches(lead.eventDate, searchTerm);
      if (!match) return false;
    }
    if (statusFilter && lead.status !== statusFilter) return false;
    if (showDormant) {
      if (lead.status === 'נסגר/חתימה' || lead.status === 'לא רלוונטי') return false;
      const lastContact = lead.lastContactDate || lead.updated_date || lead.created_date;
      if (!lastContact) return true;
      const hours = (Date.now() - new Date(lastContact).getTime()) / 36e5;
      if (hours < DORMANT_HOURS) return false;
    }
    if (quickFilter === 'no_event') {
      const hasEvent = events.some(e => e.sourceLeadId === lead.id || e.leadId === lead.id);
      if (hasEvent) return false;
    }
    if (quickFilter === 'no_contact_48h') {
      if (lead.status === 'נסגר/חתימה' || lead.status === 'לא רלוונטי') return false;
      const lastContact = lead.lastContactDate || lead.updated_date || lead.created_date;
      if (!lastContact) return true;
      const hours = (Date.now() - new Date(lastContact).getTime()) / 36e5;
      if (hours < 48) return false;
    }
    return true;
  }).sort((a, b) => {
    if (sortOrder === 'event_asc') {
      const da = a.eventDate ? new Date(a.eventDate).getTime() : Infinity;
      const db = b.eventDate ? new Date(b.eventDate).getTime() : Infinity;
      return da - db;
    }
    if (sortOrder === 'event_desc') {
      const da = a.eventDate ? new Date(a.eventDate).getTime() : -Infinity;
      const db = b.eventDate ? new Date(b.eventDate).getTime() : -Infinity;
      return db - da;
    }
    if (sortOrder === 'created_new') {
      return new Date(b.created_date).getTime() - new Date(a.created_date).getTime();
    }
    if (sortOrder === 'created_old') {
      return new Date(a.created_date).getTime() - new Date(b.created_date).getTime();
    }
    if (sortOrder === 'amount_high') {
      return (b.finalPrice || 0) - (a.finalPrice || 0);
    }
    if (sortOrder === 'amount_low') {
      return (a.finalPrice || 0) - (b.finalPrice || 0);
    }
    if (sortOrder === 'venue_az') {
      return (a.venueName || '').localeCompare(b.venueName || '', 'he');
    }
    if (sortOrder === 'status_order') {
      return STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status);
    }
    return 0;
  });

  const statOrder = ["חדש", "נשלחה הצעה", "פולו-אפ", "נסגר/חתימה", "חוזה", "לא רלוונטי"];

  return (
    <div className="e-page min-h-screen p-4 md:p-6" dir="rtl">
      <div className="max-w-[1600px] mx-auto">

        {/* Header */}
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
          <div>
            <h1 className="text-3xl md:text-4xl font-bold text-white">לידים - CRM</h1>
            <p className="text-slate-400 text-sm mt-1">ניהול לידים ולקוחות פוטנציאליים</p>
          </div>

          {/* Desktop buttons — unchanged */}
          <div className="hidden md:flex gap-3 items-center">
           {selectedIds.size > 0 && (
           <>
             <Button onClick={() => setBulkStatusDialogOpen(true)} className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-4 py-2 rounded-lg">
               🔄 שנה סטטוס {selectedIds.size}
             </Button>
             <Button onClick={handleBulkSync} disabled={convertingId === 'sync'} className="bg-purple-600 hover:bg-purple-700 text-white font-bold px-4 py-2 rounded-lg">
               🔗 סנכרן לאירועים
             </Button>
             <Button onClick={handleBulkDeposit} disabled={convertingId === 'bulk'} className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-4 py-2 rounded-lg">
               💰 מקדמה ₪500
             </Button>
             {canDelete && (
               <Button onClick={handleBulkDelete} className="bg-red-600 hover:bg-red-700 text-white font-bold px-4 py-2 rounded-lg">
                 <Trash2 className="w-4 h-4 ml-1" />מחק {selectedIds.size} מסומנים
               </Button>
             )}
           </>
           )}
            <Button onClick={() => setFollowUpDialogOpen(true)} variant="outline" className="h-11 border-[#F97316]/80 text-orange-300 bg-[#F97316]/[0.06] hover:bg-[#F97316]/15 hover:text-orange-200 px-4 rounded-xl font-medium shadow-[0_0_20px_-8px_rgba(249,115,22,0.8)]">📨 תזכורת פולו-אפ</Button>
            {/* D1 + D2 hidden by the owner's decision (2026-10-07): 'שייך IDs' (its number is no longer shown),
                'תיקון חסרים' (no signed lead lacks an event — that happens automatically now). */}
            <Button onClick={() => setIsCSVImportOpen(true)} variant="outline" className="h-11 border-[#2A3B57] text-slate-200 bg-[#0B1529] hover:bg-white/[0.06] hover:text-white px-4 rounded-xl font-medium">📂 ייבוא CSV</Button>
            <Button onClick={() => { setEditingLead(null); setIsFormOpen(true); }} className="h-11 bg-gradient-to-b from-[#FFD84A] to-[#F5B800] hover:brightness-105 text-gray-900 font-bold px-5 rounded-xl shadow-[0_8px_24px_-8px_rgba(250,204,21,0.8)]">
              <Plus className="w-5 h-5 ml-1" />ליד חדש
            </Button>
          </div>

          {/* Mobile buttons — "ליד חדש" + collapsible "more" menu */}
          <div className="md:hidden flex items-center gap-2 w-full">
            <Button
              onClick={() => { setEditingLead(null); setIsFormOpen(true); }}
              className="bg-yellow-400 hover:bg-yellow-500 text-gray-900 font-bold px-4 py-2 rounded-lg shadow-lg flex-1"
            >
              <Plus className="w-4 h-4 ml-1" />ליד חדש +
            </Button>
            <MobileMoreMenu
              selectedIds={selectedIds}
              convertingId={convertingId}
              onBulkStatus={() => setBulkStatusDialogOpen(true)}
              onBulkSync={handleBulkSync}
              onBulkDeposit={handleBulkDeposit}
              onBulkDelete={canDelete ? handleBulkDelete : undefined}
              onAssignIds={handleAssignStudioIds}
              onFixMissing={handleFixMissingEvents}
              onCSVImport={() => setIsCSVImportOpen(true)}
              onFollowUpReminder={() => setFollowUpDialogOpen(true)}
            />
          </div>
        </div>

        {/* Stat Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5 md:gap-4 mb-6">
          {statOrder.map((status) => {
            const count = leads.filter((l) => l.status === status).length;
            const cfg = statusConfig[status];
            const tone = TILE_TONES[cfg.tone];
            const Icon = cfg.icon;
            const isActive = statusFilter === status;
            return (
              <button
                key={status}
                onClick={() => setStatusFilter(isActive ? null : status)}
                className={`flex items-center justify-between gap-2 rounded-2xl border bg-gradient-to-b px-3 py-3 md:px-5 md:py-4 transition-all cursor-pointer ${tone.tile} ${isActive ? "ring-2 ring-white/40 -translate-y-0.5" : "hover:-translate-y-0.5"}`}
              >
                <div className="min-w-0 flex-1 text-center">
                  <div className="text-2xl md:text-3xl font-bold leading-tight text-white tabular-nums">{count}</div>
                  <div className="text-[11px] md:text-sm text-slate-200 mt-0.5 font-medium leading-tight truncate">{status}</div>
                </div>
                <div className={`flex h-10 w-10 md:h-12 md:w-12 shrink-0 items-center justify-center rounded-xl border ${tone.icon}`}>
                  <Icon className="h-5 w-5 md:h-6 md:w-6" strokeWidth={1.75} />
                </div>
              </button>
            );
          })}
        </div>

        {/* D3 hidden by the owner's decision (2026-10-07): 'הצג רדומים' duplicated the 'ללא קשר 48 שעות' filter below. */}

        {/* Quick Filters */}
        <div className="flex items-center gap-2 mb-3 flex-wrap">
          {[
            { key: 'all', label: 'הכל' },
            { key: 'no_event', label: 'ללא Event מקושר' },
            { key: 'no_contact_48h', label: 'ללא קשר 48 שעות' },
          ].map(f => (
            <button
              key={f.key}
              onClick={() => setQuickFilter(f.key)}
              className={`px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-all ${
                quickFilter === f.key
                  ? 'bg-[#FACC15]/10 border-[#FACC15]/80 text-[#FDE047] shadow-[0_0_16px_-6px_rgba(250,204,21,0.7)]'
                  : 'bg-[#0B1529] border-[#2A3B57] text-slate-300 hover:text-white'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* Sort + Search — stacked on mobile, inline on desktop */}
        <div className="flex flex-col md:flex-row md:items-center gap-3 mb-4">
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-400 whitespace-nowrap">מיון:</span>
            <select
              value={sortOrder}
              onChange={e => { setSortOrder(e.target.value); localStorage.setItem('leads_sort', e.target.value); }}
              className="text-xs bg-[#0B1529] border border-[#2A3B57] text-white rounded-lg px-3 py-2 cursor-pointer w-full md:w-auto"
            >
              <option value="event_asc">תאריך אירוע – מהקרוב לרחוק</option>
              <option value="event_desc">תאריך אירוע – מהרחוק לקרוב</option>
              <option value="created_new">תאריך יצירת ליד – חדש לישן</option>
              <option value="created_old">תאריך יצירת ליד – ישן לחדש</option>
              <option value="amount_high">סכום – גבוה לנמוך</option>
              <option value="amount_low">סכום – נמוך לגבוה</option>
              <option value="venue_az">אולם – א׳ עד ת׳</option>
              <option value="status_order">סטטוס – לפי סדר עדיפות</option>
            </select>
          </div>
          <div className="relative flex-1">
            <Search className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4" />
            <Input
              type="text"
              placeholder="חיפוש לפי שם, טלפון או תאריך..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pr-10 h-11 bg-[#0B1529] border-[#2A3B57] text-white placeholder:text-slate-500 rounded-xl w-full md:w-2/3 focus:border-sky-500 focus:ring-sky-500/20"
            />
            {searchTerm && (
              <button onClick={() => setSearchTerm("")} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Table */}
        <div className="dash-card mobile-plain overflow-hidden">
          {/* Desktop */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-[#0B1529] text-slate-400 text-xs border-b border-white/[0.07]">
                  <th className="text-center px-2 py-3 w-8">
                   <input type="checkbox" checked={filteredLeads.length > 0 && selectedIds.size === filteredLeads.length} onChange={toggleSelectAll} className="cursor-pointer" />
                 </th>
                  <th className="text-center px-2 py-3 font-semibold">תאריך אירוע</th>
                  <th className="text-right px-3 py-3 font-semibold">שמות הזוג</th>
                  <th className="text-center px-2 py-3 font-semibold">טלפון</th>
                  <th className="text-center px-2 py-3 font-semibold">אולם</th>
                  <th className="text-center px-2 py-3 font-semibold">חבילה</th>
                  <th className="text-center px-2 py-3 font-semibold">סכום סופי</th>
                  <th className="text-center px-2 py-3 font-semibold">סטטוס</th>
                  <th className="text-center px-2 py-3 font-semibold">חוזה</th>
                  <th className="text-center px-2 py-3 font-semibold">שולם</th>
                  <th className="text-center px-2 py-3 font-semibold">יתרה</th>
                  <th className="text-center px-2 py-3 font-semibold">יומן</th>
                  <th className="text-center px-2 py-3 font-semibold">פנייה</th>
                  <th className="text-center px-2 py-3 font-semibold">לינק</th>
                  <th className="text-center px-2 py-3 font-semibold">פעולות</th>
                  <th className="text-center px-2 py-3 font-semibold">תאריך יצירה</th>
                </tr>
              </thead>
              <tbody>
                {isLoading ? (
                  <tr><td colSpan={16} className="text-center py-12 text-gray-500">טוען...</td></tr>
                ) : filteredLeads.length === 0 ? (
                  <tr><td colSpan={16} className="text-center py-12 text-gray-500">אין לידים</td></tr>
                ) : (
                  filteredLeads.map((lead) => {
                    const balance = (lead.finalPrice || 0) - (lead.totalPaid || 0);
                    const waLink = lead.phoneNumber ? `https://wa.me/972${lead.phoneNumber.replace(/^0/, "").replace(/\D/g, "")}` : null;
                    const cfg = statusConfig[lead.status || "חדש"];
                    return (
                     <tr key={lead.id} className={`border-b border-white/[0.05] hover:bg-white/[0.03] transition-colors ${selectedIds.has(lead.id) ? 'bg-red-900/10' : ''}`}>
                       <td className="px-2 py-2 text-center">
                         <input type="checkbox" checked={selectedIds.has(lead.id)} onChange={() => toggleSelect(lead.id)} className="cursor-pointer" />
                       </td>
                        <td className="px-2 py-2 text-gray-300 text-center whitespace-nowrap">
                          {safeFormat(lead.eventDate, "d/M/yy")}
                        </td>
                        <td className="px-3 py-2">
                          <button onClick={() => setSelectedLead(lead)} className="text-blue-400 hover:text-blue-300 font-semibold underline text-right block">
                            {lead.coupleNames}
                          </button>
                          <PublishTag limit={lead.publishLimit} className="mt-1" />
                        </td>
                        <td className="px-2 py-2 text-gray-300 text-center whitespace-nowrap">{lead.phoneNumber || "—"}</td>
                        <td className="px-2 py-2 text-gray-300 text-center max-w-[90px] truncate">{lead.venueName || "—"}</td>
                        <td className="px-2 py-2 text-gray-300 text-center whitespace-nowrap">{lead.packageChoice || "—"}</td>
                        <td className="px-2 py-2 text-center text-white font-semibold whitespace-nowrap">
                          {lead.finalPrice ? `₪${lead.finalPrice.toLocaleString()}` : "—"}
                        </td>
                        <td className="px-2 py-2 text-center">
                          <select
                            value={lead.status || "חדש"}
                            onChange={(e) => handleStatusChange(lead, e.target.value)}
                            disabled={convertingId !== null}
                            className={`text-xs border rounded-full px-2 py-0.5 bg-transparent cursor-pointer ${cfg.badge} ${convertingId ? 'opacity-50 cursor-not-allowed' : ''}`}
                          >
                            {Object.keys(statusConfig).map((s) => (
                              <option key={s} value={s} className="bg-gray-900 text-white">{s}</option>
                            ))}
                          </select>
                        </td>
                        <td className="px-2 py-2 text-center">
                          {lead.signedAt ? <span title="נחתם" className="text-green-400">✅</span>
                            : lead.contractSent && contractViewInfo(lead)?.opened ? <span title={contractViewInfo(lead).text} className="text-amber-300">👁</span>
                            : lead.contractSent ? <span title={contractViewInfo(lead)?.text || "נשלח"} className="text-blue-400">📨</span>
                            : <span className="text-gray-600">—</span>}
                        </td>
                        <td className="px-2 py-2 text-center font-semibold whitespace-nowrap">
                          {lead.totalPaid ? (
                            <span>
                              <span className="text-green-400">₪{lead.totalPaid.toLocaleString()}</span>
                              {lead.manualPayment > 0 && (
                                <span className="text-blue-400 text-xs block">(+₪{lead.manualPayment.toLocaleString()} ידני)</span>
                              )}
                            </span>
                          ) : "—"}
                        </td>
                        <td className="px-2 py-2 text-center font-semibold whitespace-nowrap">
                          {balance === 0 ? <span className="text-green-400">✅</span> : <span className="text-red-400">₪{balance.toLocaleString()}</span>}
                        </td>
                        <td className="px-2 py-2 text-center">
                          {(() => {
                            // S1 (2026-10-07): the real sync state of this lead's event (events.calendar_sync_status,
                            // kept by the calendar sync), not the frozen Base44 text in leads.google_calendar_status.
                            const ev = eventByLeadId.get(lead.id);
                            if (!ev) return <span className="text-gray-600" title="אין אירוע">—</span>;
                            if (ev.calendarSyncStatus === 'success' && ev.googleCalendarEventId && !String(ev.googleCalendarEventId).startsWith('creating_'))
                              return <span className="text-green-400" title="מסונכרן ליומן גוגל">📅</span>;
                            if (ev.calendarSyncStatus === 'failed')
                              return <span className="text-red-400" title={`הסנכרון ליומן נכשל${ev.calendarSyncError ? `: ${ev.calendarSyncError}` : ''}`}>⚠️</span>;
                            return <span className="text-yellow-400" title="ממתין לסנכרון ליומן">⏳</span>;
                          })()}
                        </td>
                        <td className="px-2 py-2 text-center">
                          {waLink ? <a href={waLink} target="_blank" rel="noopener noreferrer" title="שלח וואטסאפ" className="text-green-400 hover:text-green-300">💬</a> : <span className="text-gray-600">—</span>}
                        </td>
                        <td className="px-2 py-2 text-center">
                          <button onClick={() => handleCopyLink(lead)} title={copiedId === lead.id ? "הועתק!" : "העתק לינק חוזה"} className={`transition-colors ${copiedId === lead.id ? "text-green-400" : "text-gray-400 hover:text-blue-400"}`}>
                            <Link className="w-3.5 h-3.5" />
                          </button>
                        </td>
                        <td className="px-2 py-2 text-center">
                          <div className="flex gap-1 justify-center items-center">
                            <button onClick={() => { setEditingLead(lead); setIsFormOpen(true); }} title="עריכה" className="p-1 rounded text-gray-400 hover:bg-gray-700 hover:text-white transition-colors">
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button onClick={() => handleContractButtonClick(lead)} title={lead.signedContractPdfUrl ? "צפה בחוזה החתום" : "חוזה"} className="p-1 rounded text-blue-400 hover:bg-blue-500/10 transition-colors">
                              <FileText className="w-3.5 h-3.5" />
                            </button>
                            <button onClick={() => handleQuestionnaireButtonClick(lead)} title={lead.productionFormFilledAt ? "צפה בתשובות השאלון" : "שאלון"} className="p-1 rounded text-purple-400 hover:bg-purple-500/10 transition-colors">
                              <ClipboardList className="w-3.5 h-3.5" />
                            </button>
                            <button onClick={() => setInvoiceLead(lead)} title="הפק חשבונית" className="p-1 rounded text-emerald-400 hover:bg-emerald-500/10 transition-colors">
                              <Receipt className="w-3.5 h-3.5" />
                            </button>
                            <button onClick={() => setManualPaymentLead(lead)} title="עדכון תשלום ידני" className="p-1 rounded text-blue-400 hover:bg-blue-500/10 transition-colors">
                              <Banknote className="w-3.5 h-3.5" />
                            </button>

                            {canDelete && (
                              <button onClick={() => handleDelete(lead.id)} title="מחיקה" className="p-1 rounded text-red-400 hover:bg-red-500/10 transition-colors">
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                          </td>
                          <td className="px-2 py-2 text-gray-300 text-center whitespace-nowrap">
                          {safeFormat(lead.created_date, "d/M/yy")}
                          </td>
                          </tr>
                          );
                          })
                )}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards */}
          <div className="md:hidden space-y-3">
            {isLoading ? (
              <p className="text-center text-gray-500">טוען...</p>
            ) : filteredLeads.length === 0 ? (
              <p className="text-center text-gray-500 py-8">אין לידים עדיין</p>
            ) : (
              filteredLeads.map((lead) => {
                const balance = (lead.finalPrice || 0) - (lead.totalPaid || 0);
                const cfg = statusConfig[lead.status || "חדש"];
                return (
                  <div key={lead.id} className="dash-card p-4 space-y-3">
                    <div className="flex justify-between items-start">
                      <div>
                        <button onClick={() => setSelectedLead(lead)} className="font-bold text-blue-400 text-lg hover:text-blue-300 underline">
                          {lead.coupleNames}
                         </button>
                        <PublishTag limit={lead.publishLimit} />
                        <div className="text-gray-400 text-sm">{lead.phoneNumber}</div>
                      </div>
                      <select
                        value={lead.status || "חדש"}
                        onChange={(e) => handleStatusChange(lead, e.target.value)}
                        disabled={convertingId !== null}
                        className={`text-xs border rounded-full px-2 py-0.5 bg-transparent cursor-pointer ${cfg.badge} ${convertingId ? 'opacity-50 cursor-not-allowed' : ''}`}
                      >
                        {Object.keys(statusConfig).map((s) => (
                          <option key={s} value={s} className="bg-gray-900 text-white">{s}</option>
                        ))}
                      </select>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-sm">
                      <div><span className="text-gray-400">תאריך: </span><span className="text-white">{safeFormat(lead.eventDate, "d/M/yyyy")}</span></div>
                      <div><span className="text-gray-400">חבילה: </span><span className="text-white">{lead.packageChoice || "—"}</span></div>
                      <div><span className="text-gray-400">סכום: </span><span className="text-white">₪{(lead.finalPrice || 0).toLocaleString()}</span></div>
                      <div><span className="text-gray-400">יתרה: </span><span className={balance === 0 ? "text-green-400" : "text-red-400"}>₪{balance.toLocaleString()}</span></div>
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <Button size="sm" onClick={() => { setEditingLead(lead); setIsFormOpen(true); }} className="border-gray-700 text-gray-300 bg-transparent border text-xs">עריכה</Button>
                      <Button size="sm" onClick={() => handleContractButtonClick(lead)} className="text-blue-400 bg-transparent border border-blue-700 text-xs">חוזה</Button>
                      <Button size="sm" onClick={() => handleQuestionnaireButtonClick(lead)} className="text-purple-400 bg-transparent border border-purple-700 text-xs">שאלון</Button>
                      <Button size="sm" onClick={() => setInvoiceLead(lead)} className="text-emerald-400 bg-transparent border border-emerald-700 text-xs">חשבונית</Button>
                      {canDelete && (
                        <Button size="sm" onClick={() => handleDelete(lead.id)} className="text-red-400 bg-transparent border border-red-800 text-xs"><Trash2 className="w-3 h-3" /></Button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      <LeadFormDialog
        isOpen={isFormOpen}
        onClose={() => setIsFormOpen(false)}
        lead={editingLead}
        packagePrices={packagePrices}
        // ליד שנוצר עכשיו נפתח מיד בפאנל הצד. בלי זה צריך לאתר אותו מחדש: מיון
        // ברירת המחדל הוא event_asc, ולכן חתונה ב-2027 נוחתת בתחתית ~300 שורות.
        onSaved={(created) => { setIsFormOpen(false); loadLeads(); if (created?.id) setSelectedLead(created); }}
      />
      <LeadContractDialog
        isOpen={!!contractLead}
        onClose={() => setContractLead(null)}
        lead={contractLead}
        onSigned={() => { setContractLead(null); loadLeads(); }}
      />
      <QuestionnaireAnswersDialog
        isOpen={!!questionnaireLead}
        onClose={() => setQuestionnaireLead(null)}
        lead={questionnaireLead}
      />
      <InvoiceDialog
        isOpen={!!invoiceLead}
        onClose={() => setInvoiceLead(null)}
        coupleNames={invoiceLead?.coupleNames}
        eventDate={invoiceLead?.eventDate}
        venueName={invoiceLead?.venueName}
        clientEmail={invoiceLead?.email}
        clientPhone={invoiceLead?.phoneNumber}
        leadId={invoiceLead?.id}
        // Same balance math as the side panel: invoices when there are any, else total_paid.
        remainingBalance={invoiceLead ? (invoiceLead.finalPrice || 0) - ((invoiceLead.invoicesList || []).reduce((sum, inv) => sum + (inv.amount || 0), 0) || invoiceLead.totalPaid || 0) : undefined}
        eventId={invoiceLead ? (eventByLeadId.get(invoiceLead.id)?.id || invoiceLead.linkedEventId) : undefined}
        // Runs when the success screen is closed (InvoiceDialog defers it) — the dialog is
        // already closed by then.
        onInvoiceCreated={() => { loadLeads(); }}
      />
      <ManualPaymentModal
        isOpen={!!manualPaymentLead}
        onClose={() => setManualPaymentLead(null)}
        lead={manualPaymentLead}
        onSaved={() => { setManualPaymentLead(null); loadLeads(); }}
      />
      <LeadCSVImportDialog
        isOpen={isCSVImportOpen}
        onClose={() => setIsCSVImportOpen(false)}
        onSuccess={loadLeads}
      />

      {/* Duplicate Dialog */}
      {showDuplicateDialog && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4" dir="rtl">
          <div className="bg-gray-900 border border-gray-700 rounded-xl max-w-2xl max-h-[80vh] overflow-auto p-6 space-y-4">
            <h2 className="text-xl font-bold text-yellow-400">⚠️ נמצאו {duplicates.length} קבוצות כפילויות</h2>
            <div className="space-y-3 max-h-[50vh] overflow-y-auto">
              {duplicates.map((dup, idx) => (
                <div key={idx} className="bg-gray-800/50 border border-yellow-700/30 rounded-lg p-3 space-y-2">
                  <div className="text-sm font-semibold text-gray-300">
                    {dup.type === 'source_lead_id' ? '🔗 ליד:' : '🔢 Studio ID:'} {dup.key}
                  </div>
                  <div className="space-y-1">
                    {dup.events.map((evt, i) => (
                      <div key={evt.id} className="text-xs text-gray-400 flex items-center gap-2">
                        {i === 0 && <span className="bg-green-600 text-white px-2 py-0.5 rounded text-[10px] font-bold">שמור</span>}
                        {i > 0 && <span className="bg-red-600 text-white px-2 py-0.5 rounded text-[10px] font-bold">מחק</span>}
                        <span>{evt.coupleNames || '—'} | {evt.date || '—'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <div className="flex gap-2 pt-4 border-t border-gray-700">
              <button onClick={() => { setShowDuplicateDialog(false); setDuplicates([]); }} className="flex-1 px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg font-medium">ביטול</button>
              <button onClick={handleDeleteDuplicates} className="flex-1 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg font-medium font-bold">מחק כפילויות ✓</button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Status Change Dialog */}
      {bulkStatusDialogOpen && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4" dir="rtl">
          <div className="bg-gray-900 border border-gray-700 rounded-xl max-w-md p-6 space-y-4">
            <h2 className="text-xl font-bold text-white">שינוי סטטוס לכל המסומנים</h2>
            <p className="text-sm text-gray-400">בחר סטטוס חדש עבור {selectedIds.size} לידים</p>
            <div className="space-y-2">
              {Object.keys(statusConfig).map((status) => (
                <button
                  key={status}
                  onClick={() => {
                    setSelectedBulkStatus(status);
                  }}
                  className={`w-full px-4 py-3 rounded-lg border text-left font-medium transition-all ${
                    selectedBulkStatus === status
                      ? 'bg-yellow-500/20 border-yellow-500 text-yellow-400'
                      : `${statusConfig[status].badge} border hover:opacity-80`
                  }`}
                >
                  {status}
                </button>
              ))}
            </div>
            <div className="flex gap-2 pt-4 border-t border-gray-700">
              <button
                onClick={() => {
                  setBulkStatusDialogOpen(false);
                  setSelectedBulkStatus(null);
                }}
                className="flex-1 px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg font-medium"
              >
                ביטול
              </button>
              <button
                onClick={() => handleBulkStatusChange(selectedBulkStatus)}
                disabled={!selectedBulkStatus || convertingId === 'bulk'}
                className="flex-1 px-4 py-2 bg-yellow-500 hover:bg-yellow-600 text-gray-900 rounded-lg font-bold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {convertingId === 'bulk' ? 'שומר...' : 'עדכן'}
              </button>
            </div>
          </div>
        </div>
      )}

      <UnifiedSidePanel
        isOpen={!!selectedLead}
        onClose={() => setSelectedLead(null)}
        lead={selectedLead}
        event={selectedLead?.id ? events.find(e => e.sourceLeadId === selectedLead.id || e.leadId === selectedLead.id) : null}
        staffMembers={staffMembers}
        onLeadUpdated={loadLeads}
        onEventUpdated={loadLeads}
        onStaffMembersChanged={refetchStaffMembers}
      />

      <FollowUpReminderDialog
        isOpen={followUpDialogOpen}
        onClose={() => setFollowUpDialogOpen(false)}
        leads={leads}
        onSent={loadLeads}
      />
    </div>
  );
}