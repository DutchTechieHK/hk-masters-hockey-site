import { useCallback, useEffect, useMemo, useState } from "react"
import { PageLayout } from "@/components/layout/PageLayout"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select } from "@/components/ui/select"
import { Download, Building2, RefreshCw, Search, AlertTriangle, UserCheck, Users } from "lucide-react"
import { useToast } from "@/hooks/use-toast"
import { cn } from "@/lib/utils"
import {
  DEFAULT_FILTERS, STATUS_LABELS, downloadRegistrationsCsv, fetchRegistrations, filterRegistrations, formatHkd,
  sectionLabel, statusCounts, type RegistrationFilters, type RegistrationSummary, type ReviewStatus,
} from "@/lib/registrations"
import { FlagBadges, STATUS_STYLES } from "@/components/registrations/badges"
import { RegistrationDetailSheet } from "@/components/registrations/RegistrationDetailSheet"
import { ClubsManager } from "@/components/registrations/ClubsManager"
import { TestDataMenu } from "@/components/registrations/TestDataMenu"

const STATUS_TABS: (ReviewStatus | "all")[] = ["new", "approved", "not_eligible", "duplicate", "all"]

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Hong_Kong" })
}

export default function Registrations() {
  const { toast } = useToast()
  const [rows, setRows] = useState<RegistrationSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filters, setFilters] = useState<RegistrationFilters>(DEFAULT_FILTERS)
  const [openId, setOpenId] = useState<number | null>(null)
  const [clubsOpen, setClubsOpen] = useState(false)
  const [exporting, setExporting] = useState(false)

  const load = useCallback(async () => {
    try {
      setRows(await fetchRegistrations())
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { void load() }, [load])

  const counts = useMemo(() => statusCounts(rows), [rows])
  const visible = useMemo(() => filterRegistrations(rows, filters), [rows, filters])
  const clubs = useMemo(() => {
    const map = new Map<number, string>()
    for (const row of rows) if (row.clubId != null && row.clubName) map.set(row.clubId, row.clubName)
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [rows])
  const set = <K extends keyof RegistrationFilters>(key: K, value: RegistrationFilters[K]) => setFilters((f) => ({ ...f, [key]: value }))

  const exportCsv = async () => {
    setExporting(true)
    try { await downloadRegistrationsCsv() } catch (e) { toast({ title: (e as Error).message, variant: "destructive" }) }
    finally { setExporting(false) }
  }

  return (
    <PageLayout
      title="Registrations"
      description="Everyone who registered this season. Nobody becomes a member until you approve them."
      action={
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setClubsOpen(true)} data-testid="button-clubs"><Building2 className="mr-2 h-4 w-4" /> Clubs list</Button>
          <Button variant="outline" onClick={() => void exportCsv()} disabled={exporting || rows.length === 0} data-testid="button-export-registrations">
            <Download className="mr-2 h-4 w-4" /> {exporting ? "Exporting…" : "Export CSV"}
          </Button>
          <TestDataMenu onChanged={() => void load()} />
        </div>
      }
    >
      <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Registration status">
        {STATUS_TABS.map((status) => (
          <button
            key={status}
            role="tab"
            aria-selected={filters.status === status}
            onClick={() => set("status", status)}
            data-testid={`tab-status-${status}`}
            className={cn(
              "rounded-full border px-4 py-1.5 text-sm font-semibold transition-colors",
              filters.status === status ? "border-primary bg-primary text-primary-foreground" : "border-border bg-white hover:bg-muted/40",
            )}
          >
            {status === "all" ? "All" : STATUS_LABELS[status]} <span className="ml-1 opacity-70">{counts[status]}</span>
          </button>
        ))}
      </div>

      <div className="mb-4 grid gap-2 rounded-2xl border bg-white p-3 shadow-sm sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr_auto]">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-9" placeholder="Search name, email, phone or club" value={filters.search}
            onChange={(e) => set("search", e.target.value)} data-testid="input-search-registrations" />
        </div>
        <Select aria-label="Section" value={filters.section} onChange={(e) => set("section", e.target.value as RegistrationFilters["section"])} data-testid="select-section">
          <option value="all">Ladies and Mens</option>
          <option value="women">Ladies</option>
          <option value="men">Mens</option>
        </Select>
        <Select aria-label="Club" value={String(filters.clubId)} onChange={(e) => set("clubId", e.target.value === "all" ? "all" : Number(e.target.value))} data-testid="select-club">
          <option value="all">All clubs</option>
          {clubs.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </Select>
        <Select aria-label="Wants league team" value={filters.league} onChange={(e) => set("league", e.target.value as RegistrationFilters["league"])} data-testid="select-league">
          <option value="all">League team: any</option>
          <option value="yes">Wants league team</option>
          <option value="no">No league team</option>
        </Select>
        <Button variant="outline" onClick={() => { setLoading(true); void load() }} aria-label="Refresh"><RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} /></Button>
      </div>

      {error ? (
        <div className="flex items-center gap-2 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <AlertTriangle className="h-4 w-4" /> Could not load registrations: {error}
        </div>
      ) : loading && rows.length === 0 ? (
        <div className="rounded-2xl border bg-white p-8 text-center text-muted-foreground">Loading registrations…</div>
      ) : visible.length === 0 ? (
        <div className="rounded-2xl border bg-white p-10 text-center">
          <Users className="mx-auto mb-2 h-8 w-8 text-muted-foreground" />
          <p className="font-semibold">{rows.length === 0 ? "No registrations yet this season" : "No registrations match these filters"}</p>
          {rows.length === 0 && <p className="mt-1 text-sm text-muted-foreground">Sign-ups from the Notion form still appear on the Members page until the switch-over.</p>}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border bg-white shadow-sm">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-600">
              <tr>
                <th className="px-4 py-3">Name</th>
                <th className="px-3 py-3">Section</th>
                <th className="px-3 py-3">Age</th>
                <th className="px-3 py-3">Club / division</th>
                <th className="px-3 py-3">League team</th>
                <th className="px-3 py-3">Fee</th>
                <th className="px-3 py-3">Registered</th>
                <th className="px-3 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {visible.map((row) => (
                <tr key={row.id} className="cursor-pointer hover:bg-muted/20" onClick={() => setOpenId(row.id)} data-testid={`row-registration-${row.id}`}>
                  <td className="px-4 py-3">
                    <button className="text-left font-semibold text-foreground hover:underline" onClick={(e) => { e.stopPropagation(); setOpenId(row.id) }}>{row.name}</button>
                    <div className="text-xs text-muted-foreground">{row.email}</div>
                    <div className="mt-1"><FlagBadges row={row} /></div>
                  </td>
                  <td className="px-3 py-3">{sectionLabel(row.membershipSection)}</td>
                  <td className={cn("px-3 py-3", row.flags.under35 && "font-semibold text-red-700")}>{row.age ?? "—"}</td>
                  <td className="px-3 py-3">
                    <div>{row.clubName ?? "—"}{row.clubIsOther && row.clubName ? <span className="text-xs text-muted-foreground"> (other)</span> : null}</div>
                    <div className="text-xs text-muted-foreground">{row.currentDivisions.join(", ")}</div>
                  </td>
                  <td className="px-3 py-3">{row.wantsLeagueTeam ? <span className="inline-flex items-center gap-1 font-medium text-emerald-700"><UserCheck className="h-4 w-4" /> Yes</span> : "No"}</td>
                  <td className="px-3 py-3">{formatHkd(row.feeAmount)}</td>
                  <td className="px-3 py-3 whitespace-nowrap">{formatDate(row.submittedAt)}</td>
                  <td className="px-3 py-3"><span className={cn("rounded-full px-2 py-1 text-xs font-semibold", STATUS_STYLES[row.reviewStatus])}>{STATUS_LABELS[row.reviewStatus]}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <RegistrationDetailSheet
        registrationId={openId}
        onClose={() => setOpenId(null)}
        onChanged={() => void load()}
      />
      <ClubsManager open={clubsOpen} onClose={() => setClubsOpen(false)} onChanged={() => void load()} />
    </PageLayout>
  )
}
