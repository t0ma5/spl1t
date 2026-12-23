'use client'

import { saveRecentGroup } from '@/app/groups/recent-groups-helpers'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { useMediaQuery } from '@/lib/hooks'
import { parsedCsvGroupToImport, runGroupImport } from '@/lib/import-client'
import { groupImportSchema, type GroupImportValues } from '@/lib/schemas'
import {
  looksLikeSplitwiseCsv,
  parseSplitwiseCsv,
} from '@/lib/splitwise-import'
import { looksLikeTricountCsv } from '@/lib/tricount-detect'
import { parseTricountCsv } from '@/lib/tricount-import'
import { trpc } from '@/trpc/client'
import { Loader2, Upload } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import type * as z from 'zod'

type Props = {
  reload: () => void
}

// The same cap the API had for a CSV sent whole.
const MAX_CSV_CHARACTERS = 1_000_000

export function ImportGroupJsonButton({ reload }: Props) {
  const t = useTranslations('Groups.ImportJSON')
  const isDesktop = useMediaQuery('(min-width: 640px)')
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const router = useRouter()
  const utils = trpc.useUtils()

  /** Parse and check the file here; null when an error was shown. */
  async function readImport(text: string): Promise<GroupImportValues | null> {
    let validated: z.ZodSafeParseResult<GroupImportValues>
    if (looksLikeTricountCsv(text) || looksLikeSplitwiseCsv(text)) {
      if (text.length > MAX_CSV_CHARACTERS) {
        setError(t('invalidSchema'))
        return null
      }
      // Both parsers throw an Error that names the row; shown below.
      validated = parsedCsvGroupToImport(
        looksLikeTricountCsv(text)
          ? await parseTricountCsv(text)
          : parseSplitwiseCsv(text),
      )
    } else {
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        setError(t('invalidJson'))
        return null
      }
      validated = groupImportSchema.safeParse(parsed)
    }
    if (!validated.success) {
      const firstIssue = validated.error.issues[0]
      setError(
        firstIssue
          ? `${t('invalidSchema')} (${firstIssue.path.join('.') || 'root'}: ${firstIssue.message})`
          : t('invalidSchema'),
      )
      return null
    }
    return validated.data
  }

  async function handleFile(file: File) {
    setError(null)
    setPending(true)
    try {
      const values = await readImport(await file.text())
      if (!values) return

      // Sent in small requests: start, chunks, finish.
      const { groupId, groupName } = await runGroupImport(values, {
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
