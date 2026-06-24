import { useRef, useState } from 'react'
import { useAuthStore } from '../stores/authStore'
import OtpInput from './OtpInput'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const PASSWORD_COMPLEXITY_REGEX = /^(?=.*[A-Za-z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,128}$/
const RESEND_COOLDOWN_SECONDS = 30

type Step = 'form' | 'code'

export default function ChangePasswordSheet({
  hasMiniPlayer,
  onClose,
  onSuccess,
}: {
  hasMiniPlayer: boolean
  onClose: () => void
  onSuccess: (message: string) => void
}) {
  const user = useAuthStore((s) => s.user)
  const requestPasswordChange = useAuthStore((s) => s.requestPasswordChange)
  const confirmPasswordChange = useAuthStore((s) => s.confirmPasswordChange)

  const [step, setStep] = useState<Step>('form')
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [mfaCode, setMfaCode] = useState('')
  const [showCurrent, setShowCurrent] = useState(false)
  const [showNext, setShowNext] = useState(false)
  const [code, setCode] = useState('')
  const [challengeId, setChallengeId] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [cooldown, setCooldown] = useState(0)
  const startYRef = useRef(0)
  const cooldownTimerRef = useRef<number | null>(null)

  const startCooldown = () => {
    setCooldown(RESEND_COOLDOWN_SECONDS)
    if (cooldownTimerRef.current) window.clearInterval(cooldownTimerRef.current)
    cooldownTimerRef.current = window.setInterval(() => {
      setCooldown((prev) => {
        if (prev <= 1) {
          if (cooldownTimerRef.current) window.clearInterval(cooldownTimerRef.current)
          return 0
        }
        return prev - 1
      })
    }, 1000)
  }

  const handleRequestCode = async () => {
    setError('')
    if (!current) return setError('Ingresa tu contraseña actual')
    if (!PASSWORD_COMPLEXITY_REGEX.test(next)) {
      return setError('La nueva contraseña debe tener mínimo 8 caracteres con letra, número y carácter especial')
    }
    if (next !== confirm) return setError('Las contraseñas no coinciden')
    setSubmitting(true)
    try {
      const { challengeId: id } = await requestPasswordChange(current, next, confirm, mfaCode.trim() || undefined)
      setChallengeId(id)
      setStep('code')
      startCooldown()
    } catch (e: any) {
      setError(e?.message || 'No se pudo iniciar el cambio de contraseña')
    } finally {
      setSubmitting(false)
    }
  }

  const handleConfirmCode = async () => {
    setError('')
    if (!/^\d{6}$/.test(code)) return setError('Ingresa el código de 6 dígitos')
    setSubmitting(true)
    try {
      await confirmPasswordChange(challengeId, code)
      onSuccess('Contraseña actualizada')
      onClose()
    } catch (e: any) {
      setError(e?.message || 'Código inválido')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[97] flex flex-col justify-end"
      onTouchStart={(event) => {
        const touch = event.touches[0]
        if (touch) startYRef.current = touch.clientY
      }}
      onTouchEnd={(event) => {
        const touch = event.changedTouches[0]
        if (touch && startYRef.current && touch.clientY - startYRef.current > 90) onClose()
        startYRef.current = 0
      }}
    >
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div
        className="relative liquid-glass-strong rounded-t-2xl p-5 max-h-[calc(100dvh-110px)] overflow-y-auto no-scrollbar overscroll-contain"
        style={{
          marginBottom: 'max(env(safe-area-inset-bottom), 0px)',
          paddingBottom: hasMiniPlayer
            ? 'calc(max(env(safe-area-inset-bottom),10px) + 130px)'
            : 'calc(max(env(safe-area-inset-bottom),10px) + 65px)',
        }}
      >
        <div className="w-12 h-1 rounded-full bg-white/20 mx-auto mb-3" />

        {step === 'form' ? (
          <>
            <h3 className="font-bold text-lg mb-1">Cambiar contraseña</h3>
            <p className="text-xs text-gray-400 mb-4">
              Te enviaremos un código de verificación a tu correo para confirmar el cambio.
            </p>
            <div className="space-y-3">
              {[
                { label: 'Contraseña actual', value: current, onChange: setCurrent, show: showCurrent, toggle: () => setShowCurrent((v) => !v), strongPassword: false },
                { label: 'Nueva contraseña', value: next, onChange: setNext, show: showNext, toggle: () => setShowNext((v) => !v), strongPassword: true },
                { label: 'Confirmar nueva contraseña', value: confirm, onChange: setConfirm, show: showNext, toggle: () => setShowNext((v) => !v), strongPassword: true },
              ].map((field, i) => (
                <div key={i}>
                  <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">{field.label}</label>
                  <div className="relative mt-1">
                    <input
                      type={field.show ? 'text' : 'password'}
                      value={field.value}
                      onChange={(e) => field.onChange(e.target.value)}
                      placeholder={field.strongPassword ? 'Ejemplo: Abc123$%' : '******'}
                      maxLength={128}
                      className="w-full bg-[#1c1f26] rounded-lg px-4 py-3 pr-12 text-sm outline-none"
                    />
                    <button type="button" className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500" onClick={field.toggle}>
                      <Icon name={field.show ? 'visibility_off' : 'visibility'} className="text-lg" />
                    </button>
                  </div>
                </div>
              ))}
              {user?.mfaEnabled && (
                <div>
                  <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Código MFA</label>
                  <div className="mt-2">
                    <OtpInput value={mfaCode} onChange={setMfaCode} boxClassName="bg-[#1c1f26] border border-white/10 text-white" />
                  </div>
                </div>
              )}
            </div>
            {error && <p className="text-xs text-red-400 mt-3">{error}</p>}
            <div
              className="sticky mt-3 pt-3 bg-[color:var(--bg-elevated)]/88 backdrop-blur-sm rounded-xl"
              style={{ bottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),0px) + 10px)' : '0px' }}
            >
              <button
                type="button"
                onClick={() => void handleRequestCode()}
                disabled={submitting}
                className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-60"
              >
                {submitting ? 'Actualizando...' : 'Actualizar'}
              </button>
            </div>
          </>
        ) : (
          <>
            <button type="button" onClick={() => setStep('form')} className="flex items-center gap-1 text-xs text-gray-400 mb-3">
              <Icon name="arrow_back" className="text-[16px]" />
              Volver
            </button>
            <h3 className="font-bold text-lg mb-1">Verifica tu correo</h3>
            <p className="text-xs text-gray-400 mb-4">
              Ingresa el código de 6 dígitos que enviamos a {user?.email}.
            </p>
            <OtpInput value={code} onChange={setCode} boxClassName="bg-[#1c1f26] border border-white/10 text-white" autoFocus />
            <button
              type="button"
              onClick={() => void handleRequestCode()}
              disabled={cooldown > 0 || submitting}
              className="text-xs text-xtreme-green font-semibold mt-3 disabled:opacity-50 disabled:text-gray-500"
            >
              {cooldown > 0 ? `Reenviar código (${cooldown}s)` : 'Reenviar código'}
            </button>
            {error && <p className="text-xs text-red-400 mt-3">{error}</p>}
            <div
              className="sticky mt-3 pt-3 bg-[color:var(--bg-elevated)]/88 backdrop-blur-sm rounded-xl"
              style={{ bottom: hasMiniPlayer ? 'calc(max(env(safe-area-inset-bottom),0px) + 65px)' : '0px' }}
            >
              <button
                type="button"
                onClick={() => void handleConfirmCode()}
                disabled={submitting || code.length !== 6}
                className="w-full bg-xtreme-green text-black font-bold py-3 rounded-xl disabled:opacity-60"
              >
                {submitting ? 'Confirmando...' : 'Confirmar'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
