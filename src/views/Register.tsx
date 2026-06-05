import { useState } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

export default function Register() {
  const [form, setForm] = useState({ name: '', lastName: '', email: '', cedula: '' })
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPass, setShowPass] = useState(false)
  const [requestedRole, setRequestedRole] = useState<'INSTRUCTOR' | 'DJ' | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  const register = useAuthStore(s => s.register)
  const navigate = useNavigate()

  const set = (key: string, value: string) => setForm(f => ({ ...f, [key]: value }))

  const validateCedula = (c: string) => /^\d{1,9}$/.test(c)
  const validatePassword = (value: string) => /^(?=.*[A-Za-z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,128}$/.test(value)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (!form.name || !form.lastName || !form.email || !form.cedula)
      return setError('Todos los campos son requeridos')
    if (!validateCedula(form.cedula))
      return setError('La cédula debe ser solo números (máximo 9 dígitos)')
    if (!requestedRole)
      return setError('Debes seleccionar si eres Instructor o DJ')
    if (!validatePassword(password))
      return setError('La contraseña debe tener mínimo 8 caracteres con letra, número y carácter especial')
    if (password !== confirmPassword)
      return setError('Las contraseñas no coinciden')

    setLoading(true)
    try {
      await register({ ...form, password, requestedRole })
      setSuccess(true)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  if (success) {
    return (
      <div className="min-h-screen theme-app-bg flex flex-col items-center justify-center px-6 text-center">
        <div className="w-20 h-20 bg-xtreme-green/20 rounded-full flex items-center justify-center mb-6">
          <Icon name="mark_email_read" className="text-xtreme-green text-4xl" />
        </div>
        <h2 className="text-2xl font-bold mb-2">¡Registro exitoso!</h2>
        <p className="theme-text-secondary text-sm mb-6 max-w-xs">
          Tu cuenta fue creada correctamente. Ya puedes iniciar sesión con tu correo y contraseña.
          {requestedRole === 'DJ' && (
            <span className="block mt-2 text-amber-300">
              Tu cuenta DJ queda pendiente de aprobación por administrador.
            </span>
          )}
        </p>
        <button onClick={() => navigate('/login')}
          className="btn-base btn-primary px-8 py-3 rounded-full">
          Ir a Iniciar Sesión
        </button>
      </div>
    )
  }

  return (
    <div className="min-h-screen theme-app-bg flex flex-col items-center justify-center px-6 py-10">
      <div className="mb-8 text-center">
        <div className="flex items-center justify-center space-x-2 mb-2">
          <Icon name="pedal_bike" className="text-xtreme-green text-3xl" />
          <span className="text-2xl font-extrabold tracking-widest bg-clip-text text-transparent bg-gradient-to-r from-xtreme-green to-xtreme-blue">XTREME</span>
        </div>
      </div>

      <div className="w-full max-w-sm rounded-3xl p-7 liquid-glass-strong">
        <h2 className="text-xl font-bold mb-6">Crear cuenta</h2>
        <form onSubmit={handleSubmit} className="space-y-4">
          {[
            { key: 'name', label: 'Nombre', placeholder: 'Juan', type: 'text' },
            { key: 'lastName', label: 'Apellido', placeholder: 'Pérez', type: 'text' },
            { key: 'email', label: 'Email', placeholder: 'juan@email.com', type: 'email' },
            { key: 'cedula', label: 'Cédula (solo números, máx. 9)', placeholder: '123456789', type: 'text', maxLength: 9 },
          ].map(field => (
            <div key={field.key}>
              <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">{field.label}</label>
              <input
                type={field.type}
                value={form[field.key as keyof typeof form]}
                onChange={e => {
                  let v = e.target.value
                  if (field.key === 'cedula') v = v.replace(/\D/g, '').slice(0, 9)
                  set(field.key, v)
                }}
                placeholder={field.placeholder}
                maxLength={field.maxLength}
                className="mt-1 w-full theme-surface border rounded-xl px-4 py-3 text-sm outline-none focus:border-xtreme-green transition-colors"
              />
            </div>
          ))}
          <div>
            <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Contraseña</label>
            <div className="relative mt-1">
              <input
                type={showPass ? 'text' : 'password'}
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="Ejemplo: Abc123$%"
                maxLength={128}
                className="w-full theme-surface border rounded-xl px-4 py-3 pr-12 text-sm outline-none focus:border-xtreme-green transition-colors"
              />
              <button
                type="button"
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500"
                onClick={() => setShowPass(v => !v)}
              >
                <Icon name={showPass ? 'visibility_off' : 'visibility'} className="text-lg" />
              </button>
            </div>
          </div>
          <div>
            <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Confirmar contraseña</label>
            <input
              type={showPass ? 'text' : 'password'}
              value={confirmPassword}
              onChange={e => setConfirmPassword(e.target.value)}
              placeholder="Repite tu contraseña"
              maxLength={128}
              className="mt-1 w-full theme-surface border rounded-xl px-4 py-3 text-sm outline-none focus:border-xtreme-green transition-colors"
            />
          </div>
          <div>
            <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Rol</label>
            <div className="mt-2 space-y-2">
              <label className="flex items-center gap-3 text-sm text-gray-200">
                <input
                  type="checkbox"
                  checked={requestedRole === 'INSTRUCTOR'}
                  onChange={() => setRequestedRole('INSTRUCTOR')}
                  className="h-4 w-4 accent-xtreme-green"
                />
                Eres Instructor
              </label>
              <label className="flex items-center gap-3 text-sm text-gray-200">
                <input
                  type="checkbox"
                  checked={requestedRole === 'DJ'}
                  onChange={() => setRequestedRole('DJ')}
                  className="h-4 w-4 accent-xtreme-green"
                />
                Eres DJ
              </label>
            </div>
            <p className="text-[11px] text-gray-500 mt-2">
              Debes seleccionar una sola opción obligatoriamente.
            </p>
          </div>
          {error && <p className="text-red-400 text-sm">{error}</p>}
          <button type="submit" disabled={loading}
            className="w-full btn-base btn-primary py-3.5 rounded-xl flex items-center justify-center disabled:opacity-50 mt-2 shadow-[0_10px_20px_rgba(164,212,108,0.28)]">
            {loading ? <div className="w-5 h-5 border-2 border-black border-t-transparent rounded-full animate-spin" /> : 'Registrarme'}
          </button>
        </form>
        <p className="text-center text-gray-500 text-sm mt-6">
          ¿Ya tienes cuenta?{' '}
          <Link to="/login" className="text-xtreme-green font-semibold hover:underline">Inicia sesión</Link>
        </p>
      </div>
    </div>
  )
}
