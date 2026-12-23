import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useToast } from '@/components/ui/use-toast'
import { importChunk } from '@/lib/chunk-reload'
import { exportJsonFilename, loadGroupExport } from '@/lib/export-rows'
import { trpc } from '@/trpc/client'
import { Download, FileDown, FileJson } from 'lucide-react'
import { useTranslations } from 'use-intl'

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
  const utils = trpc.useUtils()

  // Both files are built here, from small pages of rows: the API never
  // loads a whole group (src/lib/export-rows.ts).
  const loadExport = () =>
    loadGroupExport((part, cursor) =>
      utils.client.groups.export.rows.query({ groupId, part, cursor }),
    )

  async function exportJson() {
    try {
      downloadFile(
        JSON.stringify(await loadExport()),
        exportJsonFilename(),
        'application/json',
      )
    } catch {
      toast({ description: tTags('loadError'), variant: 'destructive' })
    }
  }

  async function exportCsv() {
    try {
      const group = await loadExport()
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
        <DropdownMenuItem onSelect={() => void exportJson()}>
          <div
            className="flex items-center gap-2 cursor-pointer"
            title={t('exportJson')}
          >
            <FileJson className="w-4 h-4" />
            <p>{t('exportJson')}</p>
          </div>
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
