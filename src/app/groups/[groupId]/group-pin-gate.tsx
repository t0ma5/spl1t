import { useDailyResetTime } from '@/components/daily-limit-notice'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { isDatabaseLimitAnswer } from '@/lib/daily-limits'
import { PIN_GROUP_LOCKED } from '@/lib/pin-attempt'
import { trpc } from '@/trpc/client'
import { TRPCClientError } from '@trpc/client'
import { Loader2 } from 'lucide-react'
import { PropsWithChildren, useState } from 'react'
import { useTranslations } from 'use-intl'

type Props = PropsWithChildren<{
  groupId: string
  hasPin: boolean
  locked: boolean
}>

export function GroupPinGate({ groupId, hasPin, locked, children }: Props) {
  const t = useTranslations('GroupPin')
  const tLimit = useTranslations('DailyLimit')
  const resetTime = useDailyResetTime()
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const utils = trpc.useUtils()
  const { mutateAsync, isPending } = trpc.groups.verifyPin.useMutation()

  if (!hasPin || !locked) return <>{children}</>

  return (
    <Dialog open>
      <DialogContent
        className="sm:max-w-md [&>button.absolute]:hidden"
        onPointerDownOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={async (event) => {
            event.preventDefault()
            setError(null)
            try {
              await mutateAsync({ groupId, pin })
              await utils.groups.get.invalidate({ groupId })
            } catch (err) {
              // Only a rejected PIN is "incorrect". A rate limit or a network
              // or server failure says so, so the user does not retry blindly.
              const code =
                err instanceof TRPCClientError
                  ? (err.data as { code?: string } | undefined)?.code
                  : undefined
              if (isDatabaseLimitAnswer(err)) {
                // A guess that cannot be counted is not checked.
                setError(tLimit('pin', { time: resetTime() }))
                return
              }
              setError(
                code === 'UNAUTHORIZED'
                  ? t('incorrect')
                  : code === 'TOO_MANY_REQUESTS'
                    ? t(
                        err instanceof Error && err.message === PIN_GROUP_LOCKED
                          ? 'groupLocked'
                          : 'tooManyAttempts',
                      )
                    : code === 'BAD_REQUEST'
                      ? t('invalidFormat')
                      : t('unexpectedError'),
              )
            }
          }}
        >
          <Input
            type="password"
            aria-label={t('placeholder')}
            aria-invalid={error !== null}
            aria-describedby={error ? 'group-pin-error' : undefined}
            inputMode="numeric"
            autoComplete="off"
            placeholder={t('placeholder')}
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            required
            minLength={4}
            maxLength={8}
            pattern="\d{4,8}"
          />
          {error && (
            <p
              id="group-pin-error"
              role="alert"
              className="text-sm text-destructive"
            >
              {error}
            </p>
          )}
          <Button type="submit" disabled={isPending || pin.length < 4}>
            {isPending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              t('unlock')
            )}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
