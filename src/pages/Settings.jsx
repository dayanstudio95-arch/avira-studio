import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { DollarSign, Save, Users, Edit, Trash2, Plus, Upload, Download, FileText, Plug, MessageCircle, Building2, History, Bell, ShieldCheck, Loader2, Sparkles, ClipboardList, Settings as SettingsIcon } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "@/lib/SupabaseAuthContext";
import { isAdmin } from "@/lib/permissions";
import IntegrationsTab from "../components/settings/IntegrationsTab";
import AuditLogTab from "../components/settings/AuditLogTab";
import NotificationsSettingsTab from "../components/settings/NotificationsSettingsTab";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { STAFF_JOB_ROLES, staffJobRoleLabel } from "@/lib/staffRoles";
import { getStaffRateForRole } from "@/lib/staffRates";
import CSVImportDialog from "../components/CSVImportDialog";
import StaffImportDialog from "../components/settings/StaffImportDialog";
import PricingManagement from "../components/settings/PricingManagement";
import MessageTemplatesTab from "../components/settings/MessageTemplatesTab";
import StaffRatesEditor from "../components/settings/StaffRatesEditor";
import EditorPortalAccess from "../components/settings/EditorPortalAccess";
import UsersTab from "../components/settings/UsersTab";
import WorkspaceTab from "../components/settings/WorkspaceTab";
import StudioDetailsCard from "../components/settings/StudioDetailsCard";
import StudioSignatureCard from "../components/settings/StudioSignatureCard";
import QuietHoursCard from "../components/settings/QuietHoursCard";
import FinancialDefaultsCard from "../components/settings/FinancialDefaultsCard";
import DataBackupCard from "../components/settings/DataBackupCard";
import RecycleBinCard from "../components/settings/RecycleBinCard";
import AiSalesAssistCard from "../components/settings/AiSalesAssistCard";
import ReactQuill from "react-quill";
import "react-quill/dist/quill.snow.css";
import { DEFAULT_CONTRACT_TERMS } from "@/lib/defaultContractTerms";
import { downloadEventsBackupPdf } from "@/lib/eventsBackupPdf";
import { toast } from "sonner";
import { todayInIsrael } from "@/lib/localDate";
import PageIcon from "@/components/layout/PageIcon";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import QuestionnaireSettingsTab from "@/components/settings/QuestionnaireSettingsTab";

const VALID_SETTINGS_TABS = ["workspace", "users", "contract", "pricing", "team", "templates", "ai", "integrations", "notifications", "data", "audit"];

