import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]/

export default function ForgotPassword() {
  const [email, setEmail] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [successMessage, setSuccessMessage] = useState('')
  const requestPasswordRecovery = useAuthStore((s) => s.requestPasswordRecovery)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const normalizedEmail = email.trim().toLowerCase()
    if (!normalizedEmail) {
      setError('Debes ingresar tu correo')
      return
    }
    if (CONTROL_CHARS_REGEX.test(normalizedEmail)) {
      setError('Entrada inválida en formulario')
      return
    }

    setLoading(true)
    setError('')
    setSuccessMessage('')
    try {
      const message = await requestPasswordRecovery(normalizedEmail)
      setSuccessMessage(message)
    } catch (err: any) {
      setError(err.message || 'No se pudo enviar el link de recuperación')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen theme-app-bg flex flex-col items-center justify-center px-6 relative overflow-hidden">
      <div className="absolute inset-0 theme-auth-overlay" />
      <div className="w-full max-w-sm rounded-3xl p-7 relative z-10 fade-in-up liquid-glass-strong">
        <div className="flex items-center gap-3 mb-2">
          <span className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 bg-gradient-to-br from-xtreme-green to-xtreme-blue">
            <Icon name="lock_reset" className="text-black text-xl" />
          </span>
          <h2 className="text-xl font-bold">Recuperar contraseña</h2>
        </div>
        <p className="text-sm theme-text-muted mb-6">
          Ingresa tu correo y te enviaremos un link para restablecer tu contraseña.
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="tu@email.com"
              className="mt-1 w-full theme-surface border rounded-xl px-4 py-3 text-sm outline-none focus:border-xtreme-green transition-colors"
            />
          </div>

          {error && <p className="text-red-400 text-sm">{error}</p>}
          {successMessage && <p className="text-xtreme-green text-sm">{successMessage}</p>}

          <button
            type="submit"
            disabled={loading}
            className="w-full btn-base btn-primary py-3.5 rounded-xl flex items-center justify-center disabled:opacity-50 transition-opacity"
          >
            {loading ? (
              <div className="flex items-center gap-2">
                <div className="w-5 h-5 border-2 border-black border-t-transparent rounded-full animate-spin" />
                <span className="text-sm">Enviando...</span>
              </div>
            ) : (
              <span>Enviar link de recuperación</span>
            )}
          </button>
        </form>

        <p className="text-center theme-text-muted text-sm mt-6">
          <Link to="/login" className="text-xtreme-green font-semibold hover:underline">
            Volver a iniciar sesión
          </Link>
        </p>
      </div>
    </div>
  )
}
