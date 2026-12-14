import { useCallback, useEffect, useMemo, useState } from "react"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { AlertTriangle, CheckCircle2, Copy, Pencil, RotateCcw, Search, UserPlus, UserX } from "lucide-react"
import { useToast } from "@/hooks/use-toast"
import { cn } from "@/lib/utils"
import { fetchGroupMembers, type GroupMemberOption } from "@/lib/member-groups"
import {
  FIELD_LABELS, RegistrationApiError, STATUS_LABELS, actionLabel, answersFromDetail, approveRegistration, changedAnswers,
  fetchRegistration, fetchRegistrationOptions, fieldListLabel, formatHkd, markDuplicate, markNotEligible, reopenRegistration,
  sectionLabel, updateRegistration, type FieldChoice, type MatchedMember, type ProfileField, type RegistrationAnswers,
  type RegistrationDetail, type RegistrationOptions,
} from "@/lib/registrations"
import { FlagBadges, STATUS_STYLES } from "./badges"
import { RegistrationEditForm } from "./RegistrationEditForm"

const NEW_MEMBER = "new"

function hkTime(iso: string | null | undefined) {
  if (!iso) return "—"
  return new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Hong_Kong" })
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_1fr] gap-2 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words font-medium">{value === null || value === undefined || value === "" ? "—" : value}</dd>
    </div>
  )
}

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="rounded-xl border bg-white p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold uppercase tracking-wide text-slate-600">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

