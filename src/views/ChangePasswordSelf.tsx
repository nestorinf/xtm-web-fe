import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import OtpInput from '../components/OtpInput'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const PASSWORD_COMPLEXITY_REGEX = /^(?=.*[A-Za-z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,128}$/
const RESEND_COOLDOWN_SECONDS = 30

type Step = 'form' | 'code'

export default function ChangePasswordSelf() {
  const navigate = useNavigate()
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
  const [toast, setToast] = useState('')
  const [cooldown, setCooldown] = useState(0)
  const cooldownTimerRef = useRef<number | null>(null)

  const showToast = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2200)
  }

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
      showToast('Contraseña actualizada')
      navigate(-1)
    } catch (e: any) {
      setError(e?.message || 'Código inválido')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
        <button
          onClick={() => (step === 'code' ? setStep('form') : navigate(-1))}
          className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0"
          aria-label="Volver"
        >
          <Icon name="arrow_back" />
        </button>
        <h1 className="text-lg font-bold truncate flex-1">Cambiar contraseña</h1>
      </div>

      <div className="px-4 pt-4 space-y-4">
        <div className="theme-surface border border-white/10 rounded-2xl p-4">
          {step === 'form' ? (
            <>
              <p className="text-xs theme-text-muted mb-4">
                Te enviaremos un código de verificación a tu correo para confirmar el cambio.
              </p>
              <div className="space-y-3">
                {[
                  { label: 'Contraseña actual', value: current, onChange: setCurrent, show: showCurrent, toggle: () => setShowCurrent((v) => !v) },
                  { label: 'Nueva contraseña', value: next, onChange: setNext, show: showNext, toggle: () => setShowNext((v) => !v), strongPassword: true },
                  { label: 'Confirmar nueva contraseña', value: confirm, onChange: setConfirm, show: showNext, toggle: () => setShowNext((v) => !v), strongPassword: true },
                ].map((field, i) => (
                  <div key={i}>
                    <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">{field.label}</label>
                    <div className="relative mt-1">
                      <input
                        type={field.show ? 'text' : 'password'}
                        value={field.value}
                        onChange={(e) => field.onChange(e.target.value)}
                        placeholder={field.strongPassword ? 'Ejemplo: Abc123$%' : '******'}
                        maxLength={128}
                        className="w-full theme-soft border rounded-xl px-4 py-3 pr-12 text-sm outline-none"
                      />
                      <button type="button" className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500" onClick={field.toggle}>
                        <Icon name={field.show ? 'visibility_off' : 'visibility'} className="text-lg" />
                      </button>
                    </div>
                  </div>
                ))}
                {user?.mfaEnabled && (
                  <div>
                    <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Código MFA</label>
                    <div className="mt-2">
                      <OtpInput value={mfaCode} onChange={setMfaCode} boxClassName="theme-soft border border-white/10 theme-text-primary" />
                    </div>
                  </div>
                )}
              </div>
              {error && <p className="text-xs text-red-400 mt-3">{error}</p>}
              <button
                type="button"
                onClick={() => void handleRequestCode()}
                disabled={submitting}
                className="w-full btn-base btn-primary py-3 rounded-xl disabled:opacity-60 mt-4"
              >
                {submitting ? 'Actualizando...' : 'Actualizar'}
              </button>
            </>
          ) : (
            <>
              <p className="text-xs theme-text-muted mb-4">
                Ingresa el código de 6 dígitos que enviamos a {user?.email}.
              </p>
              <OtpInput value={code} onChange={setCode} boxClassName="theme-soft border border-white/10 theme-text-primary" autoFocus />
              <button
                type="button"
                onClick={() => void handleRequestCode()}
                disabled={cooldown > 0 || submitting}
                className="text-xs text-xtreme-green font-semibold mt-3 disabled:opacity-50 disabled:text-gray-500"
              >
                {cooldown > 0 ? `Reenviar código (${cooldown}s)` : 'Reenviar código'}
              </button>
              {error && <p className="text-xs text-red-400 mt-3">{error}</p>}
              <button
                type="button"
                onClick={() => void handleConfirmCode()}
                disabled={submitting || code.length !== 6}
                className="w-full btn-base btn-primary py-3 rounded-xl disabled:opacity-60 mt-4"
              >
                {submitting ? 'Confirmando...' : 'Confirmar'}
              </button>
            </>
          )}
        </div>
      </div>

      {toast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 bg-black/80 text-white text-sm px-4 py-2 rounded-full z-50">
          {toast}
        </div>
      )}
    </div>
  )
}
