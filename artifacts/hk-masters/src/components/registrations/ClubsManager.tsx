import { useCallback, useEffect, useState } from "react"
import { Modal } from "@/components/ui/modal"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Plus, Check, X, Eye, EyeOff } from "lucide-react"
import { useToast } from "@/hooks/use-toast"
import { cn } from "@/lib/utils"
import { createClub, fetchClubs, updateClub, type Club } from "@/lib/registrations"

/** The HK clubs offered in the registration form. Clubs are hidden, never deleted. */
export function ClubsManager({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const { toast } = useToast()
  const [clubs, setClubs] = useState<Club[]>([])
  const [newName, setNewName] = useState("")
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try { setClubs(await fetchClubs()) } catch (e) { toast({ title: (e as Error).message, variant: "destructive" }) }
  }, [toast])
  useEffect(() => { if (open) void load() }, [open, load])

  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true)
    try {
      await action()
      toast({ title: done })
      await load()
      onChanged()
      return true
    } catch (e) {
      toast({ title: (e as Error).message, variant: "destructive" })
      return false
    } finally {
      setBusy(false)
    }
  }

  const add = async () => {
    const name = newName.trim()
    if (!name) return
    if (await run(() => createClub(name), `Added ${name}`)) setNewName("")
  }
  const rename = async () => {
    if (!editing?.name.trim()) return
    if (await run(() => updateClub(editing.id, { name: editing.name.trim() }), "Club renamed")) setEditing(null)
  }

  return (
    <Modal isOpen={open} onClose={onClose} title="Clubs list" description="The clubs people can pick on the registration form. Hidden clubs stay on existing members and registrations.">
      <div className="space-y-4">
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void add() }}>
          <Input placeholder="New club name" value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={100} data-testid="input-new-club" />
          <Button type="submit" disabled={busy || !newName.trim()} data-testid="button-add-club"><Plus className="mr-1 h-4 w-4" /> Add</Button>
        </form>
        <ul className="max-h-[50vh] divide-y overflow-y-auto rounded-xl border">
          {clubs.map((club) => (
            <li key={club.id} className={cn("flex items-center gap-2 px-3 py-2 text-sm", !club.active && "bg-slate-50 text-muted-foreground")} data-testid={`row-club-${club.id}`}>
              {editing?.id === club.id ? (
                <form className="flex flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); void rename() }}>
                  <Input className="h-9" value={editing.name} autoFocus maxLength={100} onChange={(e) => setEditing({ id: club.id, name: e.target.value })} />
                  <Button type="submit" size="sm" disabled={busy} aria-label="Save name"><Check className="h-4 w-4" /></Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)} aria-label="Cancel"><X className="h-4 w-4" /></Button>
                </form>
              ) : (
                <>
                  <button className="flex-1 text-left font-medium hover:underline" title="Rename" onClick={() => setEditing({ id: club.id, name: club.name })}>
                    {club.name}
                  </button>
                  <span className="text-xs text-muted-foreground">{club.memberCount} members · {club.registrationCount} registrations</span>
                  {/* The pill shows the club's current state; clicking it switches. */}
                  <button
                    type="button"
                    disabled={busy}
                    title={club.active ? "Shown on the form. Click to hide it." : "Hidden from the form. Click to show it."}
                    aria-label={club.active ? `${club.name} is shown on the form. Hide it` : `${club.name} is hidden from the form. Show it`}
                    aria-pressed={club.active}
                    data-testid={`toggle-club-${club.id}`}
                    onClick={() => void run(() => updateClub(club.id, { active: !club.active }), club.active ? `${club.name} hidden` : `${club.name} shown`)}
                    className={cn(
                      "inline-flex w-24 shrink-0 items-center justify-center gap-1 rounded-full border px-2 py-1 text-xs font-semibold transition-colors disabled:opacity-50",
                      club.active
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                        : "border-slate-300 bg-white text-slate-500 hover:bg-slate-100",
                    )}
                  >
                    {club.active ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                    {club.active ? "Shown" : "Hidden"}
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">Click a name to rename it. Click Shown or Hidden to switch whether a club appears on the form. People can always choose "Other" and type a club that is not listed.</p>
      </div>
    </Modal>
  )
}
