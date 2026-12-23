import { saveRecentGroup } from '@/app/groups/recent-groups-helpers'
import { useDailyResetTime } from '@/components/daily-limit-notice'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { importChunk } from '@/lib/chunk-reload'
import {
  DATABASE_LIMIT,
  HOURLY_LIMIT,
  IMPORT_LIMIT,
  IMPORT_MAX_EXPENSES,
  IMPORT_TOO_LARGE,
} from '@/lib/daily-limits'
import { useMediaQuery } from '@/lib/hooks'
import { useRouter } from '@/router'
import { trpc } from '@/trpc/client'
import { Loader2, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslations } from 'use-intl'

type Props = {
  reload: () => void
}

export function ImportGroupJsonButton({ reload }: Props) {
  const t = useTranslations('Groups.ImportJSON')
  const tLimit = useTranslations('DailyLimit')
  const resetTime = useDailyResetTime()
  const isDesktop = useMediaQuery('(min-width: 640px)')
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const router = useRouter()
  const utils = trpc.useUtils()

  async function handleFile(file: File) {
    setError(null)
    setPending(true)
    try {
      // The parsers and the checks are loaded now, not with the page.
      const { readImportFile, runGroupImport } = await importChunk(
        () => import('@/lib/import-file'),
      )
      const read = await readImportFile(await file.text())
      if (!read.ok) {
        if (read.error === 'tooLarge') {
          setError(t('tooLarge', { max: IMPORT_MAX_EXPENSES }))
          return
        }
        setError(
          read.detail ? `${t(read.error)} (${read.detail})` : t(read.error),
        )
        return
      }

      // Sent in small requests: start, chunks, finish.
      const { groupId, groupName } = await runGroupImport(read.values, {
        start: (input) => utils.client.groups.import.start.mutate(input),
        chunk: (input) => utils.client.groups.import.chunk.mutate(input),
        finish: (input) => utils.client.groups.import.finish.mutate(input),
      })
      saveRecentGroup({ id: groupId, name: groupName })
      await utils.groups.invalidate()
      reload()
      setOpen(false)
      router.push(`/groups/${groupId}`)
    } catch (importError) {
      // The parsers and the API answer with a message naming the problem
      // (row, currency, …); show it next to the generic text.
      const detail =
        importError instanceof Error ? importError.message.trim() : ''
      if (detail === IMPORT_LIMIT || detail === DATABASE_LIMIT) {
        setError(
          tLimit(detail === IMPORT_LIMIT ? 'imports' : 'notSaved', {
            time: resetTime(),
          }),
        )
        return
      }
      if (detail === HOURLY_LIMIT) {
        setError(tLimit('hourly'))
        return
      }
      if (detail === IMPORT_TOO_LARGE) {
        setError(t('tooLarge', { max: IMPORT_MAX_EXPENSES }))
        return
      }
      setError(detail ? `${t('error')} (${detail})` : t('error'))
    } finally {
      setPending(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="secondary">{t('button')}</Button>
      </PopoverTrigger>
      <PopoverContent
        align={isDesktop ? 'end' : 'start'}
        className="[&_p]:text-sm flex flex-col gap-3"
      >
        <h3 className="font-bold">{t('title')}</h3>
        <p>{t('description')}</p>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json,text/csv,.csv"
          className="hidden"
          disabled={pending}
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) void handleFile(file)
          }}
        />
        <Button
          type="button"
          disabled={pending}
          onClick={() => fileInputRef.current?.click()}
        >
          {pending ? (
            <Loader2 className="w-4 h-4 mr-2 animate-spin" />
          ) : (
            <Upload className="w-4 h-4 mr-2" />
          )}
          {pending ? t('importing') : t('chooseFile')}
        </Button>
        {error && <p className="text-destructive">{error}</p>}
      </PopoverContent>
    </Popover>
  )
}
