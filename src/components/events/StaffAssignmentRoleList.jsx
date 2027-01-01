import React, { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { base44 } from "@/api/base44Client";
import { toast } from "sonner";
import { getStaffRateForRole } from "@/lib/staffRates";
import { StaffPickerCell } from "./EventsTableWithBulkDelete";
import SameDayEventsCard from "./SameDayEventsCard";
import MoveCrewDialog from "./MoveCrewDialog";
import RequestedStaffBox from "./RequestedStaffBox";
import PublishLimitBox from "./PublishLimit";
import { sameDayOthers } from "@/lib/sameDayCrew";

// Shared per-role staff-assignment list -- 5 fixed role slots (photographer1/2,
// videographer/2, editor), each with a gold "בחר" popover picker. Originally
// built inline for MobileStaffAssignmentSheet.jsx's bottom sheet; extracted
// here so StaffScheduling.jsx's desktop list/calendar views can render the
// exact same structure (no Sheet wrapper needed) instead of duplicating the
// logic, per the studio's explicit request to match the mobile layout on
// desktop too -- desktop previously had its own, different "אנשי צוות זמינים"
// grid + role-toggle-buttons design here.
export default function StaffAssignmentRoleList({ event, staffMembers, events, onRefresh, sendCalendarInviteByName, onFindReplacement }) {
  const [editingKey, setEditingKey] = useState(null);
  const [editingEditor, setEditingEditor] = useState(false);
  const [removingKey, setRemovingKey] = useState(null);
  // { source, fromSlot, open } — a name picked in "באותו יום"; kept after closing so the
  // window doesn't flash empty while it fades out
  const [moving, setMoving] = useState(null);

  if (!event) return null;

  // Both callers keep the event in their own state as a FROZEN SNAPSHOT taken
  // when the sheet was opened -- EventsTableWithBulkDelete.jsx:356
  // (`setSelectedEventForTeamSheet(event)`) and StaffScheduling.jsx's
  // `selectedEvent`, whose loadData() only assigns it when nothing is selected
  // yet (:58). Neither refreshes that snapshot when onRefresh() re-fetches, so
  // a write succeeded, the list reloaded, and this component still rendered the
  // old team -- the reported "it says הוסר but the name is still there until I
  // close and re-open the sheet". Re-opening worked precisely because it read a
  // fresh object out of the reloaded list.
  //
  // Fixed here rather than in the two callers because `events` -- which IS
  // refreshed, and is already passed in for StaffPickerCell's conflict check --
  // makes one lookup fix both of them without either changing.
  //
  // This also closes a real data bug, not just a display one: every handler
  // below rebuilds `team` by filtering the current array, so two removals in a
  // row off a stale snapshot would have RESURRECTED the first person removed.
  //
  // Falls back to the prop when the event isn't in the list (e.g. an active
  // filter no longer matches it), so the sheet can never render blank.
  const liveEvent = events?.find(e => e.id === event.id) || event;

  const photographers = staffMembers.filter(s => s.role === 'photographer');
  const videographers = staffMembers.filter(s => s.role === 'videographer');
  const editors = staffMembers.filter(s => s.role === 'editor');

  const handleRemoveTeamMember = async (staffName) => {
    const newTeam = (liveEvent.team || []).filter(m => m.staffMemberName !== staffName);
    await base44.entities.Event.update(liveEvent.id, { team: newTeam });
    onRefresh?.();
  };

  // Explicit "הסר" removal, added because the tiny "×" glyph inside the assigned
  // badge is unreliable on touch: it is a ~12px hit target sitting inside a much
  // larger button that opens the picker Popover, so a finger that misses by a few
  // pixels opens the picker instead of removing -- which is exactly the reported
  // "sometimes it works, sometimes it doesn't". This button is a SIBLING of the
  // Popover (never inside PopoverTrigger), is sized for touch, and surfaces
  // failures instead of swallowing them -- an update that threw previously left
  // the row unchanged with no message at all, indistinguishable from a missed tap.
  //
  // Scoped to this component on purpose: StaffPickerCell's own "×" is left exactly
  // as-is because the same component renders the dense desktop events table, where
  // there is no room for a text button and no touch problem to solve.
  const removeAssignment = async (key, staffName, predicate) => {
    if (removingKey) return;
    setRemovingKey(key);
    try {
      const newTeam = (liveEvent.team || []).filter(predicate);
      await base44.entities.Event.update(liveEvent.id, { team: newTeam });
      toast.success(`${staffName} הוסר מהאירוע`);
      // Awaited on purpose: the removingKey lock must outlive the re-fetch, or
      // a second "הסר" tapped straight after this one would still be reading
      // the pre-removal team and would put the first person back.
      await onRefresh?.();
    } catch (error) {
      console.error("Failed to remove team member:", error);
      toast.error("שגיאה בהסרת איש הצוות מהאירוע");
    } finally {
      setRemovingKey(null);
    }
  };

  // A plain render helper, deliberately NOT a component declared inside the render
  // body -- that would get a fresh identity every render and remount the button
  // each time removingKey changes.
  const renderRemoveButton = (removeKey, staffName, predicate) => (
    <button
      type="button"
      disabled={removingKey === removeKey}
      onClick={() => removeAssignment(removeKey, staffName, predicate)}
      title={`הסר את ${staffName} מהאירוע`}
      className="shrink-0 min-h-[36px] px-3 py-2 rounded-md text-xs font-semibold border transition-colors bg-red-500/15 text-red-400 border-red-500/30 hover:bg-red-500/25 active:bg-red-500/30 disabled:opacity-50"
    >
      {removingKey === removeKey ? '...' : 'הסר'}
    </button>
  );

  const videoEditor = liveEvent.team?.find(m => {
    const staff = staffMembers.find(s => s.name === m.staffMemberName);
    return staff?.role === 'editor';
  });

  const roles = [
    { role: "photo1", roleKey: "photographer1", jobRole: "photographer", label: "צלם 1", color: "bg-blue-500/20 text-blue-400 border-blue-500/30", icon: "📸", staffList: photographers },
    { role: "photo2", roleKey: "photographer2", jobRole: "photographer", label: "צלם 2", color: "bg-blue-500/20 text-blue-400 border-blue-500/30", icon: "📸", staffList: photographers },
    { role: "video1", roleKey: "videographer", jobRole: "videographer", label: "וידאו 1", color: "bg-pink-500/20 text-pink-400 border-pink-500/30", icon: "🎥", staffList: videographers },
    { role: "video2", roleKey: "videographer2", jobRole: "videographer", label: "וידאו 2", color: "bg-pink-500/20 text-pink-400 border-pink-500/30", icon: "🎥", staffList: videographers },
  ];

  return (
    <div className="space-y-3">
      {/* who the couple asked for, marked and checked against the team (2027-01-01) */}
      <RequestedStaffBox eventId={liveEvent.id} team={liveEvent.team || []} staffMembers={staffMembers} onSaved={() => onRefresh?.()} />
      <PublishLimitBox eventId={liveEvent.id} onSaved={() => onRefresh?.()} />
      {roles.map((r) => {
        // Matched by team[].role, the exact same predicate StaffPickerCell uses,
        // so removing "צלם 1" can never also drop the same person from "צלם 2".
        const assigned = liveEvent.team?.find(m => m.role === r.roleKey && m.staffMemberName);
        return (
          <div key={r.role} className="flex items-center justify-between gap-2 bg-gray-800/50 border border-gray-700 rounded-lg px-3 py-3">
            <span className="text-sm text-gray-400 shrink-0">{r.label}</span>
            <div className="flex items-center gap-2 min-w-0">
              <StaffPickerCell
                event={liveEvent}
                role={r.role}
                roleKey={r.roleKey}
                label={r.label}
                color={r.color}
                icon={r.icon}
                staffList={r.staffList}
                events={events}
                onRefresh={onRefresh}
                editingKey={editingKey}
                setEditingKey={setEditingKey}
                sendCalendarInviteByName={sendCalendarInviteByName}
                isWrapped={true}
              />
              {assigned && renderRemoveButton(
                r.roleKey,
                assigned.staffMemberName,
                (m) => m.role !== r.roleKey
              )}
              {/* 2026-09-15: the person in this slot cancelled — ask everyone else in
                  the role for this date in one go (StaffAvailabilityModal, replacement
                  mode). The occupant stays until someone says yes and gets assigned. */}
              {assigned && onFindReplacement && (
                <button
                  type="button"
                  onClick={() => onFindReplacement(r.jobRole, assigned.staffMemberName, liveEvent)}
                  title={`${assigned.staffMemberName} ביטל/ה? מצא מחליף לתפקיד ${r.label}`}
                  className="shrink-0 min-h-[36px] px-3 py-2 rounded-md text-xs font-semibold border transition-colors bg-orange-500/15 text-orange-300 border-orange-500/30 hover:bg-orange-500/25"
                >
                  🔁 מחליף
                </button>
              )}
            </div>
          </div>
        );
      })}

      {/* Editor -- same matching logic as the desktop table's editor column,
          since it isn't a StaffPickerCell instance there either (it matches
          by looking up staffMembers' role rather than a team[].role key). */}
      <div className="flex items-center justify-between gap-2 bg-gray-800/50 border border-gray-700 rounded-lg px-3 py-3">
        <span className="text-sm text-gray-400 shrink-0">עורך</span>
        <div className="flex items-center gap-2 min-w-0">
        <Popover open={editingEditor} onOpenChange={setEditingEditor}>
          <PopoverTrigger asChild>
            <button className="text-left hover:bg-gray-800/30 p-1 rounded transition-colors cursor-pointer">
              {videoEditor ? (
                <div className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium border bg-purple-500/20 text-purple-400 border-purple-500/30 w-fit hover:opacity-80 transition-opacity">
                  <span>✂️</span>
                  <span className="truncate max-w-[90px]" title={videoEditor.staffMemberName}>{videoEditor.staffMemberName}</span>
                  <button
                    onClick={(e) => { e.stopPropagation(); handleRemoveTeamMember(videoEditor.staffMemberName); }}
                    className="hover:text-red-400 text-sm leading-none"
                  >×</button>
                </div>
              ) : (
                <span className="text-gray-600 hover:text-gray-400 text-xs transition-colors">+עורך</span>
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-72 bg-gray-900 border-gray-700 text-white p-3" align="end">
            <div className="text-sm font-semibold text-gray-400 mb-3">בחר עורך וידאו</div>
            {/* onTouchMove stopPropagation: needed when this list is rendered inside
                a Sheet (MobileStaffAssignmentSheet) so the Sheet's touch-scroll lock
                doesn't block dragging inside this Popover's own scrollable list --
                harmless no-op on desktop (mouse wheel scroll isn't affected). */}
            <div
              className="space-y-2 max-h-[65vh] overflow-y-auto pr-1"
              style={{ WebkitOverflowScrolling: 'touch' }}
              onTouchMove={(e) => e.stopPropagation()}
            >
              {editors.length === 0 ? (
                <div className="text-sm text-gray-500 text-center py-4">אין עורכים זמינים</div>
              ) : (
                editors.map((staff) => {
                  const isSelected = videoEditor?.staffMemberName === staff.name;
                  return (
                    <div key={staff.id} className="flex items-center gap-3 p-2 rounded hover:bg-gray-800/50">
                      <button
                        type="button"
                        onClick={async () => {
                          if (isSelected) {
                            await handleRemoveTeamMember(staff.name);
                          } else {
                            const currentTeam = liveEvent.team || [];
                            const withoutEmptyEditor = currentTeam.filter(m => m.role !== 'editor' || m.staffMemberName);
                            const cost = getStaffRateForRole(staff, 'editor');
                            const newTeam = [...withoutEmptyEditor, { role: 'editor', staffMemberName: staff.name, cost, isPaid: false, progressStatus: 'pending' }];
                            await base44.entities.Event.update(liveEvent.id, { team: newTeam });
                            await sendCalendarInviteByName(liveEvent.id, staff.name);
                            onRefresh?.();
                          }
                          setEditingEditor(false);
                        }}
                        className={`shrink-0 text-xs font-semibold px-3 py-1.5 rounded-md transition-colors ${
                          isSelected
                            ? 'bg-amber-500/20 text-amber-400 border border-amber-500/40'
                            : 'bg-amber-500 hover:bg-amber-600 text-gray-900'
                        }`}
                      >
                        {isSelected ? '✓ נבחר' : 'בחר'}
                      </button>
                      <div className="flex items-center gap-2 flex-1">
                        <div className="w-8 h-8 bg-purple-500/20 text-purple-400 rounded-full flex items-center justify-center text-sm font-semibold">
                          {staff.name.charAt(0).toUpperCase()}
                        </div>
                        <span className="text-sm">{staff.name}</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </PopoverContent>
        </Popover>
        {/* Editor is matched by the staff member's own role (see videoEditor above),
            not by a team[].role key, so removal filters by name to stay consistent
            with how this slot has always identified its occupant. */}
        {videoEditor && renderRemoveButton(
          "editor",
          videoEditor.staffMemberName,
          (m) => m.staffMemberName !== videoEditor.staffMemberName
        )}
        </div>
      </div>
      {/* the other weddings that day and their crew (2026-10-25) */}
      <SameDayEventsCard
        others={sameDayOthers(events, { date: liveEvent.date, eventId: liveEvent.id })}
        onPickMember={(source, member) => setMoving({ source, fromSlot: member.role, open: true })}
      />
      <MoveCrewDialog
        open={!!moving?.open}
        source={moving?.source}
        fromSlot={moving?.fromSlot}
        target={liveEvent}
        staffMembers={staffMembers}
        onClose={() => setMoving((m) => m && { ...m, open: false })}
        onMoved={() => onRefresh?.()}
      />
    </div>
  );
}