function DifferencesTable({ member, choices, onChoose, readOnly }: {
  member: MatchedMember
  choices: Partial<Record<ProfileField, FieldChoice>>
  onChoose: (field: ProfileField, choice: FieldChoice) => void
  readOnly: boolean
}) {
  if (member.differences.length === 0) {
    return <p className="text-sm text-emerald-700">Details match. Approving fills in anything this member has empty.</p>
  }
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full min-w-[520px] text-sm">
        <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600">
          <tr><th className="px-3 py-2">Field</th><th className="px-3 py-2">Member now</th><th className="px-3 py-2">Registration</th>{!readOnly && <th className="px-3 py-2">Keep</th>}</tr>
        </thead>
        <tbody className="divide-y">
          {member.differences.map((d) => (
            <tr key={d.field} className="bg-amber-50/40">
              <td className="px-3 py-2 font-medium">{FIELD_LABELS[d.field]}</td>
              <td className="px-3 py-2">{d.memberValue ?? "—"}</td>
              <td className="px-3 py-2">{d.registrationValue ?? "—"}</td>
              {!readOnly && (
                <td className="px-3 py-2">
                  <div className="flex flex-col gap-1" role="radiogroup" aria-label={`Which ${FIELD_LABELS[d.field]} to keep`}>
                    {(["member", "registration"] as const).map((choice) => (
                      <label key={choice} className="inline-flex cursor-pointer items-center gap-1.5 text-xs">
                        <input type="radio" name={`keep-${member.id}-${d.field}`} checked={choices[d.field] === choice}
                          onChange={() => onChoose(d.field, choice)} data-testid={`choice-${d.field}-${choice}`} />
                        {choice === "member" ? "Member's value" : "Registration's value"}
                      </label>
                    ))}
                  </div>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function RegistrationDetailSheet({ registrationId, onClose, onChanged }: {
  registrationId: number | null
  onClose: () => void
  onChanged: () => void
}) {
  const { toast } = useToast()
  const [detail, setDetail] = useState<RegistrationDetail | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [options, setOptions] = useState<RegistrationOptions | null>(null)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notes, setNotes] = useState("")
  const [decisionNote, setDecisionNote] = useState("")
  const [target, setTarget] = useState<string>(NEW_MEMBER)
  const [choices, setChoices] = useState<Partial<Record<ProfileField, FieldChoice>>>({})
  const [keepFee, setKeepFee] = useState(false)
  const [duplicateMode, setDuplicateMode] = useState(false)
  const [members, setMembers] = useState<GroupMemberOption[]>([])
  const [memberSearch, setMemberSearch] = useState("")
  const [duplicateOf, setDuplicateOf] = useState<number | null>(null)

  const reset = (d: RegistrationDetail) => {
    setDetail(d)
    setNotes(d.adminNotes ?? "")
    setTarget(d.emailMatches.length === 1 ? String(d.emailMatches[0].id) : d.emailMatches.length > 1 ? "" : NEW_MEMBER)
    setChoices({})
    setKeepFee(false)
    setDuplicateMode(false)
    setDuplicateOf(d.emailMatches[0]?.id ?? null)
  }

  const load = useCallback(async (id: number) => {
    try {
      reset(await fetchRegistration(id))
      setLoadError(null)
    } catch (e) {
      setLoadError((e as Error).message)
    }
  }, [])

  useEffect(() => {
    setDetail(null)
    setEditing(false)
    setDecisionNote("")
    setLoadError(null)
    if (registrationId != null) void load(registrationId)
  }, [registrationId, load])

  const targetMember = useMemo(
    () => detail?.emailMatches.find((m) => String(m.id) === target) ?? null,
    [detail, target],
  )
  const unresolved = targetMember ? targetMember.differences.filter((d) => !choices[d.field]) : []

  const act = async (action: () => Promise<RegistrationDetail>, done: string) => {
    if (!detail) return
    setBusy(true)
    try {
      reset(await action())
      setDecisionNote("")
      toast({ title: done })
      onChanged()
    } catch (e) {
      const error = e as RegistrationApiError
      toast({ title: error.message, variant: "destructive" })
      if (error.status === 409) await load(detail.id)
    } finally {
      setBusy(false)
    }
  }

  const approve = () => act(async () => {
    const result = await approveRegistration(detail!.id, {
      ...(target === NEW_MEMBER ? { createNew: detail!.emailMatches.length > 0 } : { playerId: Number(target) }),
      ...(targetMember && Object.keys(choices).length ? { fieldChoices: choices } : {}),
      ...(targetMember && keepFee ? { keepCurrentFee: true } : {}),
      ...(decisionNote.trim() ? { note: decisionNote.trim() } : {}),
    })
    return result.registration
  }, target === NEW_MEMBER ? "Approved: new member created" : "Approved: member updated")

  const openDuplicate = async () => {
    setDuplicateMode(true)
    if (members.length === 0) {
      try { setMembers(await fetchGroupMembers()) } catch (e) { toast({ title: (e as Error).message, variant: "destructive" }) }
    }
  }

  const saveAnswers = async (answers: RegistrationAnswers) => {
    if (!detail) return
    const changes = changedAnswers(answersFromDetail(detail), answers)
    if (Object.keys(changes).length === 0) { setEditing(false); return }
    await act(() => updateRegistration(detail.id, { answers: changes }), "Answers saved")
    setEditing(false)
  }

  const startEditing = async () => {
    if (!options) {
      try { setOptions(await fetchRegistrationOptions()) } catch (e) { toast({ title: (e as Error).message, variant: "destructive" }); return }
    }
    setEditing(true)
  }

  const memberMatches = useMemo(() => {
    const words = memberSearch.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const emailIds = new Set(detail?.emailMatches.map((m) => m.id))
    const list = words.length
      ? members.filter((m) => words.every((w) => m.name.toLowerCase().includes(w)))
      : members.filter((m) => detail?.name && m.name.toLowerCase() === detail.name.toLowerCase())
    return [
      ...(detail?.emailMatches.map((m) => ({ id: m.id, name: m.name, hint: m.email })) ?? []),
      ...list.filter((m) => !emailIds.has(m.id)).slice(0, 20).map((m) => ({ id: m.id, name: m.name, hint: [sectionLabel(m.membershipSection), m.teamName].filter(Boolean).join(" · ") })),
    ]
  }, [members, memberSearch, detail])

  const isNew = detail?.reviewStatus === "new"
  // The member this registration was approved onto or marked a duplicate of.
  const decidedMember = detail?.matchedPlayerId
    ? detail.linkedMember ?? detail.emailMatches.find((m) => m.id === detail.matchedPlayerId) ?? null
    : null

  return (
    <Sheet open={registrationId != null} onOpenChange={(open) => { if (!open) onClose() }}>
      <SheetContent side="right" className="w-full overflow-y-auto bg-slate-50 sm:max-w-2xl" data-testid="sheet-registration">
        {!detail ? (
          <div className="p-6 text-sm text-muted-foreground">
            <SheetTitle className="sr-only">Registration</SheetTitle>
            {loadError ? <span className="text-red-700">Could not load: {loadError}</span> : "Loading…"}
          </div>
        ) : (
          <div className="space-y-4">
            <SheetHeader className="text-left">
              <div className="flex flex-wrap items-center gap-2">
                <SheetTitle className="text-2xl">{detail.name}</SheetTitle>
                <span className={cn("rounded-full px-2 py-1 text-xs font-semibold", STATUS_STYLES[detail.reviewStatus])}>{STATUS_LABELS[detail.reviewStatus]}</span>
              </div>
              <SheetDescription>
                {sectionLabel(detail.membershipSection)} · registered {hkTime(detail.submittedAt)}
                {detail.updatedAt && detail.updatedAt !== detail.submittedAt ? ` · last change ${hkTime(detail.updatedAt)}` : ""}
              </SheetDescription>
              <FlagBadges row={detail} />
            </SheetHeader>

            {/* Decision first: it is what the admin came here for. */}
            {isNew && !editing && (
              <Section title="Decision">
                {detail.emailMatches.length === 0 ? (
                  <p className="mb-3 text-sm">No member has this email. <strong>Approve</strong> creates a new member in {detail.wantsLeagueTeam ? "Trials" : "Awaiting Selection"} with {formatHkd(detail.feeAmount)} due.</p>
                ) : (
                  <div className="mb-3 space-y-2">
                    <label className="block text-sm font-medium">
                      Approve onto
                      <Select className="mt-1" value={target} onChange={(e) => { setTarget(e.target.value); setChoices({}) }} data-testid="select-approve-target">
                        {detail.emailMatches.length > 1 && <option value="" disabled>Choose which member…</option>}
                        {detail.emailMatches.map((m) => <option key={m.id} value={m.id}>{m.name} (existing member, {m.email})</option>)}
                        <option value={NEW_MEMBER}>A separate new member</option>
                      </Select>
                    </label>
                    {detail.emailMatches.length > 1 && (
                      <p className="flex items-start gap-1.5 text-xs text-amber-800"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> More than one member uses this email. Pick the right person.</p>
                    )}
                    {targetMember && (
                      <>
                        <DifferencesTable member={targetMember} choices={choices} readOnly={false}
                          onChoose={(field, choice) => setChoices((c) => ({ ...c, [field]: choice }))} />
                        <label className="flex items-start gap-2 text-sm">
                          <input type="checkbox" className="mt-1" checked={keepFee} onChange={(e) => setKeepFee(e.target.checked)} data-testid="checkbox-keep-fee" />
                          <span>Keep this member's current amount due (otherwise it becomes {formatHkd(detail.feeAmount)} from the fee they picked)</span>
                        </label>
                      </>
                    )}
                  </div>
                )}
                <Textarea rows={2} placeholder="Note for the history (optional)" value={decisionNote} onChange={(e) => setDecisionNote(e.target.value)} maxLength={2000} />
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button onClick={() => void approve()} disabled={busy || target === "" || unresolved.length > 0} data-testid="button-approve">
                    <CheckCircle2 className="mr-2 h-4 w-4" /> Approve
                  </Button>
                  <Button variant="outline" onClick={() => void act(() => markNotEligible(detail.id, decisionNote.trim() || undefined), "Marked not eligible")} disabled={busy} data-testid="button-not-eligible">
                    <UserX className="mr-2 h-4 w-4" /> Not eligible
                  </Button>
                  <Button variant="outline" onClick={() => void openDuplicate()} disabled={busy} data-testid="button-duplicate">
                    <Copy className="mr-2 h-4 w-4" /> Duplicate…
                  </Button>
                </div>
                {unresolved.length > 0 && (
                  <p className="mt-2 text-xs text-amber-800">Choose which value to keep for: {unresolved.map((d) => FIELD_LABELS[d.field]).join(", ")}.</p>
                )}
                {duplicateMode && (
                  <div className="mt-4 space-y-2 rounded-lg border bg-slate-50 p-3" data-testid="panel-duplicate">
                    <p className="text-sm font-medium">Which member is this person already?</p>
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <Input className="pl-9" placeholder="Search members by name" value={memberSearch} onChange={(e) => setMemberSearch(e.target.value)} />
                    </div>
                    <div className="max-h-48 space-y-1 overflow-y-auto">
                      {memberMatches.length === 0 && <p className="text-xs text-muted-foreground">Type a name to find the member.</p>}
                      {memberMatches.map((m) => (
                        <label key={m.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm hover:bg-white">
                          <input type="radio" name="duplicate-of" checked={duplicateOf === m.id} onChange={() => setDuplicateOf(m.id)} />
                          <span className="font-medium">{m.name}</span><span className="text-xs text-muted-foreground">{m.hint}</span>
                        </label>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground">Only details the member has empty are filled in. Nothing they have is overwritten.</p>
                    <div className="flex gap-2">
                      <Button size="sm" disabled={busy || duplicateOf == null} data-testid="button-confirm-duplicate"
                        onClick={() => void act(() => markDuplicate(detail.id, duplicateOf!, decisionNote.trim() || undefined), "Marked duplicate")}>
                        Mark as duplicate
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setDuplicateMode(false)}>Cancel</Button>
                    </div>
                  </div>
                )}
              </Section>
            )}

            {!isNew && (
              <Section title="Outcome">
                <Row label="Status" value={STATUS_LABELS[detail.reviewStatus]} />
                <Row label="Decided by" value={detail.reviewedBy} />
                <Row label="Decided on" value={hkTime(detail.reviewedAt)} />
                {decidedMember && <Row label="Member" value={`${decidedMember.name} (${decidedMember.email})`} />}
                {detail.reviewStatus !== "approved" && (
                  <Button variant="outline" size="sm" className="mt-2" disabled={busy} onClick={() => void act(() => reopenRegistration(detail.id), "Reopened")} data-testid="button-reopen">
                    <RotateCcw className="mr-2 h-4 w-4" /> Reopen
                  </Button>
                )}
              </Section>
            )}

            <Section
              title="Answers"
              action={isNew && !editing ? <Button size="sm" variant="ghost" onClick={() => void startEditing()} data-testid="button-edit-answers"><Pencil className="mr-1 h-4 w-4" /> Edit</Button> : null}
            >
              {editing && options ? (
                <RegistrationEditForm initial={answersFromDetail(detail)} options={options} saving={busy}
                  onCancel={() => setEditing(false)} onSave={(answers) => void saveAnswers(answers)} />
              ) : (
                <dl className="divide-y">
                  <Row label="Email" value={detail.email} />
                  <Row label="WhatsApp / phone" value={detail.phone} />
                  <Row label="Date of birth" value={detail.dateOfBirth ? `${detail.dateOfBirth} (age ${detail.age})` : null} />
                  <Row label="Position(s)" value={detail.positions.join(", ")} />
                  <Row label="Club" value={detail.clubIsOther ? `${detail.clubName ?? "—"} (typed under Other)` : detail.clubName} />
                  <Row label="Current division(s)" value={detail.currentDivisions.join(", ")} />
                  <Row label="League team" value={detail.wantsLeagueTeam ? "Yes, wants to play in a Masters league team" : "No"} />
                  <Row label="Fee picked" value={formatHkd(detail.feeAmount)} />
                  <Row label="Interested in" value={detail.interests.join(", ")} />
                  <Row label="Availability" value={detail.availability.join(", ")} />
                  <Row label="Experience" value={detail.playingExperience} />
                  <Row label="Heard about us" value={detail.heardAboutUs} />
                  <Row label="Their notes" value={detail.applicantNotes} />
                </dl>
              )}
            </Section>

            {!isNew && decidedMember && decidedMember.differences.length > 0 && (
              <Section title="Still different on the member">
                <p className="mb-2 text-xs text-muted-foreground">You chose to keep the member's value for these. Change them on the Members page if needed.</p>
                <DifferencesTable member={decidedMember} choices={{}} onChoose={() => {}} readOnly />
              </Section>
            )}

            <Section title="Consent">
              <dl className="divide-y">
                <Row label="Agreed to registration use" value={detail.consent.consentedAt ? `Yes, ${hkTime(detail.consent.consentedAt)}` : "Not recorded"} />
                <Row label="Wording version" value={detail.consent.consentVersion} />
                <Row label="News and updates" value={detail.consent.marketingOptIn ? "Opted in" : "Not opted in"} />
              </dl>
            </Section>

            <Section title="Admin notes">
              <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={5000} placeholder="Only admins see these notes" data-testid="textarea-admin-notes" />
              <div className="mt-2 flex justify-end">
                <Button size="sm" disabled={busy || notes === (detail.adminNotes ?? "")}
                  onClick={() => void act(() => updateRegistration(detail.id, { adminNotes: notes.trim() || null }), "Notes saved")} data-testid="button-save-notes">
                  Save notes
                </Button>
              </div>
            </Section>

            <Section title="History">
              <ol className="space-y-2 text-sm">
                {[...detail.reviewLog].reverse().map((entry, index) => (
                  <li key={`${entry.at}-${index}`} className="flex gap-2">
                    <UserPlus className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                    <div>
                      <div><span className="font-medium">{actionLabel(entry.action)}</span> <span className="text-muted-foreground">by {entry.by}</span></div>
                      <div className="text-xs text-muted-foreground">{hkTime(entry.at)}{entry.fields?.length ? ` · ${fieldListLabel(entry.fields)}` : ""}</div>
                      {entry.note && <div className="text-xs italic">“{entry.note}”</div>}
                    </div>
                  </li>
                ))}
              </ol>
            </Section>
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
