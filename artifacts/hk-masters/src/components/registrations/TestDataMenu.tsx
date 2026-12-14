import { useState } from "react"
import { FlaskConical } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { useToast } from "@/hooks/use-toast"
import { addTestRegistrations, removeTestRegistrations } from "@/lib/registrations"

/**
 * Lets an admin try the Registrations page with fake people. Every test
 * person's name starts with "TEST" and their email is test-...@example.com.
 */
export function TestDataMenu({ onChanged }: { onChanged: () => void }) {
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)

  const add = async () => {
    setBusy(true)
    try {
      const result = await addTestRegistrations()
      toast({ title: `${result.added.length} test registrations added`, description: "Their names start with TEST." })
      onChanged()
    } catch (e) {
      toast({ title: (e as Error).message, variant: "destructive" })
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    setBusy(true)
    try {
      const result = await removeTestRegistrations()
      const members = result.members.length
      toast({
        title: `${result.registrations} test registration${result.registrations === 1 ? "" : "s"} removed`,
        description: members ? `Also removed ${members} test member${members === 1 ? "" : "s"}: ${result.members.join(", ")}.` : undefined,
      })
      onChanged()
    } catch (e) {
      toast({ title: (e as Error).message, variant: "destructive" })
    } finally {
      setBusy(false)
      setConfirmRemove(false)
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" disabled={busy} data-testid="button-test-data">
            <FlaskConical className="mr-2 h-4 w-4" /> Test data
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuLabel className="font-normal text-xs text-muted-foreground">
            Fake people to try this page. Names start with TEST, emails end in @example.com. Nobody is emailed.
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void add()} data-testid="menu-add-test-data">Add 6 test registrations</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setConfirmRemove(true)} className="text-red-600" data-testid="menu-remove-test-data">
            Remove all test data
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove all test data?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the TEST registrations, and any member you created by approving one of them
              (only members whose name starts with TEST and whose email is test-…@example.com).
              Real registrations and members are not touched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(e) => { e.preventDefault(); void remove() }} data-testid="button-confirm-remove-test-data">
              {busy ? "Removing…" : "Remove test data"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
