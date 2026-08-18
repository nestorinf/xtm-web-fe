import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import OtpInput from '../components/OtpInput'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const PASSWORD_COMPLEXITY_REGEX = /^(?=.*[A-Za-z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,128}$/

export default function ResetPassword() {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()

  // El token llega en el FRAGMENTO (#token=…), que el navegador no envía al
  // servidor ni filtra por Referer. Se acepta también `?token=` como respaldo por
  // los correos que ya estaban enviados con el formato anterior: duran 5 minutos,
  // pero no hay razón para romperlos.
  //
  // Se lee UNA sola vez y se limpia la barra de direcciones, para que el token no
  // quede en el historial del navegador ni en una captura de pantalla.
  const token = useMemo(() => {
    const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token')
    const value = String(fromHash || searchParams.get('token') || '').trim()
    if (value) {
      window.history.replaceState(null, '', window.location.pathname)
    }
    return value
  }, [searchParams])
  const [nextPassword, setNextPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showNext, setShowNext] = useState(false)
  const [mfaCode, setMfaCode] = useState('')
  const [mfaRequired, setMfaRequired] = useState(false)
  const [loading, setLoading] = useState(false)
  const [validating, setValidating] = useState(true)
  const [isValidToken, setIsValidToken] = useState(false)
  const [emailHint, setEmailHint] = useState('')
  const [error, setError] = useState('')

  const validatePasswordRecoveryToken = useAuthStore((s) => s.validatePasswordRecoveryToken)
  const resetPasswordWithToken = useAuthStore((s) => s.resetPasswordWithToken)
  const logout = useAuthStore((s) => s.logout)

  useEffect(() => {
    let mounted = true
    if (!token) {
      setIsValidToken(false)
      setError('Link inválido: token no encontrado')
      setValidating(false)
      return
    }

    ; (async () => {
      try {
        const result = await validatePasswordRecoveryToken(token)
        if (!mounted) return
        setIsValidToken(result.valid)
        setEmailHint(result.emailHint || '')
        setMfaRequired(Boolean(result.mfaRequired))
      } catch (err: any) {
        if (!mounted) return
        setIsValidToken(false)
        setError(err.message || 'El link de recuperación es inválido o expiró')
      } finally {
        if (mounted) setValidating(false)
      }
    })()

    return () => {
      mounted = false
    }
  }, [token, validatePasswordRecoveryToken])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (!isValidToken) return
    if (!PASSWORD_COMPLEXITY_REGEX.test(nextPassword)) {
      setError('La nueva contraseña debe tener mínimo 8 caracteres con letra, número y carácter especial')
      return
    }
    if (!PASSWORD_COMPLEXITY_REGEX.test(confirmPassword)) {
      setError('La confirmación debe tener mínimo 8 caracteres con letra, número y carácter especial')
      return
    }
    if (nextPassword !== confirmPassword) {
      setError('Las contraseñas no coinciden')
      return
    }
    if (mfaRequired && !/^\d{6}$/.test(mfaCode.trim())) {
      setError('Ingresa el código MFA de 6 dígitos')
      return
    }

    setLoading(true)
    try {
      await resetPasswordWithToken(token, nextPassword, confirmPassword, mfaRequired ? mfaCode.trim() : undefined)
      logout()
      navigate('/login', {
        replace: true,
        state: { resetPasswordSuccess: 'Contraseña actualizada. Inicia sesión nuevamente.' },
      })
    } catch (err: any) {
      setError(err.message || 'No se pudo restablecer la contraseña')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-black flex flex-col items-center justify-center px-6">
      <div className="w-full max-w-sm bg-[#111] rounded-2xl p-7 border border-gray-900 shadow-2xl">
        <div className="flex items-center space-x-2 mb-1">
          <Icon name="lock_reset" className="text-xtreme-green text-2xl" />
          <h2 className="text-xl font-bold text-white">Restablecer contraseña</h2>
        </div>

        {validating ? (
          <div className="py-8 flex items-center justify-center">
            <div className="w-6 h-6 border-2 border-xtreme-green border-t-transparent rounded-full animate-spin" />
          </div>
        ) : !isValidToken ? (
          <div className="mt-4">
            <p className="text-red-400 text-sm">{error || 'El link de recuperación no es válido.'}</p>
            <p className="text-sm mt-4">
              <Link to="/forgot-password" className="text-xtreme-green font-semibold hover:underline">
                Solicitar un nuevo link
              </Link>
            </p>
          </div>
        ) : (
          <>
            <p className="text-gray-400 text-sm mb-6">
              {emailHint ? `Cuenta: ${emailHint}` : 'Ingresa tu nueva contraseña y confírmala.'}
            </p>
            <p className="text-xs text-gray-400 mb-4">
              Tu nueva contraseña debe tener mínimo 8 caracteres, incluyendo letras, números y caracteres especiales.
            </p>

            <form onSubmit={handleSubmit} className="space-y-4">
              {[
                { label: 'Nueva contraseña', value: nextPassword, onChange: setNextPassword },
                { label: 'Confirmar nueva contraseña', value: confirmPassword, onChange: setConfirmPassword },
              ].map((field) => (
                <div key={field.label}>
                  <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">{field.label}</label>
                  <div className="relative mt-1">
                    <input
                      type={showNext ? 'text' : 'password'}
                      value={field.value}
                      onChange={(e) => field.onChange(e.target.value)}
                      placeholder="Ejemplo: Abc123$%"
                      inputMode="text"
                      maxLength={128}
                      className="w-full bg-[#1a1a1a] border border-gray-800 rounded-xl px-4 py-3 pr-12 text-white text-sm outline-none focus:border-xtreme-green transition-colors"
                    />
                    <button
                      type="button"
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500"
                      onClick={() => setShowNext((v) => !v)}
                    >
                      <Icon name={showNext ? 'visibility_off' : 'visibility'} className="text-lg" />
                    </button>
                  </div>
                </div>
              ))}
              {mfaRequired && (
                <div>
                  <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Código MFA</label>
                  <div className="mt-2">
                    <OtpInput value={mfaCode} onChange={setMfaCode} boxClassName="bg-[#1a1a1a] border border-gray-800 text-white" />
                  </div>
                </div>
              )}

              {error && <p className="text-red-400 text-sm">{error}</p>}
              <button
                type="submit"
                disabled={loading}
                className="w-full bg-xtreme-green text-black font-bold py-3.5 rounded-xl flex items-center justify-center disabled:opacity-50 mt-2"
              >
                {loading
                  ? <div className="w-5 h-5 border-2 border-black border-t-transparent rounded-full animate-spin" />
                  : 'Guardar nueva contraseña'}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  )
}
