'use client'

import { TagSelector } from '@/components/tag-selector'
import { useToast } from '@/components/ui/use-toast'
import { ExpenseTagInput, resolveExpenseTagSelection } from '@/lib/tags'
import { trpc } from '@/trpc/client'
import { useTranslations } from 'next-intl'
import { ComponentPropsWithoutRef, forwardRef } from 'react'

type Props = Omit<
  ComponentPropsWithoutRef<typeof TagSelector>,
  'onDelete' | 'value' | 'onValueChange'
> & {
  groupId: string
  value: ExpenseTagInput[]
  onValueChange: (value: ExpenseTagInput[]) => void
}

/**
 * The tag field of the expense form: names map back to the group's tags
 * (keeping their ids), and a tag can be deleted for the whole group.
 */
export const ExpenseTagSelector = forwardRef<HTMLButtonElement, Props>(
  ({ groupId, options, value, onValueChange, ...props }, ref) => {
    const utils = trpc.useUtils()
    const { toast } = useToast()
    const t = useTranslations('Tags')
    const { mutateAsync } = trpc.groups.deleteTag.useMutation({
      onError: () =>
        toast({ variant: 'destructive', description: t('deleteError') }),
    })
    return (
      <TagSelector
        {...props}
        ref={ref}
        options={options}
        value={value.map((tag) => tag.name)}
        onValueChange={(names) =>
          onValueChange(resolveExpenseTagSelection(names, value, options))
        }
        onDelete={async (tag) => {
          await mutateAsync({ groupId, tagId: tag.id })
          await Promise.all([
            utils.groups.tags.invalidate({ groupId }),
            utils.groups.expenses.invalidate(),
            utils.groups.stats.invalidate(),
          ])
        }}
      />
    )
  },
)
ExpenseTagSelector.displayName = 'ExpenseTagSelector'
