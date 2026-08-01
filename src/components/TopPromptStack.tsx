import type { ReactNode } from 'react'

export type TopPromptItem = {
  id: string
  title: string
  description?: string
  icon?: string
  tone?: 'info' | 'success' | 'warning'
  actionLabel?: string
  onClick?: () => void
  onDismiss?: () => void
  right?: ReactNode
}

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const toneClass = (tone: TopPromptItem['tone'] = 'info') => {
  if (tone === 'success') return 'border-xtreme-green/20 bg-xtreme-green/10 text-xtreme-green'
  if (tone === 'warning') return 'border-orange-400/25 bg-orange-400/10 text-orange-300'
  return 'border-xtreme-green/20 bg-xtreme-green/15 text-xtreme-green'
}

// `topPromptStackOffsetClass` se mudó a `utils/topPromptLayout.ts`: exportar una función
// no-componente desde acá rompía Fast Refresh y forzaba recarga completa de la app.
// No volver a agregar exports que no sean componentes en este archivo.

export default function TopPromptStack({ prompts }: { prompts: TopPromptItem[] }) {
  if (!prompts.length) return null

  return (
    <div className="fixed left-3 right-3 top-[72px] z-[39] space-y-2">
      {prompts.map((prompt) => {
        const content = (
          <div className="flex items-center gap-3">
            <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${toneClass(prompt.tone)}`}>
              <Icon name={prompt.icon || 'info'} className="text-[20px]" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold leading-tight">{prompt.title}</p>
              {prompt.description && (
                <p className="text-[11px] theme-text-muted truncate">{prompt.description}</p>
              )}
            </div>
            {prompt.right || (!prompt.onDismiss && <Icon name="chevron_right" className="text-[20px] theme-text-muted" />)}
          </div>
        )

        const dismissBtn = prompt.onDismiss ? (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); prompt.onDismiss?.() }}
            className="absolute top-1.5 right-1.5 w-7 h-7 rounded-full theme-soft flex items-center justify-center"
            aria-label="Cerrar"
          >
            <Icon name="close" className="text-[16px]" />
          </button>
        ) : null

        if (!prompt.onClick) {
          return (
            <div key={prompt.id} className="relative rounded-2xl liquid-glass-strong border border-white/10 px-3 py-2.5 text-left">
              {dismissBtn}
              <div className={prompt.onDismiss ? 'pr-8' : ''}>{content}</div>
            </div>
          )
        }

        return (
          <div key={prompt.id} className="relative">
            <button
              type="button"
              onClick={prompt.onClick}
              className="w-full rounded-2xl liquid-glass-strong border border-white/10 px-3 py-2.5 text-left transition-all duration-200 ease-out active:scale-[0.985]"
            >
              <div className={prompt.onDismiss ? 'pr-8' : ''}>{content}</div>
            </button>
            {dismissBtn}
          </div>
        )
      })}
    </div>
  )
}
