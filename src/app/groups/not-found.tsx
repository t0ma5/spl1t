import { Button } from '@/components/ui/button'
import { Link } from '@/router'
import { useTranslations } from 'use-intl'

export default function NotFound() {
  const t = useTranslations('Groups.NotFound')
  return (
    <div className="flex flex-col gap-2">
      <p>{t('text')}</p>
      <p>
        <Button asChild variant="secondary">
          <Link href="/groups">{t('link')}</Link>
        </Button>
      </p>
    </div>
  )
}
