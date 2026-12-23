/*
 * Runs before the app's own code, as a plain file because the
 * Content-Security-Policy allows no inline script.
 */
;(function () {
  // The theme, before the first paint: without this a dark-mode user sees a
  // white flash until the app has loaded. Same storage key and classes as
  // next-themes, which takes over once the app runs.
  try {
    var theme = localStorage.getItem('theme') || 'system'
    var dark =
      theme === 'dark' ||
      (theme === 'system' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches)
    var root = document.documentElement
    root.classList.remove('light', 'dark')
    root.classList.add(dark ? 'dark' : 'light')
    root.style.colorScheme = dark ? 'dark' : 'light'
  } catch (error) {
    // Storage blocked: the app sets the theme a moment later.
  }

  // A script or stylesheet of the build that cannot be loaded: after a
  // deploy the files of the old build are gone. Reload once to get the new
  // index.html; a second failure within the window is shown, not looped on.
  // Same key and window as src/lib/chunk-reload.ts.
  var KEY = 'spl1t-chunk-reload'
  var WINDOW = 10 * 60 * 1000
  window.addEventListener(
    'error',
    function (event) {
      var target = event.target
      if (!target || target === window) return
      if (target.tagName !== 'SCRIPT' && target.tagName !== 'LINK') return
      var url = target.src || target.href || ''
      if (String(url).indexOf('/assets/') < 0) return
      if (!navigator.onLine) return
      try {
        var last = Number(sessionStorage.getItem(KEY))
        var now = Date.now()
        if (last && now - last < WINDOW) return
        sessionStorage.setItem(KEY, String(now))
      } catch (error) {
        return
      }
      window.location.reload()
    },
    true,
  )
})()
