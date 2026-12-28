import { ANGELINA_IDS, ANGELINA_THEMES } from '../themes.ts'
import {
  DEFAULT_SELECTION,
  isThemeSelection,
  THEME_STORAGE_KEY,
} from '../preference.ts'
import { AngelinaParallaxController } from './angelina-parallax.ts'
import { en, SETTINGS_NS, zh } from './locales.ts'
import { installAngelinaStyles } from './style.ts'
import { ThemePickerRow } from './ThemePickerRow.tsx'
import type { ClientContext, ThemeSnapshot } from './types.ts'

export type { ClientContext } from './types.ts'
export { ANGELINA_THEMES } from '../themes.ts'
export { AngelinaParallaxController } from './angelina-parallax.ts'

/** Services required from the host's immediately-available web composition. */
export const inject = [
  'theme',
  'slots',
  'locale',
  'configForms',
] as const

const isAngelina = (id: string): boolean => ANGELINA_IDS.has(id)
const THEME_ATTRIBUTE = 'data-ds-theme'

function hostOwnsAngelinaThemes(ctx: ClientContext): boolean {
  const known = new Set(ctx.theme.getTheme().themes.map(theme => theme.id))
  return ANGELINA_THEMES.every(theme => known.has(theme.id))
}

/**
 * Register only the missing theme ids. This is the important fork boundary:
 * the feature branch already ships these ids, while upstream Harness does not.
 */
function registerMissingThemes(ctx: ClientContext): () => void {
  const known = new Set(ctx.theme.getTheme().themes.map(theme => theme.id))
  const disposers: Array<() => void> = []
  for (const theme of ANGELINA_THEMES) {
    if (known.has(theme.id)) continue
    try {
      disposers.push(ctx.theme.register(theme))
    } catch (error) {
      // A sibling theme package may have registered between the snapshot and
      // this call. Re-read and tolerate only the expected duplicate race.
      if (!ctx.theme.getTheme().themes.some(candidate => candidate.id === theme.id)) throw error
    }
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}

/**
 * The host presents color-scheme and tokens but may omit the active
 * theme id. The standalone stylesheet needs that id for its scoped selectors.
 */
function installThemeAttributePresenter(ctx: ClientContext): () => void {
  const previous = document.body.getAttribute(THEME_ATTRIBUTE)
  let presented = previous

  const sync = (snapshot: ThemeSnapshot): void => {
    presented = snapshot.active.id
    document.body.setAttribute(THEME_ATTRIBUTE, presented)
  }

  sync(ctx.theme.getTheme())
  const offChange = ctx.on('theme/change', payload => {
    sync(payload as ThemeSnapshot)
  })

  return () => {
    offChange()
    if (document.body.getAttribute(THEME_ATTRIBUTE) !== presented) return
    if (previous === null) document.body.removeAttribute(THEME_ATTRIBUTE)
    else document.body.setAttribute(THEME_ATTRIBUTE, previous)
  }
}

/** Restore and persist the plugin-owned selection without fighting built-ins. */
function createSelectionBridge(ctx: ClientContext): {
  restore: () => void
  sync: (snapshot: ThemeSnapshot) => void
} {
  const restore = (): void => {
    let persisted: string | null = null
    try {
      persisted = localStorage.getItem(THEME_STORAGE_KEY)
    } catch {
      return
    }
    if (!isThemeSelection(persisted) || !isAngelina(persisted)) return
    if (!ctx.theme.getTheme().themes.some(theme => theme.id === persisted)) return
    if (ctx.theme.getTheme().preference !== persisted) ctx.theme.setTheme(persisted)
  }

  const sync = (snapshot: ThemeSnapshot): void => {
    const value = isAngelina(snapshot.active.id) ? snapshot.active.id : DEFAULT_SELECTION
    try {
      if (localStorage.getItem(THEME_STORAGE_KEY) !== value) {
        localStorage.setItem(THEME_STORAGE_KEY, value)
      }
    } catch {
      // Private browsing or a locked-down embedding can deny storage. Theme
      // switching still works for the current page; only reload persistence degrades.
    }
  }

  return {
    restore,
    sync,
  }
}

/** Browser plugin face mounted by the dsh Loader. */
export function apply(ctx: ClientContext): void {
  // The feature fork owns the complete presentation. Staying passive avoids
  // duplicate settings rows and prevents a separately installed plugin build
  // from overriding the fork's newer glass or parallax implementation.
  if (hostOwnsAngelinaThemes(ctx)) return

  ctx.effect(() => registerMissingThemes(ctx), 'dsh-angelina-themes: register themes')
  ctx.effect(() => installThemeAttributePresenter(ctx), 'dsh-angelina-themes: active theme attribute')

  const bridge = createSelectionBridge(ctx)
  ctx.effect(() => {
    // A settings refresh first publishes the native theme, then notifies
    // scope subscribers in the same turn. A direct user selection, by
    // contrast, publishes immediately and only persists asynchronously.
    const scope = ctx.configForms?.get('ui-theme')
    let initialized = !scope || scope.getSnapshot().value !== undefined
    let revision = 0
    const offChange = ctx.on('theme/change', payload => {
      const change = ++revision
      const snapshot = payload as ThemeSnapshot
      if (!initialized) return
      if (!scope || isAngelina(snapshot.active.id) || !['light', 'dark'].includes(snapshot.active.id)) {
        bridge.sync(snapshot)
        return
      }
      queueMicrotask(() => {
        if (change === revision) bridge.sync(snapshot)
      })
    })
    const unsubscribe = scope?.subscribe(() => {
      if (scope.getSnapshot().value === undefined) return
      initialized = true
      ++revision
      bridge.restore()
    })
    if (initialized) bridge.restore()
    return () => {
      ++revision
      unsubscribe?.()
      offChange()
    }
  }, 'dsh-angelina-themes: selection lifecycle')

  ctx.effect(() => {
    const dispose = ctx.locale.register(SETTINGS_NS, { en, zh })
    return typeof dispose === 'function' ? dispose : undefined
  }, 'dsh-angelina-themes: locale')

  ctx.effect(() => installAngelinaStyles(), 'dsh-angelina-themes: glass stylesheet')

  ctx.effect(() => {
    const parallax = new AngelinaParallaxController()
    parallax.sync(ctx.theme.getTheme().active.id)
    const off = ctx.on('theme/change', payload => {
      parallax.sync((payload as ThemeSnapshot).active.id)
    })
    return () => {
      off()
      parallax.dispose()
    }
  }, 'dsh-angelina-themes: parallax presentation')

  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'angelina-themes',
    order: 11,
    locale: SETTINGS_NS,
    inject: () => ({
      subscribe: (notify: () => void) => ctx.on('theme/change', notify),
      getSnapshot: () => ctx.theme.getTheme(),
      setTheme: (id: string) => ctx.theme.setTheme(id),
    }),
  }, ThemePickerRow))
}
