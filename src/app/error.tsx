import { ErrorScreenProps } from '@/components/error-boundary'
import { isChunkLoadError } from '@/lib/chunk-reload'
import { useTranslations } from 'use-intl'

/**
 * Retry renders the page again. A file of the app that could not be loaded
 * stays failed until the page itself is loaded again.
 */
export function retryAfterError({ error, reset }: ErrorScreenProps) {
  if (isChunkLoadError(error)) window.location.reload()
  else reset()
}

export default function RootError(props: ErrorScreenProps) {
  const t = useTranslations('Errors')
  return (
    <div className="container max-w-lg py-16 text-center space-y-4">
      <h2 className="text-xl font-semibold">{t('title')}</h2>
      <p className="text-muted-foreground text-sm">{t('generic')}</p>
      <button
        type="button"
        className="inline-flex h-10 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => retryAfterError(props)}
      >
        {t('retry')}
      </button>
    </div>
  )
}