export default function Settings() {
  const { user } = useAuth();
  const canViewAuditLog = isAdmin(user);
  const [searchParams] = useSearchParams();
  // Lets other pages (e.g. TeamMembers.jsx's "עריכת/הוספת אנשי צוות בהגדרות" button)
  // deep-link straight into a specific tab via ?tab=team instead of always landing on
  // "workspace" — falls back to the original default for any unrecognized/missing value.
  const requestedTab = searchParams.get("tab");
  const initialTab = VALID_SETTINGS_TABS.includes(requestedTab) ? requestedTab : "workspace";

  const [staffMembers, setStaffMembers] = useState([]);
  const [isStaffLoading, setIsStaffLoading] = useState(true);
  const [editingStaff, setEditingStaff] = useState(null);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [newStaff, setNewStaff] = useState({ name: "", role: "photographer", defaultRate: 0, phoneNumber: "", email: "", ratesByRole: [] });
  const [editStaffData, setEditStaffData] = useState(null);
  // What is typed in "מספרי וואטסאפ נוספים" (0107) — kept apart from the record that is saved; only the parsed list is.
  const [extraPhonesDraft, setExtraPhonesDraft] = useState(null);
  useEffect(() => setExtraPhonesDraft(null), [editStaffData?.id]);
  const [isEditStaffDialogOpen, setIsEditStaffDialogOpen] = useState(false);
  const [isPropagatingRate, setIsPropagatingRate] = useState(false);
  const [retroFromDate, setRetroFromDate] = useState("");
  const [retroToDate, setRetroToDate] = useState("");
  const [isRetroUpdating, setIsRetroUpdating] = useState(false);
  const [isEventImportOpen, setIsEventImportOpen] = useState(false);
  const [isStaffImportOpen, setIsStaffImportOpen] = useState(false);
  const [masterContractTerms, setMasterContractTerms] = useState(DEFAULT_CONTRACT_TERMS);
  const [isSavingContract, setIsSavingContract] = useState(false);
  const [contractSettingId, setContractSettingId] = useState(null);

  useEffect(() => {
    loadStaff();
    loadContractSetting();
  }, []);

  const loadContractSetting = async () => {
    try {
      const settings = await base44.entities.AppSetting.filter({ key: "defaultContractTerms" });
      if (settings && settings.length > 0) {
        setMasterContractTerms(settings[0].value || DEFAULT_CONTRACT_TERMS);
        setContractSettingId(settings[0].id);
      }
    } catch (error) {
      console.error("Error loading contract setting:", error);
    }
  };

  const handleSaveContractTerms = async () => {
    setIsSavingContract(true);
    try {
      if (contractSettingId) {
        await base44.entities.AppSetting.update(contractSettingId, { value: masterContractTerms });
      } else {
        const created = await base44.entities.AppSetting.create({ key: "defaultContractTerms", value: masterContractTerms });
        setContractSettingId(created.id);
      }
      toast.success("תנאי החוזה עודכנו בהצלחה");
    } catch (error) {
      toast.error("שגיאה בשמירת תנאי החוזה");
    }
    setIsSavingContract(false);
  };

  const loadStaff = async () => {
    setIsStaffLoading(true);
    try {
      const data = await base44.entities.StaffMember.list();
      setStaffMembers(data);
    } catch (error) {
      console.error("Error loading staff:", error);
    }
    setIsStaffLoading(false);
  };

  const handleAddStaff = async () => {
    if (!newStaff.name) return;
    try {
      await base44.entities.StaffMember.create(newStaff);
      setNewStaff({ name: "", role: "photographer", defaultRate: 0 });
      setIsDialogOpen(false);
      loadStaff();
    } catch (error) {
      console.error("Error adding staff:", error);
    }
  };

  const handleUpdateStaff = async (id, updates) => {
    try {
      await base44.entities.StaffMember.update(id, updates);
      loadStaff();
      setEditingStaff(null);
      setIsEditStaffDialogOpen(false);
      setEditStaffData(null);
    } catch (error) {
      console.error("Error updating staff:", error);
    }
  };

  // Rates in events.team[].cost are a one-time snapshot taken when a staff
  // member is assigned to an event (see getStaffRateForRole call sites) --
  // editing a rate here normally does NOT retroactively change any
  // already-assigned event, past or future (matches the same "snapshot,
  // never live-joined" pattern used for album order pricing). This is an
  // explicit, separate action the studio opts into: save the new rate AND
  // refresh the stored cost on every future (today or later), already-assigned
  // event for this staff member -- regardless of role (matches whatever role
  // they're actually assigned as on each event) and regardless of whether
  // that event is already marked paid, per explicit product decision.
  const handleUpdateStaffAndPropagateRate = async (id, updates) => {
    setIsPropagatingRate(true);
    try {
      // Match against the currently-saved name, not any new name typed in
      // this edit -- events.team[].staffMemberName is a plain string
      // snapshot, so renaming a staff member here doesn't retroactively
      // rename them on already-assigned events (same as the regular "שמור"
      // save; renaming propagation is a separate, unrelated concern).
      const original = staffMembers.find(s => s.id === id);
      const matchName = original?.name || updates.name;

      await base44.entities.StaffMember.update(id, updates);

      const allEvents = await base44.entities.Event.list();
      const todayStr = todayInIsrael();

      const eventsToUpdate = allEvents
        .filter(e => e.date && e.date >= todayStr)
        .map(e => {
          const team = e.team || [];
          let changed = false;
          const newTeam = team.map(member => {
            if (member.staffMemberName !== matchName) return member;
            const newCost = getStaffRateForRole(updates, member.role);
            if (newCost === member.cost) return member;
            changed = true;
            return { ...member, cost: newCost };
          });
          return changed ? { id: e.id, newTeam } : null;
        })
        .filter(Boolean);

      await Promise.all(
        eventsToUpdate.map(({ id: eventId, newTeam }) =>
          base44.entities.Event.update(eventId, { team: newTeam })
        )
      );

      loadStaff();
      setEditingStaff(null);
      setIsEditStaffDialogOpen(false);
      setEditStaffData(null);
      toast.success(
        eventsToUpdate.length > 0
          ? `התעריף עודכן ב-${eventsToUpdate.length} אירועים עתידיים`
          : "התעריף נשמר (לא נמצאו אירועים עתידיים לעדכון)"
      );
    } catch (error) {
      console.error("Error propagating staff rate to future events:", error);
      toast.error("שגיאה בעדכון התעריף באירועים העתידיים");
    }
    setIsPropagatingRate(false);
  };

  // One-off manual backfill for a specific past/mixed date range (unlike the
  // "future events" action above, which is intentionally always scoped to
  // today-and-later) -- e.g. correcting a rate that was already wrong for
  // several months of already-assigned events before the rate was fixed here.
  // Explicit opt-in, studio-triggered per staff member with an explicit date
  // range, so it can never accidentally rewrite unrelated events.
  const handleUpdateStaffAndBackfillRange = async () => {
    if (!editStaffData) return;
    if (!retroFromDate || !retroToDate) {
      toast.error("יש לבחור טווח תאריכים (מ- ועד)");
      return;
    }
    if (retroFromDate > retroToDate) {
      toast.error("תאריך ההתחלה חייב להיות לפני תאריך הסיום (או שווה לו)");
      return;
    }
    setIsRetroUpdating(true);
    try {
      const original = staffMembers.find(s => s.id === editStaffData.id);
      const matchName = original?.name || editStaffData.name;

      await base44.entities.StaffMember.update(editStaffData.id, editStaffData);

      const allEvents = await base44.entities.Event.list();
      const eventsToUpdate = allEvents
        .filter(e => e.date && e.date >= retroFromDate && e.date <= retroToDate)
        .map(e => {
          const team = e.team || [];
          let changed = false;
          const newTeam = team.map(member => {
            if (member.staffMemberName !== matchName) return member;
            const newCost = getStaffRateForRole(editStaffData, member.role);
            if (newCost === member.cost) return member;
            changed = true;
            return { ...member, cost: newCost };
          });
          return changed ? { id: e.id, newTeam } : null;
        })
        .filter(Boolean);

      await Promise.all(
        eventsToUpdate.map(({ id: eventId, newTeam }) =>
          base44.entities.Event.update(eventId, { team: newTeam })
        )
      );

      loadStaff();
      setEditingStaff(null);
      setIsEditStaffDialogOpen(false);
      setEditStaffData(null);
      setRetroFromDate("");
      setRetroToDate("");
      toast.success(
        eventsToUpdate.length > 0
          ? `התעריף עודכן ב-${eventsToUpdate.length} אירועים בטווח שנבחר`
          : "לא נמצאו אירועים מתאימים בטווח שנבחר"
      );
    } catch (error) {
      console.error("Error backfilling staff rate for date range:", error);
      toast.error("שגיאה בעדכון התעריף בטווח התאריכים");
    }
    setIsRetroUpdating(false);
  };

  const handleDeleteStaff = async (id) => {
    if (!await confirmDialog("האם אתה בטוח שברצונך למחוק את איש הצוות?")) return;
    try {
      await base44.entities.StaffMember.delete(id);
      loadStaff();
    } catch (error) {
      console.error("Error deleting staff:", error);
    }
  };

  const handleExportEvents = async () => {
    try {
      const events = await base44.entities.Event.list();
      const csvContent = [
        ['תאריך', 'שם הזוג', 'טלפון', 'אולם', 'סכום ברוטו', 'אחוז מע"ם', 'סטטוס תשלום', 'הערות'].join(','),
        ...events.map(e => [
          e.date || '',
          e.coupleNames || '',
          e.phoneNumber || '',
          e.venue || '',
          e.totalAmountGross || 0,
          e.vatPercent ?? 18,
          e.clientPaymentStatus || 'Unpaid',
          (e.notes || '').replace(/,/g, ';')
        ].join(','))
      ].join('\n');

      const blob = new Blob(['﻿' + csvContent], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `events_export_${new Date().toISOString().split('T')[0]}.csv`;
      link.click();
    } catch (error) {
      console.error("Export error:", error);
    }
  };

  const handleExportStaff = async () => {
    try {
      const staff = await base44.entities.StaffMember.list();
      const csvContent = [
        ['שם', 'תפקיד', 'תעריף ברירת מחדל'].join(','),
        ...staff.map(s => [
          s.name || '',
          s.role || '',
          s.defaultRate || 0
        ].join(','))
      ].join('\n');

      const blob = new Blob(['﻿' + csvContent], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `staff_export_${new Date().toISOString().split('T')[0]}.csv`;
      link.click();
    } catch (error) {
      console.error("Export error:", error);
    }
  };

  // "Safety net" PDF: full upcoming-events list including the assigned team
  // (date, couple, venue, phone, and every crew member) — so there's always an
  // offline-readable copy on your own device even if the live system is ever
  // unreachable. See src/lib/eventsBackupPdf.js for the generator; the
  // automatic weekly WhatsApp version of this same idea is documented in
  // DEPLOYMENT.md section 9.
  const [isExportingBackup, setIsExportingBackup] = useState(false);
  const handleExportEventsBackupPdf = async () => {
    setIsExportingBackup(true);
    try {
      const events = await base44.entities.Event.list();
      await downloadEventsBackupPdf(events);
      toast.success("קובץ הגיבוי הורד בהצלחה");
    } catch (error) {
      console.error("Backup PDF export error:", error);
      toast.error("שגיאה ביצירת קובץ הגיבוי");
    }
    setIsExportingBackup(false);
  };

  return (
    <div className="e-page min-h-screen bg-gray-950 p-4 md:p-8">
      <div className="max-w-4xl mx-auto">
        <div className="mb-8 flex items-center gap-4">
          <PageIcon icon={SettingsIcon} tone="slate" />
          <div>
            <h1 className="text-3xl md:text-4xl font-bold text-white mb-1">הגדרות</h1>
            <p className="text-slate-400">כל הגדרות המערכת במקום אחד</p>
          </div>
        </div>

        <Tabs defaultValue={initialTab} dir="rtl" className="mb-6">
          <TabsList className="bg-gray-800 border border-gray-700 mb-6 w-full justify-start flex-wrap h-auto">
            <TabsTrigger value="workspace" className="data-[state=active]:bg-yellow-400 data-[state=active]:text-gray-900 text-gray-300">
              <Building2 className="w-4 h-4 ml-1" />
              סביבת עבודה
            </TabsTrigger>
            <TabsTrigger value="contract" className="data-[state=active]:bg-yellow-400 data-[state=active]:text-gray-900 text-gray-300">
              <FileText className="w-4 h-4 ml-1" />
              חוזה
            </TabsTrigger>
            {/* 2026-10-24: the production questionnaire's questions (QuestionnaireSettingsTab) */}
            <TabsTrigger value="questionnaire" className="data-[state=active]:bg-yellow-400 data-[state=active]:text-gray-900 text-gray-300">
              <ClipboardList className="w-4 h-4 ml-1" />
              שאלון הפקה
            </TabsTrigger>
            <TabsTrigger value="pricing" className="data-[state=active]:bg-yellow-400 data-[state=active]:text-gray-900 text-gray-300">
              <DollarSign className="w-4 h-4 ml-1" />
              תמחור והנחות
            </TabsTrigger>
            <TabsTrigger value="team" className="data-[state=active]:bg-yellow-400 data-[state=active]:text-gray-900 text-gray-300">
              <Users className="w-4 h-4 ml-1" />
              צוות ואוטומציות
            </TabsTrigger>
            <TabsTrigger value="users" className="data-[state=active]:bg-yellow-400 data-[state=active]:text-gray-900 text-gray-300">
              <Users className="w-4 h-4 ml-1" />
              משתמשים
            </TabsTrigger>
            <TabsTrigger value="templates" className="data-[state=active]:bg-yellow-400 data-[state=active]:text-gray-900 text-gray-300">
              <MessageCircle className="w-4 h-4 ml-1" />
              תבניות הודעה
            </TabsTrigger>
            <TabsTrigger value="ai" className="data-[state=active]:bg-yellow-400 data-[state=active]:text-gray-900 text-gray-300">
              <Sparkles className="w-4 h-4 ml-1" />
              עוזר מכירות AI
            </TabsTrigger>
            <TabsTrigger value="integrations" className="data-[state=active]:bg-yellow-400 data-[state=active]:text-gray-900 text-gray-300">
              <Plug className="w-4 h-4 ml-1" />
              חיבורים
            </TabsTrigger>
            <TabsTrigger value="notifications" className="data-[state=active]:bg-yellow-400 data-[state=active]:text-gray-900 text-gray-300">
              <Bell className="w-4 h-4 ml-1" />
              התראות
            </TabsTrigger>
            <TabsTrigger value="data" className="data-[state=active]:bg-yellow-400 data-[state=active]:text-gray-900 text-gray-300">
              <Upload className="w-4 h-4 ml-1" />
              ייבוא / ייצוא
            </TabsTrigger>
            {canViewAuditLog && (
              <TabsTrigger value="audit" className="data-[state=active]:bg-yellow-400 data-[state=active]:text-gray-900 text-gray-300">
                <History className="w-4 h-4 ml-1" />
                יומן פעילות
              </TabsTrigger>
            )}
          </TabsList>

          {/* סביבת עבודה */}
          <TabsContent value="workspace" className="space-y-6">
            <WorkspaceTab />
            <StudioDetailsCard />
          </TabsContent>

          {/* משתמשים */}
          <TabsContent value="users">
            <UsersTab />
          </TabsContent>

          {/* חוזה */}
          <TabsContent value="contract">
            <div className="space-y-6">
            <StudioSignatureCard />
            <Card className="bg-gray-900/50 border-gray-800 backdrop-blur-sm">
              <CardHeader className="border-b border-gray-800">
                <CardTitle className="text-white flex items-center gap-2">
                  <FileText className="w-5 h-5 text-yellow-400" />
                  ניהול חוזה ברירת מחדל
                </CardTitle>
              </CardHeader>
              <CardContent className="p-6">
                <p className="text-gray-400 text-sm mb-4">
                  הטקסט שתכתוב כאן יתמלא אוטומטית בכל ליד חדש. ניתן לערוך את החוזה לכל ליד בנפרד מבלי לשנות את הנוסח הכאן.
                  <br />
                  טיפ: כדי שסכום העסקה בחוזה יתעדכן אוטומטית לפי המחיר הסופי שנקבע לכל ליד, השתמשו במקום המספר בביטוי{" "}
                  <code className="bg-gray-800 text-yellow-400 px-1 rounded">{"{{FINAL_PRICE}}"}</code>{" "}
                  (לדוגמה: "סך התמורה: {"{{FINAL_PRICE}}"} ש״ח").
                </p>
                <div className="rounded-md overflow-hidden mb-4" dir="rtl">
                  <style>{`
                    .master-contract-quill .ql-toolbar { background: #374151; border-color: #4b5563; }
                    .master-contract-quill .ql-toolbar .ql-stroke { stroke: #d1d5db; }
                    .master-contract-quill .ql-toolbar .ql-fill { fill: #d1d5db; }
                    .master-contract-quill .ql-toolbar .ql-picker { color: #d1d5db; }
                    .master-contract-quill .ql-container { background: #1f2937; border-color: #4b5563; color: #f3f4f6; min-height: 300px; font-size: 13px; }
                    .master-contract-quill .ql-editor { direction: rtl; text-align: right; }
                  `}</style>
                  <ReactQuill
                    className="master-contract-quill"
                    value={masterContractTerms}
                    onChange={setMasterContractTerms}
                    modules={{
                      toolbar: [
                        [{ header: [2, 3, false] }],
                        ["bold", "italic", "underline"],
                        [{ list: "ordered" }, { list: "bullet" }],
                        ["clean"],
                      ],
                    }}
                  />
                </div>
                <Button
                  onClick={handleSaveContractTerms}
                  disabled={isSavingContract}
                  className="bg-yellow-400 hover:bg-yellow-500 text-gray-900 font-semibold"
                >
                  <Save className="w-4 h-4 mr-2" />
                  {isSavingContract ? "שומר..." : "שמור נוסח חוזה"}
                </Button>
              </CardContent>
            </Card>
            </div>
          </TabsContent>

          {/* תמחור והנחות */}
          <TabsContent value="pricing">
            <div className="space-y-6">
              <PricingManagement />
              <FinancialDefaultsCard />

              {/* D7 (owner's decision, 2026-10-07): "ניהול הנחות" hidden — discounts saved here were read by
                  nothing; real discounts live on the lead (base price → discount → final price). The
                  discount_presets table and its rows are untouched. */}
            </div>
          </TabsContent>

          {/* צוות ואוטומציות */}
          <TabsContent value="team">
            <div className="space-y-6">
              <Card className="bg-gray-900/50 border-gray-800 backdrop-blur-sm">
                <CardHeader className="border-b border-gray-800">
                  <div className="flex items-center justify-between">
                    <CardTitle className="text-white flex items-center gap-2">
                      <Users className="w-5 h-5 text-yellow-400" />
                      ניהול אנשי צוות
                    </CardTitle>
                    <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
                      <DialogTrigger asChild>
                        <Button size="sm" className="bg-yellow-400 hover:bg-yellow-500 text-gray-900">
                          <Plus className="w-4 h-4 mr-2" />
                          הוסף איש צוות
                        </Button>
                      </DialogTrigger>
                      <DialogContent className="bg-gray-900 border-gray-800 text-white">
                        <DialogHeader>
                          <DialogTitle>הוסף איש צוות חדש</DialogTitle>
                        </DialogHeader>
                        <div className="space-y-4 py-4">
                          <div className="space-y-2">
                            <Label>שם</Label>
                            <Input
                              value={newStaff.name}
                              onChange={(e) => setNewStaff({...newStaff, name: e.target.value})}
                              className="bg-gray-800 border-gray-700 text-white"
                              placeholder="הכנס שם"
                            />
                          </div>
                          <div className="space-y-2">
                            <Label>תפקיד</Label>
                            <Select value={newStaff.role} onValueChange={(val) => setNewStaff({...newStaff, role: val})}>
                              <SelectTrigger className="bg-gray-800 border-gray-700 text-white">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent className="bg-gray-900 border-gray-700 text-white">
                                {STAFF_JOB_ROLES.map(r => (
                                  <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="space-y-2">
                            <Label>מחיר ברירת מחדל (₪)</Label>
                            <Input
                              type="number"
                              value={newStaff.defaultRate}
                              onChange={(e) => setNewStaff({...newStaff, defaultRate: parseFloat(e.target.value) || 0})}
                              className="bg-gray-800 border-gray-700 text-white"
                            />
                          </div>
                          <StaffRatesEditor staff={newStaff} onChange={setNewStaff} />
                          <div className="space-y-2">
                            <Label>מספר טלפון</Label>
                            <Input
                              type="tel"
                              value={newStaff.phoneNumber}
                              onChange={(e) => setNewStaff({...newStaff, phoneNumber: e.target.value})}
                              placeholder="05X-XXXXXXX"
                              className="bg-gray-800 border-gray-700 text-white"
                            />
                          </div>
                          <div className="space-y-2">
                            <Label>אימייל (לזימון יומן)</Label>
                            <Input
                              type="email"
                              value={newStaff.email}
                              onChange={(e) => setNewStaff({...newStaff, email: e.target.value})}
                              placeholder="example@email.com"
                              className="bg-gray-800 border-gray-700 text-white"
                            />
                          </div>
                        </div>
                        <DialogFooter>
                          <Button onClick={handleAddStaff} className="bg-yellow-400 hover:bg-yellow-500 text-gray-900">
                            הוסף
                          </Button>
                        </DialogFooter>
                      </DialogContent>
                    </Dialog>
                  </div>
                </CardHeader>

                {/* Edit Staff Dialog */}
                <Dialog open={isEditStaffDialogOpen} onOpenChange={setIsEditStaffDialogOpen}>
                  <DialogContent className="bg-gray-900 border-gray-800 text-white">
                    <DialogHeader>
                      <DialogTitle>ערוך איש צוות</DialogTitle>
                    </DialogHeader>
                    {editStaffData && (
                      <div className="space-y-4 py-4">
                        <div className="space-y-2">
                          <Label>שם</Label>
                          <Input value={editStaffData.name} onChange={(e) => setEditStaffData({...editStaffData, name: e.target.value})} className="bg-gray-800 border-gray-700 text-white" />
                        </div>
                        <div className="space-y-2">
                          <Label>תפקיד</Label>
                          <Select value={editStaffData.role} onValueChange={(val) => setEditStaffData({...editStaffData, role: val})}>
                            <SelectTrigger className="bg-gray-800 border-gray-700 text-white"><SelectValue /></SelectTrigger>
                            <SelectContent className="bg-gray-900 border-gray-700 text-white">
                              {STAFF_JOB_ROLES.map(r => (
                                <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-2">
                          <Label>מחיר ברירת מחדל (₪)</Label>
                          <Input type="number" value={editStaffData.defaultRate || 0} onChange={(e) => setEditStaffData({...editStaffData, defaultRate: parseFloat(e.target.value) || 0})} className="bg-gray-800 border-gray-700 text-white" />
                        </div>
                        {editStaffData && <StaffRatesEditor staff={editStaffData} onChange={setEditStaffData} />}
                        <div className="space-y-2">
                          <Label>מספר טלפון</Label>
                          <Input type="tel" value={editStaffData.phoneNumber || ""} onChange={(e) => setEditStaffData({...editStaffData, phoneNumber: e.target.value})} placeholder="05X-XXXXXXX" className="bg-gray-800 border-gray-700 text-white" />
                        </div>
                        {/* 0107: the other numbers he writes from (a business WhatsApp), comma-separated. */}
                        <div className="space-y-2">
                          <Label>מספרי וואטסאפ נוספים (למשל מספר עסקי)</Label>
                          <Input
                            type="text"
                            dir="ltr"
                            value={extraPhonesDraft ?? (editStaffData.extraPhones || []).join(", ")}
                            onChange={(e) => {
                              setExtraPhonesDraft(e.target.value);
                              setEditStaffData({...editStaffData, extraPhones: e.target.value.split(/[,\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 5)});
                            }}
                            placeholder="05X-XXXXXXX, 05X-XXXXXXX"
                            className="bg-gray-800 border-gray-700 text-white"
                            data-testid="staff-extra-phones"
                          />
                          <p className="text-xs text-gray-500">צ'אט מכל אחד מהמספרים נחשב שלו — גם לקליטת חשבוניות.</p>
                        </div>
                        <div className="space-y-2">
                          <Label>אימייל (לזימון יומן)</Label>
                          <Input type="email" value={editStaffData.email || ""} onChange={(e) => setEditStaffData({...editStaffData, email: e.target.value})} placeholder="example@email.com" className="bg-gray-800 border-gray-700 text-white" />
                        </div>
                        {/* "חשבוניות מהצוות" (2026-11-02, 0106): what document he issues, and how he is paid. */}
                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-2">
                            <Label>סוג עוסק (לחשבוניות)</Label>
                            <select value={editStaffData.invoiceType || ""} onChange={(e) => setEditStaffData({...editStaffData, invoiceType: e.target.value || null})} className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-sm text-white" data-testid="staff-invoice-type">
                              <option value="">לא צוין</option>
                              <option value="authorized">עוסק מורשה — חשבונית מס</option>
                              <option value="exempt">עוסק פטור — קבלה</option>
                              <option value="none">לא מוציא מסמכים (לפי הסכם)</option>
                            </select>
                          </div>
                          <div className="space-y-2">
                            <Label>תדירות תשלום</Label>
                            <select value={editStaffData.payCycle || ""} onChange={(e) => setEditStaffData({...editStaffData, payCycle: e.target.value || null})} className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-sm text-white">
                              <option value="">לא צוין</option>
                              <option value="per_event">אחרי כל אירוע</option>
                              <option value="monthly">בסוף החודש</option>
                            </select>
                          </div>
                        </div>
                        {["editor", "photographer"].includes(editStaffData.role) && editStaffData.id && <EditorPortalAccess staff={editStaffData} />}
                        <div className="space-y-2 border-t border-gray-800 pt-4">
                          <Label>תיקון תעריף רטרואקטיבי (אופציונלי)</Label>
                          <p className="text-xs text-gray-500">
                            שומר את התעריף שלמעלה, וגם מעדכן אותו באירועים קיימים (כולל בעבר, לא רק מהיום והלאה) בטווח התאריכים שתבחרו — לדוגמה, לתקן חודשים שכבר עברו לפני שהתעריף הזה תוקן כאן.
                          </p>
                          <div className="flex gap-2">
                            <Input type="date" value={retroFromDate} onChange={(e) => setRetroFromDate(e.target.value)} className="bg-gray-800 border-gray-700 text-white" />
                            <Input type="date" value={retroToDate} onChange={(e) => setRetroToDate(e.target.value)} className="bg-gray-800 border-gray-700 text-white" />
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={handleUpdateStaffAndBackfillRange}
                            disabled={isRetroUpdating || !retroFromDate || !retroToDate}
                            className="w-full border-yellow-500/40 bg-yellow-500/10 text-yellow-400 hover:bg-yellow-500/20"
                          >
                            {isRetroUpdating && <Loader2 className="w-4 h-4 ml-2 animate-spin" />}
                            עדכן גם אירועים בטווח שנבחר
                          </Button>
                        </div>
                      </div>
                    )}
                    <DialogFooter className="flex-col sm:flex-row gap-2 sm:gap-2">
                      <Button variant="outline" onClick={() => setIsEditStaffDialogOpen(false)} disabled={isPropagatingRate || isRetroUpdating} className="border-gray-700 bg-gray-800 text-gray-300">ביטול</Button>
                      <Button
                        variant="outline"
                        onClick={() => handleUpdateStaffAndPropagateRate(editStaffData.id, editStaffData)}
                        disabled={isPropagatingRate || isRetroUpdating}
                        title="שומר את התעריף החדש וגם מעדכן אותו בכל האירועים העתידיים (מהיום ואילך) שבהם איש הצוות הזה כבר משובץ"
                        className="border-yellow-500/40 bg-yellow-500/10 text-yellow-400 hover:bg-yellow-500/20"
                      >
                        {isPropagatingRate && <Loader2 className="w-4 h-4 ml-2 animate-spin" />}
                        עדכן גם באירועים עתידיים
                      </Button>
                      <Button onClick={() => handleUpdateStaff(editStaffData.id, editStaffData)} disabled={isPropagatingRate || isRetroUpdating} className="bg-yellow-400 hover:bg-yellow-500 text-gray-900">שמור</Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>

                <CardContent className="p-6">
                  {isStaffLoading ? (
                    <div className="space-y-3">
                      {Array(3).fill(0).map((_, i) => (
                        <div key={i} className="h-16 bg-gray-800 rounded-lg animate-pulse" />
                      ))}
                    </div>
                  ) : staffMembers.length === 0 ? (
                    <p className="text-gray-400 text-center py-8">אין אנשי צוות במערכת</p>
                  ) : (
                    <div className="space-y-3">
                      {staffMembers.map((staff) => (
                        <div key={staff.id} className="flex items-center justify-between p-4 bg-gray-800/50 rounded-lg">
                          <div className="flex-1">
                            <div>
                              <p className="text-white font-medium">{staff.name}</p>
                              <p className="text-sm text-gray-400">
                                {staffJobRoleLabel(staff.role)} • ₪{staff.defaultRate?.toLocaleString() || 0}
                                {staff.phoneNumber && ` • ${staff.phoneNumber}`}
                              </p>
                              {staff.email && <p className="text-xs text-blue-400 mt-0.5">✉ {staff.email}</p>}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => { setEditStaffData({...staff}); setIsEditStaffDialogOpen(true); setRetroFromDate(""); setRetroToDate(""); }}
                              className="text-gray-400 hover:text-yellow-400"
                            >
                              <Edit className="w-4 h-4" />
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleDeleteStaff(staff.id)}
                              className="text-gray-400 hover:text-red-400"
                            >
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* D6 (owner's decision, 2026-10-07): the second "ניהול אנשי צוות" table (a duplicate of the
                  card above, without rates) and the disabled "ניהול אוטומציות" cards were removed. */}
            </div>
          </TabsContent>

          {/* תבניות הודעה */}
          <TabsContent value="questionnaire">
            <QuestionnaireSettingsTab />
          </TabsContent>

          <TabsContent value="templates">
            <div className="space-y-6">
              <MessageTemplatesTab />
              <QuietHoursCard />
            </div>
          </TabsContent>

          {/* חיבורים */}
          <TabsContent value="ai">
            <AiSalesAssistCard />
          </TabsContent>

          <TabsContent value="integrations">
            <div className="space-y-6">
              <IntegrationsTab />
            </div>
          </TabsContent>

          {/* התראות */}
          <TabsContent value="notifications">
            <NotificationsSettingsTab />
          </TabsContent>

          {/* ייבוא / ייצוא */}
          <TabsContent value="data">
            {/* Above the CSV tools on purpose: those exist for reading data in Excel
                and drop most columns; this is the one that actually protects it. */}
            <div className="mb-6 space-y-6">
              <DataBackupCard />
              <RecycleBinCard />
            </div>
            <Card className="bg-gray-900/50 border-gray-800 backdrop-blur-sm">
              <CardHeader className="border-b border-gray-800">
                <CardTitle className="text-white flex items-center gap-2">
                  <Upload className="w-5 h-5 text-yellow-400" />
                  ייבוא וייצוא נתונים
                </CardTitle>
              </CardHeader>
              <CardContent className="p-6">
                <div className="space-y-6">
                  <div>
                    <h3 className="text-sm font-semibold text-gray-400 mb-3">ייבוא נתונים</h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <Button
                        onClick={() => setIsEventImportOpen(true)}
                        variant="outline"
                        className="border-gray-700 bg-gray-800 text-gray-300 hover:bg-gray-700 hover:text-yellow-400 hover:border-yellow-400 h-auto py-4"
                      >
                        <div className="flex flex-col items-center gap-2 w-full">
                          <Upload className="w-8 h-8" />
                          <span className="font-semibold">ייבוא אירועים</span>
                          <span className="text-xs text-gray-500">העלה קובץ CSV עם אירועים</span>
                        </div>
                      </Button>

                      <Button
                        onClick={() => setIsStaffImportOpen(true)}
                        variant="outline"
                        className="border-gray-700 bg-gray-800 text-gray-300 hover:bg-gray-700 hover:text-yellow-400 hover:border-yellow-400 h-auto py-4"
                      >
                        <div className="flex flex-col items-center gap-2 w-full">
                          <Upload className="w-8 h-8" />
                          <span className="font-semibold">ייבוא אנשי צוות</span>
                          <span className="text-xs text-gray-500">העלה קובץ CSV עם אנשי צוות</span>
                        </div>
                      </Button>
                    </div>
                  </div>

                  <div>
                    <h3 className="text-sm font-semibold text-gray-400 mb-3">ייצוא נתונים</h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <Button
                        onClick={handleExportEvents}
                        variant="outline"
                        className="border-gray-700 bg-gray-800 text-gray-300 hover:bg-gray-700 hover:text-green-400 hover:border-green-400 h-auto py-4"
                      >
                        <div className="flex flex-col items-center gap-2 w-full">
                          <Download className="w-8 h-8" />
                          <span className="font-semibold">ייצוא אירועים</span>
                          <span className="text-xs text-gray-500">הורד CSV של כל האירועים</span>
                        </div>
                      </Button>

                      <Button
                        onClick={handleExportStaff}
                        variant="outline"
                        className="border-gray-700 bg-gray-800 text-gray-300 hover:bg-gray-700 hover:text-green-400 hover:border-green-400 h-auto py-4"
                      >
                        <div className="flex flex-col items-center gap-2 w-full">
                          <Download className="w-8 h-8" />
                          <span className="font-semibold">ייצוא אנשי צוות</span>
                          <span className="text-xs text-gray-500">הורד CSV של כל אנשי הצוות</span>
                        </div>
                      </Button>
                    </div>
                  </div>

                  <div>
                    <h3 className="text-sm font-semibold text-gray-400 mb-3">רשת ביטחון — גיבוי אירועים</h3>
                    <p className="text-xs text-gray-500 mb-3">
                      קובץ PDF עם כל האירועים העתידיים, כולל הזוג, הטלפון, המקום וכל חברי הצוות המשובצים —
                      כדאי להוריד מדי פעם ולשמור על הטלפון/מחשב, כדי שתמיד תדעו איפה אתם עובדים גם אם המערכת
                      לא זמינה. בנוסף, המערכת יכולה לשלוח עדכון דומה אוטומטית כל שבוע בוואטסאפ — ראו הגדרות → התראות.
                    </p>
                    <Button
                      onClick={handleExportEventsBackupPdf}
                      disabled={isExportingBackup}
                      variant="outline"
                      className="border-yellow-400/50 bg-gray-800 text-gray-300 hover:bg-gray-700 hover:text-yellow-400 hover:border-yellow-400 h-auto py-4 w-full md:w-auto md:px-8"
                    >
                      <div className="flex items-center gap-2">
                        {isExportingBackup ? <Loader2 className="w-5 h-5 animate-spin" /> : <ShieldCheck className="w-5 h-5" />}
                        <span className="font-semibold">{isExportingBackup ? "יוצר קובץ..." : "הורד רשימת גיבוי מלאה (PDF)"}</span>
                      </div>
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* יומן פעילות */}
          {canViewAuditLog && (
            <TabsContent value="audit">
              <AuditLogTab />
            </TabsContent>
          )}
        </Tabs>

        {/* Import Dialogs */}
        <CSVImportDialog
          isOpen={isEventImportOpen}
          onClose={() => setIsEventImportOpen(false)}
          onSuccess={() => {}}
        />
        <StaffImportDialog
          isOpen={isStaffImportOpen}
          onClose={() => setIsStaffImportOpen(false)}
          onSuccess={loadStaff}
        />
      </div>
    </div>
  );
}
