import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)
const PASSWORD_COMPLEXITY_REGEX = /^(?=.*[A-Za-z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,128}$/

export default function ChangePassword() {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [mfaCode, setMfaCode] = useState('')
  const [showCurrent, setShowCurrent] = useState(false)
  const [showNext, setShowNext] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [username, setUsername] = useState((useAuthStore.getState().user?.username || '').toLowerCase())
  const changePassword = useAuthStore(s => s.changePassword)
  const refreshMe = useAuthStore(s => s.refreshMe)
  const user = useAuthStore(s => s.user)
  const isPendingDjApproval = user?.role === 'DJ' && user?.djApproved === false
  const navigate = useNavigate()

  useEffect(() => {
    if (!isPendingDjApproval) return
    void refreshMe()
    const timer = window.setInterval(() => {
      void refreshMe()
    }, 12000)
    return () => window.clearInterval(timer)
  }, [isPendingDjApproval, refreshMe])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (isPendingDjApproval) {
      return setError('Tu cuenta DJ está pendiente de aprobación por el administrador')
    }
    if (!PASSWORD_COMPLEXITY_REGEX.test(next)) {
      return setError('La nueva contraseña debe tener mínimo 8 caracteres con letra, número y carácter especial')
    }
    if (!PASSWORD_COMPLEXITY_REGEX.test(confirm)) {
      return setError('La confirmación debe tener mínimo 8 caracteres con letra, número y carácter especial')
    }
    if (next !== confirm) return setError('Las contraseñas no coinciden')
    const normalizedUsername = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '')
    if (!normalizedUsername || normalizedUsername.length < 3) return setError('Username inválido (mínimo 3 caracteres)')
    setLoading(true)
    try {
      await changePassword(current, next, confirm, mfaCode.trim() || undefined, normalizedUsername)
      navigate('/')
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-black flex flex-col items-center justify-center px-6">
      <div className="w-full max-w-sm bg-[#111] rounded-2xl p-7 border border-gray-900 shadow-2xl">
        <div className="flex items-center space-x-2 mb-1">
          <Icon name="lock_reset" className="text-xtreme-green text-2xl" />
          <h2 className="text-xl font-bold text-white">Cambiar Contraseña</h2>
        </div>
        <p className="text-gray-500 text-sm mb-6">
          Hola <span className="text-white font-semibold">{user?.name}</span>, debes cambiar tu contraseña temporal antes de continuar.
        </p>
        <p className="text-xs text-gray-400 mb-4">
          Tu nueva contraseña debe tener mínimo 8 caracteres, incluyendo letras, números y caracteres especiales.
        </p>
        {isPendingDjApproval && (
          <p className="text-amber-300 text-sm mb-4">
            Tu cuenta DJ está pendiente de aprobación del administrador. No puedes cambiar contraseña aún.
          </p>
        )}
        <div className="mb-4">
          <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Username</label>
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24))}
            placeholder="username"
            disabled={isPendingDjApproval}
            className="w-full mt-1 bg-[#1a1a1a] border border-gray-800 rounded-xl px-4 py-3 text-white text-sm outline-none focus:border-xtreme-green transition-colors"
          />
          <p className="text-[11px] text-gray-500 mt-1">Puedes cambiar tu username ahora. Debe ser único.</p>
        </div>
        <form onSubmit={handleSubmit} className="space-y-4">
          {[
            { label: 'Contraseña temporal', value: current, onChange: setCurrent, show: showCurrent, toggle: () => setShowCurrent(v => !v), strongPassword: false },
            {
              label: 'Nueva contraseña',
              value: next,
              onChange: setNext,
              show: showNext,
              toggle: () => setShowNext(v => !v),
              strongPassword: true,
            },
            {
              label: 'Confirmar nueva contraseña',
              value: confirm,
              onChange: setConfirm,
              show: showNext,
              toggle: () => setShowNext(v => !v),
              strongPassword: true,
            },
          ].map((field, i) => (
            <div key={i}>
              <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">{field.label}</label>
              <div className="relative mt-1">
                <input
                  type={field.show ? 'text' : 'password'}
                  value={field.value}
                  onChange={e => field.onChange(e.target.value)}
                  placeholder={field.strongPassword ? 'Ejemplo: Abc123$%' : '******'}
                  disabled={isPendingDjApproval}
                  inputMode="text"
                  maxLength={field.strongPassword ? 128 : undefined}
                  pattern={field.strongPassword ? '(?=.*[A-Za-z])(?=.*\\d)(?=.*[^A-Za-z0-9]).{8,128}' : undefined}
                  className="w-full bg-[#1a1a1a] border border-gray-800 rounded-xl px-4 py-3 pr-12 text-white text-sm outline-none focus:border-xtreme-green transition-colors"
                />
                <button type="button" className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500"
                  onClick={field.toggle}
                  disabled={isPendingDjApproval}>
                  <Icon name={field.show ? 'visibility_off' : 'visibility'} className="text-lg" />
                </button>
              </div>
            </div>
          ))}
          {/* MFA is only set up AFTER the first login (in settings). A first-time user
              hasn't enabled it yet, so don't ask for a code here. */}
          {user?.mfaEnabled && (
            <div>
              <label className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Código MFA</label>
              <input
                type="text"
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                disabled={isPendingDjApproval}
                inputMode="numeric"
                maxLength={6}
                className="w-full mt-1 bg-[#1a1a1a] border border-gray-800 rounded-xl px-4 py-3 text-white text-sm outline-none focus:border-xtreme-green transition-colors tracking-[0.4em]"
              />
            </div>
          )}
          {error && <p className="text-red-400 text-sm">{error}</p>}
          <button type="submit" disabled={loading || isPendingDjApproval}
            className="w-full bg-xtreme-green text-black font-bold py-3.5 rounded-xl flex items-center justify-center disabled:opacity-50 mt-2">
            {loading ? <div className="w-5 h-5 border-2 border-black border-t-transparent rounded-full animate-spin" /> : 'Cambiar contraseña'}
          </button>
        </form>
      </div>
    </div>
  )
}
