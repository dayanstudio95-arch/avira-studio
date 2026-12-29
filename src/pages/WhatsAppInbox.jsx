import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/api/supabaseClient";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { MessageSquare, AlertTriangle, Bot, Flame, Send, Settings2, FlaskConical, X, SlidersHorizontal } from "lucide-react";
import { Link } from "react-router-dom";
import ConversationList from "@/components/whatsapp/ConversationList";
import ConversationThread from "@/components/whatsapp/ConversationThread";
import LeadFormDialog from "@/components/leads/LeadFormDialog";
import WhatsAppFollowUpDialog, { FOLLOWUP_AFTER_DAYS_KEY } from "@/components/whatsapp/WhatsAppFollowUpDialog";
import WhatsAppFollowUpSettingsDialog from "@/components/whatsapp/WhatsAppFollowUpSettingsDialog";
import BotSimulator from "@/components/whatsapp/BotSimulator";
import { usePermission } from "@/lib/permissions";
import { phoneDigits, CONTACT_TYPE_LABELS } from "@/components/whatsapp/whatsappInboxShared";
import { isAwaitingFollowUp, isManuallyFlagged, followUpsSentToday } from "@/lib/followUpQueue";

// WhatsApp inbox — every conversation the studio's WhatsApp number is having, shown
// like WhatsApp itself, with the ability to reply from here.
//
// The lead bot (whatsapp-webhook + _shared/whatsappIntent.ts) is live: strangers whose
// first message passes the gate get a greeting, questions and the price list. This
// screen shows all of it and lets a human take over; every step and its settings are
// laid out in /BotControlCenter.
//
// What the dry run adds (migration 0056): every inbound message now carries the verdict
// the Stage 2 gate would have reached — see the 🤖 markers on the bubbles and the
// "הבוט היה עונה" filter. Reviewing those is the whole point: Stage 1's first day showed
// that two thirds of the chats labelled "unknown" were vendors, a colleague and personal
// chats, so `contact_type` alone was never going to be a safe enough gate to switch a
// bot on behind. The verdicts make the new content gate checkable by reading the inbox.
//
// Lead creation is deliberately manual. The "צור ליד" button opens the normal
// LeadFormDialog pre-filled from the conversation — it does NOT create a lead by
// itself. That is a decision, not an omission: automation-engine's
// runQuestionnaireReminder (automation-engine/index.ts, runQuestionnaireReminder)
// selects leads purely by event_date falling 1-35 days out, with no status filter, so
// a lead auto-created for a couple marrying soon would immediately queue a "please
// fill in the questionnaire" message to a stranger who has only asked for a price.
//
// Polling rather than realtime: this is a low-traffic inbox on an app that has no
// Supabase realtime subscriptions anywhere else. A short refetch interval keeps the
// thread live without introducing a new connection model.
const CONVERSATIONS_REFETCH_MS = 15000;
const MESSAGES_REFETCH_MS = 10000;
// Every whatsapp_messages column except `raw`. The new ones (sender_*, quoted_*,
// media_*) come from migration 0067 — run it before deploying this screen.
const MESSAGE_COLUMNS =
  "id, tenant_id, conversation_id, id_message, direction, type_webhook, type_message, body_text, " +
  "media_url, created_at, bot_would_reply, bot_skip_reason, sender_chat_id, sender_name, " +
  "quoted_id_message, media_path, media_mime, media_size";

