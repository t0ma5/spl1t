import { Trash2 } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { AsyncButton } from './async-button'
import { Button } from './ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog'

/**
 * Confirm a delete. Without props it is the expense form's delete button;
 * the tag selector opens it itself (`open`, no trigger) with its own `copy`.
 */
export function DeletePopup({
  onDelete,
  open,
  onOpenChange,
  onCloseAutoFocus,
  showTrigger = true,
  copy,
}: {
  onDelete: () => Promise<void>
  open?: boolean
  onOpenChange?: (open: boolean) => void
  onCloseAutoFocus?: (event: Event) => void
  showTrigger?: boolean
  copy?: {
    title: string
    description: string
    yes: string
    cancel: string
    loading: string
  }
}) {
  const t = useTranslations('ExpenseForm.DeletePopup')
  const [deleting, setDeleting] = useState(false)
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!deleting) onOpenChange?.(value)
      }}
    >
      {showTrigger && (
        <DialogTrigger asChild>
          <Button type="button" variant="destructive">
            <Trash2 className="w-4 h-4 mr-2" />
            {t('label')}
          </Button>
        </DialogTrigger>
      )}
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogTitle>{copy?.title ?? t('title')}</DialogTitle>
        <DialogDescription>
          {copy?.description ?? t('description')}
        </DialogDescription>
        <DialogFooter className="flex flex-col gap-2">
          <AsyncButton
            type="button"
            variant="destructive"
            loadingContent={copy?.loading ?? t('deleting')}
            disabled={deleting}
            action={async () => {
              setDeleting(true)
              try {
                await onDelete()
              } finally {
                setDeleting(false)
              }
            }}
          >
            {copy?.yes ?? t('yes')}
          </AsyncButton>
          <DialogClose asChild>
            <Button type="button" variant={'secondary'} disabled={deleting}>
              {copy?.cancel ?? t('cancel')}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
