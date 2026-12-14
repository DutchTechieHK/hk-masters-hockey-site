import { cn } from "@/lib/utils"
import type { RegistrationSummary, ReviewStatus } from "@/lib/registrations"

export const STATUS_STYLES: Record<ReviewStatus, string> = {
  new: "bg-sky-100 text-sky-800",
  approved: "bg-emerald-100 text-emerald-800",
  not_eligible: "bg-slate-200 text-slate-700",
  duplicate: "bg-violet-100 text-violet-800",
}

export function FlagBadges({ row, compact = false }: { row: RegistrationSummary; compact?: boolean }) {
  const flags: { show: boolean; label: string; className: string; title: string }[] = [
    { show: row.flags.under35, label: compact ? "<35" : "Under 35", className: "bg-red-100 text-red-800", title: "Younger than 35 today" },
    { show: row.flags.possibleDuplicate, label: compact ? "Dup?" : "Possible duplicate", className: "bg-red-100 text-red-800", title: "Same name and date of birth as someone with another email" },
    { show: row.flags.sharedEmail, label: "Shared email", className: "bg-amber-100 text-amber-800", title: "More than one member uses this email" },
    { show: row.flags.existingMember && !row.flags.sharedEmail, label: "Existing member", className: "bg-sky-100 text-sky-800", title: "This email already belongs to a member" },
  ]
  return (
    <span className="inline-flex flex-wrap gap-1">
      {flags.filter((f) => f.show).map((f) => (
        <span key={f.label} title={f.title} className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", f.className)}>{f.label}</span>
      ))}
    </span>
  )
}

