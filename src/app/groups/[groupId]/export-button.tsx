import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useToast } from '@/components/ui/use-toast'
import { importChunk } from '@/lib/chunk-reload'
import type { CsvExportGroup } from '@/lib/export-csv'
import { Download, FileDown, FileJson } from 'lucide-react'
import { useTranslations } from 'use-intl'

function exportJsonUrl(groupId: string) {
  return `/api/groups/${groupId}/export/json`
}

function downloadFile(content: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export default function ExportButton({ groupId }: { groupId: string }) {
  const t = useTranslations('Expenses')
  const tTags = useTranslations('Tags')
  const { toast } = useToast()

  // The CSV is built here from the JSON export, not on the server.
  async function exportCsv() {
    try {
      const response = await fetch(exportJsonUrl(groupId), {
        credentials: 'include',
      })
      if (!response.ok) throw new Error(`Export failed: ${response.status}`)
      const group = (await response.json()) as CsvExportGroup
      // The CSV writer is loaded on the first export, not with the page.
      const { buildExpensesCsv, expensesCsvFilename } = await importChunk(
        () => import('@/lib/export-csv'),
      )
      downloadFile(
        buildExpensesCsv(group),
        expensesCsvFilename(group.name),
        'text/csv; charset=utf-8',
      )
    } catch {
      toast({ description: tTags('loadError'), variant: 'destructive' })
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button title={t('export')} variant="secondary" size="icon">
          <Download className="w-4 h-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem asChild>
          <a
            href={exportJsonUrl(groupId)}
            target="_blank"
            rel="noreferrer"
            title={t('exportJson')}
          >
            <div className="flex items-center gap-2">
              <FileJson className="w-4 h-4" />
              <p>{t('exportJson')}</p>
            </div>
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void exportCsv()}>
          <div
            className="flex items-center gap-2 cursor-pointer"
            title={t('exportCsv')}
          >
            <FileDown className="w-4 h-4" />
            <p>{t('exportCsv')}</p>
          </div>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
