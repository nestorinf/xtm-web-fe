import { useState } from 'react'
import { useNavigate, Link, useLocation } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { useLibraryStore } from '../stores/libraryStore'
import OtpInput from '../components/OtpInput'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)
const CONTROL_CHARS_REGEX = /[\x00-\x1f\x7f]/

type LocationState = {
  resetPasswordSuccess?: string
  sessionExpiredMessage?: string
  email?: string
  password?: string
  mfaChallenge?: { id: string; expiresAt?: string }
  sessionConflict?: { userAgent?: string | null; ipAddress?: string | null; lastSeenAt?: string }
}

export default function Login() {
  const navigate = useNavigate()
  const location = useLocation()
  const state = (location.state as LocationState) || {}

  const [email, setEmail] = useState(state.email || '')
  const [password, setPassword] = useState(state.password || '')
  const [showPass, setShowPass] = useState(false)
  const [mfaCode, setMfaCode] = useState('')
  const [mfaChallenge, setMfaChallenge] = useState<{ id: string; expiresAt?: string } | null>(state.mfaChallenge || null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [sessionConflict, setSessionConflict] = useState<{
    userAgent?: string | null
    ipAddress?: string | null
    lastSeenAt?: string
  } | null>(state.sessionConflict || null)
  const login = useAuthStore(s => s.login)
  const verifyLoginMfa = useAuthStore(s => s.verifyLoginMfa)
  const precheckTerms = useAuthStore(s => s.precheckTerms)
  const fetchLibrary = useLibraryStore(s => s.fetchLibrary)
  const successNotice = typeof state.resetPasswordSuccess === 'string' ? state.resetPasswordSuccess : ''
  const sessionNotice = typeof state.sessionExpiredMessage === 'string' ? state.sessionExpiredMessage : ''

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    const normalizedEmail = email.trim().toLowerCase()
    if (!normalizedEmail || !password) { setError('Completa todos los campos'); return }
    if (CONTROL_CHARS_REGEX.test(normalizedEmail) || CONTROL_CHARS_REGEX.test(password)) {
      setError('Entrada inválida en formulario')
      return
    }
    setLoading(true)
    setError('')
    try {
      // Valida credenciales SIN emitir token todavía — si el usuario nunca
      // aceptó los Términos y Condiciones, ni siquiera se llama a /login;
      // se manda a /terms y ahí, si acepta, se llama al login real.
      const check = await precheckTerms(normalizedEmail, password)
      if (!check.termsAccepted) {
        navigate('/terms', { state: { email: normalizedEmail, password } })
        return
      }
      const result = await login(normalizedEmail, password)
      if ('sessionConflict' in result) {
        setSessionConflict(result.deviceInfo)
        return
      }
      if ('mfaRequired' in result) {
        if (!result.challengeId) throw new Error('No se pudo iniciar la validación MFA')
        setMfaChallenge({ id: result.challengeId, expiresAt: result.expiresAt })
        setMfaCode('')
        return
      }
      if ('termsRequired' in result) {
        navigate('/terms', { state: { email: normalizedEmail, password } })
        return
      }
      await fetchLibrary()
      if (result.mustChangePassword) navigate('/change-password')
      else navigate('/')
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const handleForceLogin = async () => {
    const normalizedEmail = email.trim().toLowerCase()
    setLoading(true)
    setError('')
    try {
      const result = await login(normalizedEmail, password, true)
      if ('mfaRequired' in result) {
        if (!result.challengeId) throw new Error('No se pudo iniciar la validación MFA')
        setMfaChallenge({ id: result.challengeId, expiresAt: result.expiresAt })
        setSessionConflict(null)
        setMfaCode('')
        return
      }
      if ('termsRequired' in result) {
        setSessionConflict(null)
        navigate('/terms', { state: { email: normalizedEmail, password } })
        return
      }
      if ('mustChangePassword' in result) {
        await fetchLibrary()
        if (result.mustChangePassword) navigate('/change-password')
        else navigate('/')
      }
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!mfaChallenge?.id) return
    const code = mfaCode.trim()
    if (!/^\d{6}$/.test(code)) {
      setError('Ingresa el código de 6 dígitos')
      return
    }
    setLoading(true)
    setError('')
    try {
      const result = await verifyLoginMfa(mfaChallenge.id, code)
      await fetchLibrary()
      if (result.mustChangePassword) navigate('/change-password')
      else navigate('/')
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen theme-app-bg flex flex-col items-center justify-center px-6 relative overflow-hidden">
      <div className="absolute inset-0 theme-auth-overlay" />

      {/* Logo */}
      <div className="mb-6 text-center relative z-10 fade-in-up">
        <div className="flex items-center justify-center">
          <img
            src="/logo-transparent.png"
            alt="XTM"
            className="w-28 h-28 object-contain"
            style={{ filter: 'drop-shadow(0 0 20px rgba(158,254,60,0.32)) drop-shadow(0 0 34px rgba(0,0,232,0.28))' }}
          />
        </div>
      </div>

      <div className="relative z-10 mb-6 flex items-center gap-2 text-xs uppercase tracking-widest theme-pill rounded-full px-3 py-1.5">

        <Icon name="directions_bike" className="text-xtreme-blue text-base" />
        <span>Xtreme Bike Music</span>
      </div>

      {/* Card */}
      <div className="w-full max-w-sm rounded-3xl p-7 relative z-10 fade-in-up liquid-glass-strong">
        <h2 className="text-xl font-bold mb-6">
          {sessionConflict
            ? 'Sesión activa detectada'
            : mfaChallenge
              ? 'Verificación MFA'
              : 'Iniciar sesión'}
        </h2>

        {sessionConflict ? (
          <div className="space-y-4">
            <p className="text-sm theme-text-muted">
              Ya tienes una sesión activa en otro dispositivo. Si continúas, esa sesión se cerrará automáticamente.
            </p>

            <div className="rounded-xl theme-surface border border-white/10 p-3 space-y-2 text-sm">
              {sessionConflict.userAgent && (
                <div className="flex gap-2">
                  <Icon name="devices" className="text-base theme-text-muted shrink-0 mt-0.5" />
                  <span className="break-all theme-text-muted">{sessionConflict.userAgent.slice(0, 80)}</span>
                </div>
              )}
              {sessionConflict.ipAddress && (
                <div className="flex gap-2">
                  <Icon name="location_on" className="text-base theme-text-muted shrink-0 mt-0.5" />
                  <span className="theme-text-muted">{sessionConflict.ipAddress}</span>
                </div>
              )}
              {sessionConflict.lastSeenAt && (
                <div className="flex gap-2">
                  <Icon name="schedule" className="text-base theme-text-muted shrink-0 mt-0.5" />
                  <span className="theme-text-muted">
                    {new Date(sessionConflict.lastSeenAt).toLocaleString('es-VE', {
                      day: '2-digit', month: 'short', year: 'numeric',
                      hour: '2-digit', minute: '2-digit',
                    })}
                  </span>
                </div>
              )}
            </div>

            {error && <p className="text-red-400 text-sm">{error}</p>}

            <button
              type="button"
              onClick={handleForceLogin}
              disabled={loading}
              className="w-full btn-base btn-primary py-3.5 rounded-xl flex items-center justify-center space-x-2 disabled:opacity-50 transition-opacity shadow-[0_10px_20px_rgba(158,254,60,0.28)]"
            >
              {loading ? (
                <div className="flex items-center gap-2">
                  <div className="w-5 h-5 border-2 border-black border-t-transparent rounded-full animate-spin" />
                  <span className="text-sm">Cerrando sesión anterior...</span>
                </div>
              ) : (
                <span>Cerrar sesión anterior y continuar</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => { setSessionConflict(null); setError('') }}
              className="w-full text-xs theme-text-muted hover:text-xtreme-green transition-colors"
            >
              Cancelar
            </button>
          </div>
        ) : mfaChallenge ? (
          <form onSubmit={handleMfaSubmit} className="space-y-4">
            <p className="text-sm theme-text-muted">
              Ingresa el código de Google Authenticator para completar el inicio de sesión.
            </p>
            <div>
              <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Código MFA</label>
              <div className="mt-2">
                <OtpInput value={mfaCode} onChange={setMfaCode} autoFocus />
              </div>
            </div>
            {error && <p className="text-red-400 text-sm">{error}</p>}
            <button type="submit" disabled={loading}
              className="w-full btn-base btn-primary py-3.5 rounded-xl flex items-center justify-center space-x-2 disabled:opacity-50 transition-opacity mt-2 shadow-[0_10px_20px_rgba(158,254,60,0.28)]">
              {loading ? (
                <div className="flex items-center gap-2">
                  <div className="w-5 h-5 border-2 border-black border-t-transparent rounded-full animate-spin" />
                  <span className="text-sm">Validando...</span>
                </div>
              ) : (
                <span>Validar código</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setMfaChallenge(null)
                setMfaCode('')
                setError('')
              }}
              className="w-full text-xs theme-text-muted hover:text-xtreme-green transition-colors"
            >
              Volver al login
            </button>
          </form>
        ) : (
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Email</label>
              <input
                type="email" value={email} onChange={e => setEmail(e.target.value)}
                placeholder="tu@email.com"
                className="mt-1 w-full theme-surface border rounded-xl px-4 py-3 text-sm outline-none focus:border-xtreme-green transition-colors"
              />
            </div>
            <div>
              <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Contraseña</label>
              <div className="relative mt-1">
                <input
                  type={showPass ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full theme-surface border rounded-xl px-4 py-3 pr-12 text-sm outline-none focus:border-xtreme-green transition-colors"
                />
                <button type="button" className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500"
                  onClick={() => setShowPass(v => !v)}>
                  <Icon name={showPass ? 'visibility_off' : 'visibility'} className="text-lg" />
                </button>
              </div>
              <div className="mt-2 text-right">
                <Link to="/forgot-password" className="text-xs text-xtreme-green font-semibold hover:underline">
                  ¿Olvidaste tu contraseña?
                </Link>
              </div>
            </div>
            {successNotice && <p className="text-xtreme-green text-sm">{successNotice}</p>}
            {sessionNotice && <p className="text-amber-300 text-sm">{sessionNotice}</p>}
            {error && <p className="text-red-400 text-sm">{error}</p>}
            <button type="submit" disabled={loading}
              className="w-full btn-base btn-primary py-3.5 rounded-xl flex items-center justify-center space-x-2 disabled:opacity-50 transition-opacity mt-2 shadow-[0_10px_20px_rgba(158,254,60,0.28)]">
              {loading ? (
                <div className="flex items-center gap-2">
                  <div className="w-5 h-5 border-2 border-black border-t-transparent rounded-full animate-spin" />
                  <span className="text-sm">Entrando...</span>
                </div>
              ) : (
                <span>Entrar</span>
              )}
            </button>
          </form>
        )}

      </div>
    </div>
  )
}
