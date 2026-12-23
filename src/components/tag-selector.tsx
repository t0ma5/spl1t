import { DeletePopup } from '@/components/delete-popup'
import { TagBadge } from '@/components/tag-badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Drawer,
  DrawerContent,
  DrawerTitle,
  DrawerTrigger,
} from '@/components/ui/drawer'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { useMediaQuery } from '@/lib/hooks'
import { tagNameSchema } from '@/lib/tag-schemas'
import { normalizeTagName } from '@/lib/tags'
import { ChevronDown, Trash2, X } from 'lucide-react'
import { forwardRef, useImperativeHandle, useRef, useState } from 'react'
import { useTranslations } from 'use-intl'

type TagOption = { id: string; name: string }

type Props = {
  options: TagOption[]
  /** Selected tag names. */
  value: string[]
  onValueChange: (value: string[]) => void
  allowCreate?: boolean
  onDelete?: (tag: TagOption) => Promise<void>
  maxTags?: number
  disabled?: boolean
  id?: string
  onBlur?: () => void
  'aria-describedby'?: string
  'aria-invalid'?: boolean
}

/**
 * Pick tags by name, add a new one from the search text, or delete a group
 * tag. A popover on desktop, a drawer on phones (upstream #711).
 */
export const TagSelector = forwardRef<HTMLButtonElement, Props>(
  (
    {
      options,
      value,
      onValueChange,
      allowCreate = false,
      onDelete,
      maxTags = Infinity,
      ...props
    },
    ref,
  ) => {
    const t = useTranslations('Tags')
    const label = t(allowCreate ? 'selectOrAdd' : 'select')
    const searchLabel = t(allowCreate ? 'searchOrAdd' : 'search')
    const [open, setOpen] = useState(false)
    const [search, setSearch] = useState('')
    const [deletingTag, setDeletingTag] = useState<TagOption | null>(null)
    const triggerRef = useRef<HTMLButtonElement>(null)
    useImperativeHandle(ref, () => triggerRef.current!)
    const isDesktop = useMediaQuery('(min-width: 768px)')
    const key = normalizeTagName
    const normalizedSearch = key(search)
    const available = Array.from(
      new Map(
        [...options.map((tag) => tag.name), ...value].map((name) => [
          key(name),
          name,
        ]),
      ).values(),
    ).sort((a, b) => a.localeCompare(b))
    const selected = new Set(value.map(key))
    const atLimit = value.length >= maxTags
    const validName = tagNameSchema.safeParse(search)
    const canCreate =
      allowCreate &&
      validName.success &&
      !atLimit &&
      !available.some((name) => key(name) === normalizedSearch)

    const toggle = (name: string) => {
      const nameKey = key(name)
      onValueChange(
        selected.has(nameKey)
          ? value.filter((tag) => key(tag) !== nameKey)
          : [...value, name],
      )
      setSearch('')
    }

    const trigger = (
      <Button
        {...props}
        ref={triggerRef}
        type="button"
        variant="outline"
        aria-expanded={open}
        className="w-full justify-between font-normal"
      >
        {label}
        <ChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
      </Button>
    )
    const visible = available.filter((name) =>
      key(name).includes(normalizedSearch),
    )
    const content = (
      <div className="space-y-2 p-3">
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            // Enter adds the typed tag instead of submitting the form.
            if (event.key !== 'Enter') return
            event.preventDefault()
            if (canCreate) toggle(validName.data!)
            else if (visible.length === 1) toggle(visible[0])
          }}
          placeholder={searchLabel}
          aria-label={searchLabel}
          className="text-base"
        />
        <div
          className="max-h-72 space-y-0.5 overflow-y-auto"
          role="group"
          aria-label={label}
        >
          {visible.map((name) => {
            const option = options.find((tag) => key(tag.name) === key(name))
            const isSelected = selected.has(key(name))
            return (
              <div
                key={key(name)}
                className="flex items-center gap-2 rounded-sm px-2 py-1 text-sm hover:bg-accent"
              >
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <Checkbox
                    checked={isSelected}
                    disabled={atLimit && !isSelected}
                    onCheckedChange={() => toggle(name)}
                  />
                  <TagBadge name={name} />
                </label>
                {onDelete && option && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 shrink-0"
                    aria-label={t('delete', { name })}
                    title={t('delete', { name })}
                    disabled={props.disabled}
                    onClick={() => {
                      setOpen(false)
                      setDeletingTag(option)
                    }}
                  >
                    <Trash2 aria-hidden className="h-4 w-4" />
                  </Button>
                )}
              </div>
            )
          })}
          {visible.length === 0 && !canCreate && (
            <p className="p-2 text-sm text-muted-foreground">{t('empty')}</p>
          )}
          {canCreate && (
            <Button
              type="button"
              variant="ghost"
              className="w-full justify-start"
              onClick={() => toggle(validName.data!)}
            >
              {t('create', { name: validName.data! })}
            </Button>
          )}
        </div>
        {allowCreate && search && !validName.success && (
          <p className="text-sm text-destructive" role="status">
            {t('invalidName')}
          </p>
        )}
        {atLimit && (
          <p className="text-sm text-muted-foreground" role="status">
            {t('limit', { count: maxTags })}
          </p>
        )}
      </div>
    )

    return (
      <div className="space-y-2">
        <DeletePopup
          open={deletingTag !== null}
          showTrigger={false}
          onOpenChange={(isOpen) => {
            if (!isOpen) setDeletingTag(null)
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            triggerRef.current?.focus()
          }}
          copy={{
            title: t('deleteTitle', { name: deletingTag?.name ?? '' }),
            description: t('deleteDescription'),
            yes: t('deleteConfirm'),
            cancel: t('deleteCancel'),
            loading: t('deleting'),
          }}
          onDelete={async () => {
            if (deletingTag === null || !onDelete) return
            await onDelete(deletingTag)
            onValueChange(
              value.filter((name) => key(name) !== key(deletingTag.name)),
            )
            setDeletingTag(null)
          }}
        />
        {isDesktop ? (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>{trigger}</PopoverTrigger>
            <PopoverContent className="p-0" align="start">
              {content}
            </PopoverContent>
          </Popover>
        ) : (
          <Drawer open={open} onOpenChange={setOpen}>
            <DrawerTrigger asChild>{trigger}</DrawerTrigger>
            <DrawerContent className="p-0" aria-describedby={undefined}>
              <DrawerTitle className="sr-only">{label}</DrawerTitle>
              {content}
            </DrawerContent>
          </Drawer>
        )}
        {value.length > 0 && (
          <div className="flex flex-wrap gap-1" aria-live="polite">
            {value.map((name) => (
              <TagBadge key={key(name)} name={name} className="gap-1">
                <span className="break-all">{name}</span>
                <button
                  type="button"
                  disabled={props.disabled}
                  aria-label={t('remove', { name })}
                  title={t('remove', { name })}
                  onClick={() => toggle(name)}
                  className="rounded-sm p-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X aria-hidden className="h-3 w-3" />
                </button>
              </TagBadge>
            ))}
          </div>
        )}
      </div>
    )
  },
)
TagSelector.displayName = 'TagSelector'
