import {
  ThemeProvider as NextThemesProvider,
  type ThemeProviderProps,
} from 'next-themes'

// next-themes renders a <script> that sets the theme before the first paint
// of a server-rendered page. Here public/boot.js does that, and a script
// rendered in the browser never runs: as data it is left alone by the
// browser, the Content-Security-Policy and React's warning.
const inertScript = { type: 'application/json' }

export function ThemeProvider({ children, ...props }: ThemeProviderProps) {
  return (
    <NextThemesProvider scriptProps={inertScript} {...props}>
      {children}
    </NextThemesProvider>
  )
}
