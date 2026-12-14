import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { formatHkd, type RegistrationAnswers, type RegistrationOptions } from "@/lib/registrations"

const OTHER = "other"

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={cn("block space-y-1", className)}>
      <span className="text-xs font-semibold text-slate-600">{label}</span>
      {children}
    </label>
  )
}

function MultiToggle({ options, value, onChange, name }: { options: string[]; value: string[]; onChange: (v: string[]) => void; name: string }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={name}>
      {options.map((option) => {
        const on = value.includes(option)
        return (
          <button
            key={option}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((v) => v !== option) : [...value, option])}
            className={cn("rounded-full border px-3 py-1 text-xs font-medium", on ? "border-primary bg-primary text-primary-foreground" : "bg-white hover:bg-muted/40")}
          >
            {option}
          </button>
        )
      })}
    </div>
  )
}

/** Admin edit of a registration's answers (only while it is New). */
export function RegistrationEditForm({
  initial, options, saving, onCancel, onSave,
}: {
  initial: RegistrationAnswers
  options: RegistrationOptions
  saving: boolean
  onCancel: () => void
  onSave: (answers: RegistrationAnswers) => void
}) {
  const [a, setA] = useState<RegistrationAnswers>(initial)
  const set = <K extends keyof RegistrationAnswers>(key: K, value: RegistrationAnswers[K]) => setA((cur) => ({ ...cur, [key]: value }))
  // Keep the current club selectable even if it has since been hidden from the list.
  const clubs = options.clubs.some((c) => c.id === initial.clubId) || initial.clubId == null
    ? options.clubs
    : [...options.clubs, { id: initial.clubId, name: `Club #${initial.clubId} (hidden)` }]

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSave(a) }} data-testid="form-edit-registration">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="First name"><Input value={a.firstName} onChange={(e) => set("firstName", e.target.value)} required maxLength={100} /></Field>
        <Field label="Last name"><Input value={a.lastName} onChange={(e) => set("lastName", e.target.value)} required maxLength={100} /></Field>
        <Field label="Email"><Input type="email" value={a.email} onChange={(e) => set("email", e.target.value)} required /></Field>
        <Field label="WhatsApp / phone"><Input value={a.phone} onChange={(e) => set("phone", e.target.value)} required /></Field>
        <Field label="Section">
          <Select value={a.membershipSection} onChange={(e) => set("membershipSection", e.target.value as "men" | "women")}>
            <option value="women">Ladies</option>
            <option value="men">Mens</option>
          </Select>
        </Field>
        <Field label="Date of birth"><Input type="date" value={a.dateOfBirth} onChange={(e) => set("dateOfBirth", e.target.value)} required /></Field>
        <Field label="Club">
          <Select value={a.clubId == null ? OTHER : String(a.clubId)}
            onChange={(e) => set("clubId", e.target.value === OTHER ? null : Number(e.target.value))}>
            {clubs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            <option value={OTHER}>Other…</option>
          </Select>
        </Field>
        {a.clubId == null && (
          <Field label="Other club name"><Input value={a.clubOtherName ?? ""} onChange={(e) => set("clubOtherName", e.target.value || null)} maxLength={100} /></Field>
        )}
        <Field label="Membership fee">
          <Select value={a.feeCategoryKey} onChange={(e) => set("feeCategoryKey", e.target.value)}>
            {!options.feeTiers.some((t) => t.key === a.feeCategoryKey) && <option value={a.feeCategoryKey}>{a.feeCategoryKey || "Choose…"}</option>}
            {options.feeTiers.map((t) => <option key={t.key} value={t.key}>{t.name} ({formatHkd(t.fee)})</option>)}
          </Select>
        </Field>
        <Field label="Play in a Masters league team">
          <Select value={a.wantsLeagueTeam ? "yes" : "no"} onChange={(e) => set("wantsLeagueTeam", e.target.value === "yes")}>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </Select>
        </Field>
      </div>
      <Field label="Position(s)"><MultiToggle name="Positions" options={options.positions} value={a.positions} onChange={(v) => set("positions", v)} /></Field>
      <Field label="Current division(s)"><MultiToggle name="Divisions" options={options.divisions} value={a.currentDivisions} onChange={(v) => set("currentDivisions", v)} /></Field>
      <Field label="Interested in"><MultiToggle name="Interests" options={options.interests} value={a.interests} onChange={(v) => set("interests", v)} /></Field>
      <Field label="Availability"><MultiToggle name="Availability" options={options.availability} value={a.availability} onChange={(v) => set("availability", v)} /></Field>
      <Field label="Playing experience"><Textarea rows={2} value={a.playingExperience ?? ""} onChange={(e) => set("playingExperience", e.target.value || null)} maxLength={2000} /></Field>
      <Field label="How they heard about us"><Input value={a.heardAboutUs ?? ""} onChange={(e) => set("heardAboutUs", e.target.value || null)} maxLength={500} /></Field>
      <Field label="Their notes"><Textarea rows={2} value={a.applicantNotes ?? ""} onChange={(e) => set("applicantNotes", e.target.value || null)} maxLength={2000} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>Cancel</Button>
        <Button type="submit" disabled={saving} data-testid="button-save-answers">{saving ? "Saving…" : "Save answers"}</Button>
      </div>
    </form>
  )
}
