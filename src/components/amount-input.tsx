import * as React from 'react'

import { Input, InputProps } from '@/components/ui/input'
import { normalizeNumberInput } from '@/lib/number-input'
import { cn } from '@/lib/utils'

type Props = Omit<InputProps, 'onChange' | 'step'> & {
  /** Decimals of the currency: tells `1,250` (a thousand) from `1,25`. */
  decimalDigits: number
  /** Gets the number in plain form: `1250.5` for a typed `1,250.50`. */
  onChange: (amount: string) => void
  /** Take formulas like `10+5`. The caller evaluates them. */
  allowExpression?: boolean
  prefix?: string
  postfix?: string
  affixClassName?: string
}

const AmountInput = React.forwardRef<HTMLInputElement, Props>(
  (
    {
      className,
      affixClassName,
      decimalDigits,
      allowExpression = true,
      prefix,
      postfix,
      value,
      onChange,
      onBlur,
      onKeyDown,
      ...props
    },
    ref,
  ) => {
    // The text as typed, while the user is typing. Whether a separator groups
    // digits or starts the decimals shows only in the whole text, so it must
    // not be replaced after every key.
    const [draft, setDraft] = React.useState<string | null>(null)
    return (
      <div className="flex items-baseline gap-2">
        {prefix !== undefined && (
          <span className={cn(affixClassName)}>{prefix}</span>
        )}
        <Input
          className={cn('text-base', className)}
          type="text"
          inputMode={decimalDigits > 0 ? 'decimal' : 'numeric'}
          placeholder={(10 ** -decimalDigits)
            .toFixed(decimalDigits)
            .replace('1', '0')}
          onFocus={(e) => {
            // small delay to work around Safari clearing selection on mouse up
            const target = e.currentTarget
            setTimeout(() => target.select(), 1)
          }}
          ref={ref}
          {...props}
          value={draft ?? value}
          onChange={(event) => {
            const text = event.target.value.replace(/[^0-9.,+*/() -]/g, '')
            setDraft(text)
            onChange(
              normalizeNumberInput(text, { decimalDigits, allowExpression }),
            )
          }}
          onBlur={(event) => {
            setDraft(null)
            onBlur?.(event)
          }}
          onKeyDown={(event) => {
            onKeyDown?.(event)
            // Enter submits the form without leaving the field; finish the
            // amount first, as leaving it would.
            // A real blur() would stop the browser from submitting.
            if (event.key !== 'Enter') return
            setDraft(null)
            onBlur?.(event as unknown as React.FocusEvent<HTMLInputElement>)
          }}
        />
        {postfix !== undefined && (
          <span className={cn(affixClassName)}>{postfix}</span>
        )}
      </div>
    )
  },
)
AmountInput.displayName = 'AmountInput'

export { AmountInput }