export default function WhatsAppInbox() {
  const { canUseWhatsAppInbox } = usePermission();
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState(null);
  const [searchTerm, setSearchTerm] = useState("");
  // Opens on "לא מוכר" — new people, the actual work — not on everything (2026-09-23).
  const [contactFilter, setContactFilter] = useState("unknown");
  const [leadDialogValues, setLeadDialogValues] = useState(null);
  // Captured when the dialog opens: the user can change the selected conversation
  // while the form is up, and the lead must link back to the one it was opened from.
  const [leadDialogConversationId, setLeadDialogConversationId] = useState(null);
  const [isFollowUpOpen, setIsFollowUpOpen] = useState(false);
  const [isFollowUpSettingsOpen, setIsFollowUpSettingsOpen] = useState(false);
  const [isSimulatorOpen, setIsSimulatorOpen] = useState(false);

  // Whether the bot is actually switched on, read from the same app_settings row the
  // webhook reads. null while loading, so the banner renders nothing rather than
  // flashing the wrong state. Parsed exactly as the server parses it
  // (_shared/whatsappBotSend.ts): only an affirmative value counts as on.
  const { data: botEnabled = null } = useQuery({
    queryKey: ["whatsappBotEnabled"],
    queryFn: async () => {
      const rows = await base44.entities.AppSetting.list();
      const row = rows.find((r) => r.key === "whatsapp_bot_enabled");
      return ["true", "1", "yes"].includes(String(row?.value || "").toLowerCase());
    },
    enabled: canUseWhatsAppInbox,
  });

  // Days of silence after the price list before someone enters the follow-up queue.
  // Set in WhatsAppFollowUpSettingsDialog; 0 (the default) is the behaviour the queue
  // always had.
  const { data: followUpAfterDays = 0 } = useQuery({
    queryKey: ["whatsappFollowUpAfterDays"],
    queryFn: async () => {
      const rows = await base44.entities.AppSetting.filter({ key: FOLLOWUP_AFTER_DAYS_KEY });
      const n = parseInt(rows?.[0]?.value, 10);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    },
    enabled: canUseWhatsAppInbox,
  });

  const { data: conversations = [], isLoading: isLoadingConversations } = useQuery({
    queryKey: ["whatsappConversations"],
    queryFn: () => base44.entities.WhatsAppConversation.list("-lastMessageAt", 300),
    refetchInterval: CONVERSATIONS_REFETCH_MS,
    enabled: canUseWhatsAppInbox,
  });

  const selectedConversation = useMemo(
    () => conversations.find((c) => c.id === selectedId) || null,
    [conversations, selectedId]
  );

  // The NEWEST 500, shown oldest-first (2026-10-05). It used to ask for the oldest 500,
  // so a thread past 500 messages silently stopped showing anything new. `raw` (the
  // full Green API payload) is left out — the screen never reads it, and it was most
  // of every 10-second refresh.
  const { data: rawMessages = [], isLoading: isLoadingMessages } = useQuery({
    queryKey: ["whatsappMessages", selectedId],
    queryFn: async () => {
      const rows = await base44.entities.WhatsAppMessage.filter(
        { conversationId: selectedId }, "-createdDate", 500, MESSAGE_COLUMNS
      );
      return rows.reverse();
    },
    enabled: !!selectedId && canUseWhatsAppInbox,
    refetchInterval: MESSAGES_REFETCH_MS,
  });

  // Delivery receipts for our own messages in this thread (✓ / ✓✓ / read / failed).
  // Empty until `outgoingWebhook` is switched on in Green API; then each bubble gets
  // its tick. Older messages simply have none.
  const outboundIds = useMemo(
    () => rawMessages.filter((m) => m.direction !== "inbound" && m.idMessage).map((m) => m.idMessage),
    [rawMessages]
  );
  const { data: statusById = {} } = useQuery({
    queryKey: ["whatsappMessageStatus", selectedId, outboundIds.length, outboundIds[outboundIds.length - 1]],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("whatsapp_message_status")
        .select("id_message, status")
        .in("id_message", outboundIds.slice(-200));
      if (error) throw error;
      return Object.fromEntries((data || []).map((r) => [r.id_message, r.status]));
    },
    enabled: outboundIds.length > 0 && canUseWhatsAppInbox,
    refetchInterval: MESSAGES_REFETCH_MS,
  });

  const messages = useMemo(() => {
    const textById = Object.fromEntries(rawMessages.map((m) => [m.idMessage, m.bodyText || m.typeMessage || ""]));
    return rawMessages.map((m) => ({
      ...m,
      deliveryStatus: statusById[m.idMessage] || null,
      quotedText: m.quotedIdMessage ? textById[m.quotedIdMessage] || "הודעה קודמת" : null,
    }));
  }, [rawMessages, statusById]);

  const filteredConversations = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return conversations.filter((c) => {
      // Groups are hidden from every view except their own chip (owner's request,
      // 2026-09-15: "אני לא רוצה לראות את הקבוצות במערכת"). They are still recorded by
      // the webhook — the bot never replies in one, and the rows are the audit trail of
      // that — they just don't belong in a sales inbox.
      if (c.contactType === "group") return contactFilter === "group";
      // Same for staff (2026-09-15, "אותו דבר לגבי צוות"): a photographer confirming a
      // shift is not a sales conversation.
      if (c.contactType === "staff") return contactFilter === "staff";
      // The first three filters are work queues, not contact_types — see the filter
      // list in ConversationList.jsx.
      if (contactFilter === "hot") {
        if (c.leadTemperature !== "hot") return false;
      } else if (contactFilter === "pricelist_sent") {
        if (c.state !== "PRICELIST_SENT") return false;
      } else if (contactFilter === "awaiting_followup") {
        if (!isAwaitingFollowUp(c, followUpAfterDays)) return false;
      } else if (contactFilter === "followup_sent") {
        if (!c.followupSentAt) return false;

      } else if (contactFilter === "would_reply") {
        if (!c.botWouldReplyAt) return false;
      } else if (contactFilter !== "all" && c.contactType !== contactFilter) {
        return false;
      }
      if (!q) return true;
      // Numbers are compared digits-to-digits (see phoneDigits) — the exact string the
      // owner pastes from WhatsApp never matches what the webhook stores otherwise.
      const qDigits = phoneDigits(q);
      const phoneHit =
        qDigits.length >= 3 &&
        (phoneDigits(c.phone).includes(qDigits) || phoneDigits(c.chatId).includes(qDigits));
      return (
        phoneHit ||
        String(c.displayName || "").toLowerCase().includes(q) ||
        String(c.coupleNames || "").toLowerCase().includes(q)
      );
    });
  }, [conversations, searchTerm, contactFilter, followUpAfterDays]);

  // How much of the inbound traffic is actually new business — the single number
  // Stage 1 exists to measure before the bot is allowed to answer anybody.
  // Header count matches what the list shows by default — groups and staff are hidden.
  const visibleCount = useMemo(
    () => conversations.filter((c) => c.contactType !== "group" && c.contactType !== "staff").length,
    [conversations]
  );

  const unknownCount = useMemo(
    () => conversations.filter((c) => c.contactType === "unknown").length,
    [conversations]
  );

  // The dry-run number, and the one the Stage 2 decision actually rests on: how many
  // conversations the bot would have answered by itself. `unknownCount` measures how
  // many strangers wrote in; this measures how many of them the gate let through.
  // Reviewing the gap between the two is what the dry run is for.
  const wouldReplyCount = useMemo(
    () => conversations.filter((c) => c.botWouldReplyAt).length,
    [conversations]
  );

  // The two commercial queues, and the reason the whole flow collects details before
  // sending a price list rather than after.
  //
  // They are one population split by a single fact — did the customer reply to the
  // price list:
  //   hotCount      — they replied and Claude rated it as wanting to move forward.
  //   followUpQueue — they didn't reply at all, and nobody has nudged them yet.
  // A conversation is never in both, which is what makes "who do I chase today"
  // answerable instead of a judgement call.
  const hotCount = useMemo(
    () => conversations.filter((c) => c.leadTemperature === "hot").length,
    [conversations]
  );

  const followUpQueue = useMemo(
    () => conversations.filter((c) => isAwaitingFollowUp(c, followUpAfterDays)),
    [conversations, followUpAfterDays]
  );

  // Manual follow-up flag (migration 0064): the owner sent the price list from his own
  // phone, or simply wants this one chased. Toggle — a second press clears it.
  const toggleFollowUpFlagMutation = useMutation({
    mutationFn: ({ id, flag }) =>
      base44.entities.WhatsAppConversation.update(id, { followupFlaggedAt: flag ? new Date().toISOString() : null }),
    onSuccess: (_, { flag }) => {
      queryClient.invalidateQueries({ queryKey: ["whatsappConversations"] });
      toast.success(flag ? "סומן לפולו-אפ — יופיע ברשימת הממתינים" : "הסימון לפולו-אפ הוסר");
    },
    onError: (err) => toast.error(err.message || "שגיאה בסימון לפולו-אפ"),
  });

  // Manual contact-type override (migration 0062). Stamped so the webhook never
  // re-derives it from the phone tables; see ContactTypeBadge.jsx for why it matters.
  const changeContactTypeMutation = useMutation({
    mutationFn: ({ id, contactType }) =>
      base44.entities.WhatsAppConversation.update(id, {
        contactType,
        contactTypeManualAt: new Date().toISOString(),
      }),
    onSuccess: (_, { contactType }) => {
      queryClient.invalidateQueries({ queryKey: ["whatsappConversations"] });
      toast.success(
        contactType === "unknown"
          ? "סומן כ'לא מוכר' — הבוט יוכל לענות בשיחה הזו"
          : `סומן כ'${CONTACT_TYPE_LABELS[contactType] || contactType}' — הבוט לא יענה בשיחה הזו`
      );
    },
    onError: (err) => toast.error(err.message || "שגיאה בשינוי סוג איש הקשר"),
  });
  const handleChangeContactType = (conv, contactType) =>
    changeContactTypeMutation.mutate({ id: conv.id, contactType });

  const toggleBotMutation = useMutation({
    mutationFn: ({ id, botEnabled }) =>
      base44.entities.WhatsAppConversation.update(id, { botEnabled }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["whatsappConversations"] }),
    onError: (err) => toast.error(err.message || "שגיאה בעדכון מצב הבוט"),
  });

  // Reply. Reuses the existing send-whatsapp-message Edge Function (Green API) rather
  // than adding a second send path — it already resolves the tenant's gateway/instance/
  // token and formats the phone number server-side.
  //
  // The sent message is NOT inserted here. Green API reports our own API sends back as
  // an `outgoingAPIMessageReceived` webhook, which whatsapp-webhook records with the
  // real idMessage; writing a row here too would produce a duplicate the dedupe
  // constraint can't catch (it would have no idMessage to match on). Hence the short
  // refetch interval above and the "תוך כמה שניות" hint in the reply box.
  const sendMutation = useMutation({
    mutationFn: async ({ conversation, text }) => {
      // The conversation's own WhatsApp id (2026-10-05). Turning it into a phone number
      // and prefixing 972 sent replies to numbers from abroad, groups and @lid chats to
      // the wrong place.
      const chatId = conversation.chatId || null;
      const phone = conversation.phone || null;
      if (!chatId && !phone) throw new Error("אין מספר טלפון תקין לשיחה זו");
      const result = await base44.functions.invoke("sendWhatsAppMessage", { chatId, to: phone, message: text });
      if (result.data?.error) throw new Error(result.data.error);
      // A human is now in this conversation — silence the bot in it immediately rather
      // than waiting for the outgoing webhook to come back and do it.
      if (conversation.botEnabled) {
        await base44.entities.WhatsAppConversation.update(conversation.id, { botEnabled: false }).catch(() => {});
      }
      return true;
    },
    onSuccess: (_data, variables) => {
      variables.onSent?.();
      queryClient.invalidateQueries({ queryKey: ["whatsappConversations"] });
      queryClient.invalidateQueries({ queryKey: ["whatsappMessages", selectedId] });
      toast.success("ההודעה נשלחה");
    },
    onError: (err) => toast.error(err.message || "שגיאה בשליחת ההודעה"),
  });

  const handleSend = (text, onSent) => {
    if (!selectedConversation) return;
    sendMutation.mutate({ conversation: selectedConversation, text, onSent });
  };

  // Pre-fills the standard lead form from whatever the conversation already knows.
  // guest_count has no column on `leads`, so it goes into the notes field along with a
  // pointer back to where this came from.
  const handleOpenCreateLead = () => {
    if (!selectedConversation) return;
    const c = selectedConversation;
    const noteParts = [];
    if (c.guestCountText || c.guestCount) noteParts.push(`כמות מוזמנים: ${c.guestCountText || c.guestCount}`);
    // `leads` has no source column yet, so the attribution rides in the notes — enough
    // to answer "did this one come from the ad?" when it closes.
    if (c.source === "facebook_ad") {
      noteParts.push(`הגיע דרך מודעה בפייסבוק${c.sourceAdTitle ? ` (${c.sourceAdTitle})` : ""}`);
    }
    noteParts.push(`נוצר משיחת וואטסאפ עם ${c.phone || c.chatId}`);

    setLeadDialogConversationId(c.id);
    setLeadDialogValues({
      coupleNames: c.coupleNames || c.displayName || "",
      eventDate: c.eventDate || "",
      phoneNumber: c.callbackPhone || c.phone || "",
      venueName: c.venue || "",
      notes: noteParts.join(" | "),
    });
  };

  const handleLeadSaved = async (createdLead) => {
    const conversationId = leadDialogConversationId;
    setLeadDialogValues(null);
    setLeadDialogConversationId(null);

    // Link the conversation to the lead immediately.
    //
    // This used to be left entirely to the server, which re-derives contact_type by
    // phone match on the NEXT inbound message. That leaves a real gap: until then the
    // conversation still reads `unknown`, and `unknown` is the one contact_type the bot
    // is allowed to answer — so a person who has just become a real lead could still be
    // greeted by the bot as a stranger. LeadFormDialog has always passed the created
    // lead back; the inbox simply wasn't using it.
    if (conversationId && createdLead?.id) {
      try {
        await base44.entities.WhatsAppConversation.update(conversationId, {
          contactType: "lead",
          matchedLeadId: createdLead.id,
        });
        toast.success("הליד נוצר והשיחה סומנה כ'ליד קיים'");
      } catch {
        // Not fatal: the server will still re-classify on the next inbound message.
        toast.success("הליד נוצר. השיחה תסומן כ'ליד קיים' בהודעה הבאה");
      }
    } else {
      toast.success("הליד נוצר. השיחה תסומן כ'ליד קיים' בהודעה הבאה");
    }

    queryClient.invalidateQueries({ queryKey: ["whatsappConversations"] });
  };

  // UI-layer gate only — the real boundary is 0054_whatsapp_bot.sql's RLS policies,
  // which restrict both tables to the same four roles regardless of what renders here.
  // Declared after every hook so hook order stays stable.
  if (!canUseWhatsAppInbox) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-10 text-center" dir="rtl">
        <div className="text-4xl">🔒</div>
        <p className="text-gray-400">אין לך הרשאה לצפות בשיחות הוואטסאפ.</p>
      </div>
    );
  }

  return (
    // MOBILE (rewritten 2026-09-23 after the owner reported the page was unusable on a
    // phone). Three things were wrong, all from a desktop-only layout:
    //   1. The title row held seven pills with no wrapping, so it was wider than the
    //      screen and the WHOLE PAGE scrolled sideways — every screenshot he sent was
    //      cut off on the right.
    //   2. `grid-cols-1` stacked the list and the thread in one clipped column, showing
    //      half of each. A phone shows one at a time: the list, or — once a conversation
    //      is picked — the thread with a back button.
    //   3. The height assumed no app header; on mobile Layout.jsx adds one (~73px), so
    //      the composer sat below the fold. `dvh` also tracks the browser's own chrome.
    // Desktop (md and up) renders exactly as before.
    <div
      className={`flex h-[calc(100dvh-73px)] min-w-0 flex-col overflow-x-hidden p-2 md:h-[calc(100vh-2rem)] md:p-4 ${
        selectedConversation ? "max-md:p-0" : ""
      }`}
      dir="rtl"
    >
      <div className={`mb-2 min-w-0 md:mb-3 ${selectedConversation ? "hidden md:block" : ""}`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <MessageSquare className="h-5 w-5 shrink-0 text-yellow-400 md:h-6 md:w-6" />
            <h1 className="truncate text-lg font-bold text-white md:text-2xl">שיחות וואטסאפ</h1>
            <span className="hidden text-sm text-gray-500 lg:inline">
              {visibleCount} שיחות · {unknownCount} ממספרים לא מוכרים
            </span>
          </div>
        {/* Reflects the real master switch, not a hardcoded claim. This banner used to
              read "מצב יבש — ...ולא שולח כלום" unconditionally, which was true during the
              dry run and became a lie the moment Stage 2 shipped: the studio could have
              had a live bot while the screen insisted nothing was being sent. A status
              banner that can be wrong is worse than no banner. */}
          {botEnabled === null ? null : botEnabled ? (
            <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-300">
              <Bot className="h-3.5 w-3.5" />
              <span className="md:hidden">הבוט פעיל</span>
              <span className="hidden md:inline">הבוט פעיל — פניות חדשות ממספרים לא מוכרים מקבלות מענה אוטומטי</span>
            </div>
          ) : (
            <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-1.5 text-xs text-blue-300">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span className="md:hidden">הבוט כבוי</span>
              <span className="hidden md:inline">הבוט כבוי — ההודעות נרשמות, לא נשלחת אף תשובה</span>
            </div>
          )}
        </div>
        {/* One horizontally scrollable strip on a phone; wraps normally on desktop. */}
        <div className="-mx-2 mt-2 flex items-center gap-2 overflow-x-auto px-2 pb-1 [scrollbar-width:none] md:mx-0 md:flex-wrap md:overflow-visible md:px-0 [&::-webkit-scrollbar]:hidden">
          {/* The two commercial counters, before the diagnostic one. These are the
              numbers that translate into money; wouldReplyCount is for auditing the
              gate. */}
          {hotCount > 0 && (
            <button
              type="button"
              onClick={() => setContactFilter("hot")}
              className="inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-500/10 shrink-0 whitespace-nowrap px-2.5 py-1 text-xs text-red-300 transition-colors hover:bg-red-500/20"
            >
              <Flame className="h-3.5 w-3.5" />
              {hotCount} לידים חמים
            </button>
          )}
          {followUpQueue.length > 0 && (
            <button
              type="button"
              onClick={() => setContactFilter("awaiting_followup")}
              className="inline-flex items-center gap-1 rounded-full border border-yellow-500/40 bg-yellow-500/10 shrink-0 whitespace-nowrap px-2.5 py-1 text-xs text-yellow-300 transition-colors hover:bg-yellow-500/20"
            >
              <Send className="h-3.5 w-3.5" />
              {followUpQueue.length} ממתינים לפולו-אפ
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsFollowUpSettingsOpen(true)}
            className="inline-flex items-center gap-1 rounded-full border border-gray-600 bg-gray-800/60 shrink-0 whitespace-nowrap px-2.5 py-1 text-xs text-gray-300 transition-colors hover:bg-gray-700"
            title="נוסח הפולו-אפ ומתי שיחה נכנסת לתור"
          >
            <Settings2 className="h-3.5 w-3.5" />
            הגדרות פולו-אפ
          </button>
          <button
            type="button"
            onClick={() => setIsSimulatorOpen(true)}
            className="inline-flex items-center gap-1 rounded-full border border-gray-600 bg-gray-800/60 shrink-0 whitespace-nowrap px-2.5 py-1 text-xs text-gray-300 transition-colors hover:bg-gray-700"
            title="מה הבוט היה עונה להודעה מסוימת — בלי לשלוח כלום"
          >
            <FlaskConical className="h-3.5 w-3.5" />
            בדוק את הבוט
          </button>
          <a
            href="/chat"
            className="inline-flex items-center gap-1 rounded-full border border-yellow-500/50 bg-yellow-500/10 shrink-0 whitespace-nowrap px-2.5 py-1 text-xs font-semibold text-yellow-300 transition-colors hover:bg-yellow-500/20"
            title="הגרסה החדשה של דף השיחות — אפשר גם להתקין באייפון"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            אווירה צ'אט החדש
          </a>
          <Link
            to="/BotControlCenter"
            className="inline-flex items-center gap-1 rounded-full border border-blue-500/40 bg-blue-500/10 shrink-0 whitespace-nowrap px-2.5 py-1 text-xs text-blue-300 transition-colors hover:bg-blue-500/20"
            title="כל השלבים שהבוט עובר, וההגדרות של כל שלב"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            איך הבוט עובד
          </Link>
          {wouldReplyCount > 0 && (
            <button
              type="button"
              onClick={() => setContactFilter("would_reply")}
              className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 shrink-0 whitespace-nowrap px-2.5 py-1 text-xs text-emerald-300 transition-colors hover:bg-emerald-500/20"
            >
              <Bot className="h-3.5 w-3.5" />
              הבוט היה עונה ל-{wouldReplyCount}
            </button>
          )}
        </div>
      </div>

      <div className={`grid min-h-0 min-w-0 flex-1 grid-cols-1 overflow-hidden border-gray-800 md:grid-cols-[320px_1fr] md:rounded-xl md:border ${selectedConversation ? "" : "rounded-xl border"}`}>
        <div className={`min-h-0 min-w-0 ${selectedConversation ? "hidden md:block" : ""}`}>
        <ConversationList
          conversations={filteredConversations}
          isLoading={isLoadingConversations}
          selectedId={selectedId}
          onSelect={setSelectedId}
          searchTerm={searchTerm}
          onSearchChange={setSearchTerm}
          contactFilter={contactFilter}
          onContactFilterChange={setContactFilter}
          onChangeContactType={handleChangeContactType}
          awaitingCount={followUpQueue.length}
          hotCount={hotCount}
          onSendFollowUp={() => setIsFollowUpOpen(true)}
        />
        </div>
        <div className={`min-h-0 min-w-0 ${selectedConversation ? "" : "hidden md:block"}`}>
        <ConversationThread
          onBack={() => setSelectedId(null)}
          conversation={selectedConversation}
          messages={messages}
          isLoading={isLoadingMessages}
          onSend={handleSend}
          isSending={sendMutation.isPending}
          onToggleBot={(botEnabled) =>
            selectedConversation && toggleBotMutation.mutate({ id: selectedConversation.id, botEnabled })
          }
          isTogglingBot={toggleBotMutation.isPending}
          onCreateLead={handleOpenCreateLead}
          onChangeContactType={handleChangeContactType}
          onToggleFollowUpFlag={(flag) =>
            selectedConversation && toggleFollowUpFlagMutation.mutate({ id: selectedConversation.id, flag })
          }
          isFlaggedForFollowUp={selectedConversation ? isManuallyFlagged(selectedConversation) : false}
        />
        </div>
      </div>

      {/* Nothing is written until the user presses שמור inside this dialog. */}
      <LeadFormDialog
        isOpen={!!leadDialogValues}
        onClose={() => {
          setLeadDialogValues(null);
          setLeadDialogConversationId(null);
        }}
        lead={null}
        initialValues={leadDialogValues}
        packagePrices={{}}
        onSaved={handleLeadSaved}
      />

      {isSimulatorOpen && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4" dir="rtl">
          <div className="bg-gray-900 border border-gray-700 rounded-xl max-w-2xl w-full max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between p-5 border-b border-gray-800">
              <h2 className="text-white text-lg font-semibold">בדוק מה הבוט היה עונה</h2>
              <button onClick={() => setIsSimulatorOpen(false)} className="text-gray-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5">
              <BotSimulator />
            </div>
          </div>
        </div>
      )}

      <WhatsAppFollowUpSettingsDialog
        isOpen={isFollowUpSettingsOpen}
        onClose={() => setIsFollowUpSettingsOpen(false)}
        onSaved={() => queryClient.invalidateQueries({ queryKey: ["whatsappFollowUpAfterDays"] })}
      />

      <WhatsAppFollowUpDialog
        isOpen={isFollowUpOpen}
        onClose={() => setIsFollowUpOpen(false)}
        conversations={followUpQueue}
        sentToday={followUpsSentToday(conversations, new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" }))}
        onSent={() => queryClient.invalidateQueries({ queryKey: ["whatsappConversations"] })}
      />
    </div>
  );
}
