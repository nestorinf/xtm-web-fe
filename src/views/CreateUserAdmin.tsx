import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { getApiUrl } from '../config'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

type CreateUserForm = {
  name: string
  lastName: string
  email: string
  cedula: string
  username: string
  requestedRole: string
}

const EMPTY_FORM: CreateUserForm = { name: '', lastName: '', email: '', cedula: '', username: '', requestedRole: 'INSTRUCTOR' }

export default function CreateUserAdmin() {
  const navigate = useNavigate()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canCreateUsers = hasPermission('gen_users_create')
  const getHeaders = useAuthStore((s) => s.getHeaders)
  const authRole = useAuthStore((s) => s.user?.role)
  const canAssignAdminRole = authRole === 'ROOT' || authRole === 'ADMINISTRADOR'

  const [form, setForm] = useState<CreateUserForm>(EMPTY_FORM)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof CreateUserForm, string>>>({})
  const [serverError, setServerError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const updateForm = (key: keyof CreateUserForm, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }))
    setFieldErrors((prev) => ({ ...prev, [key]: '' }))
    setServerError('')
  }

  const handleSubmit = async () => {
    setServerError('')
    const payload = {
      ...form,
      email: form.email.trim().toLowerCase(),
      cedula: form.cedula.replace(/\D/g, ''),
      username: form.username.trim(),
    }
    const nextErrors: Partial<Record<keyof CreateUserForm, string>> = {}
    if (!payload.name.trim()) nextErrors.name = 'Nombre requerido'
    if (!payload.lastName.trim()) nextErrors.lastName = 'Apellido requerido'
    if (!payload.email) nextErrors.email = 'Correo requerido'
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) nextErrors.email = 'Correo inválido'
    if (!payload.cedula) nextErrors.cedula = 'Cédula requerida'
    else if (!/^\d{1,12}$/.test(payload.cedula)) nextErrors.cedula = 'Solo números, máximo 12 dígitos'
    if (payload.username && !/^[a-zA-Z0-9_]{3,40}$/.test(payload.username)) nextErrors.username = 'Solo letras, números o _, mínimo 3'
    if (!payload.requestedRole) nextErrors.requestedRole = 'Rol requerido'
    if (Object.keys(nextErrors).length) {
      setFieldErrors(nextErrors)
      return
    }
    setSubmitting(true)
    try {
      const res = await fetch(getApiUrl('/auth/admin/users'), {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'No se pudo crear usuario')
      navigate(-1)
    } catch (e: any) {
      setServerError(e.message || 'No se pudo crear usuario')
    } finally {
      setSubmitting(false)
    }
  }

  if (!canCreateUsers) {
    return (
      <div className="px-4 py-8">
        <p className="text-sm theme-text-secondary">No tienes acceso a esta sección.</p>
      </div>
    )
  }

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
        <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0" aria-label="Volver">
          <Icon name="arrow_back" />
        </button>
        <h1 className="text-lg font-bold truncate flex-1">Registrar usuario</h1>
      </div>

      <div className="px-4 pt-4 space-y-4">
        <div className="theme-surface border border-white/10 rounded-2xl p-4 space-y-2">
          {serverError && <p className="text-sm text-red-300 font-semibold">{serverError}</p>}
          <div>
            <input
              className={`theme-soft border rounded-lg px-3 py-2 text-sm w-full ${fieldErrors.name ? 'border-red-400/70' : 'border-white/10'}`}
              placeholder="Nombre"
              value={form.name}
              onChange={(e) => updateForm('name', e.target.value)}
            />
            {fieldErrors.name && <p className="mt-1 text-xs text-red-300">{fieldErrors.name}</p>}
          </div>
          <div>
            <input
              className={`theme-soft border rounded-lg px-3 py-2 text-sm w-full ${fieldErrors.lastName ? 'border-red-400/70' : 'border-white/10'}`}
              placeholder="Apellido"
              value={form.lastName}
              onChange={(e) => updateForm('lastName', e.target.value)}
            />
            {fieldErrors.lastName && <p className="mt-1 text-xs text-red-300">{fieldErrors.lastName}</p>}
          </div>
          <div>
            <input
              className={`theme-soft border rounded-lg px-3 py-2 text-sm w-full ${fieldErrors.email ? 'border-red-400/70' : 'border-white/10'}`}
              placeholder="Correo"
              value={form.email}
              onChange={(e) => updateForm('email', e.target.value)}
            />
            {fieldErrors.email && <p className="mt-1 text-xs text-red-300">{fieldErrors.email}</p>}
          </div>
          <div>
            <input
              className={`theme-soft border rounded-lg px-3 py-2 text-sm w-full ${fieldErrors.cedula ? 'border-red-400/70' : 'border-white/10'}`}
              placeholder="Cédula"
              value={form.cedula}
              onChange={(e) => updateForm('cedula', e.target.value.replace(/\D/g, '').slice(0, 12))}
            />
            {fieldErrors.cedula && <p className="mt-1 text-xs text-red-300">{fieldErrors.cedula}</p>}
          </div>
          <div>
            <input
              className={`theme-soft border rounded-lg px-3 py-2 text-sm w-full ${fieldErrors.username ? 'border-red-400/70' : 'border-white/10'}`}
              placeholder="Username opcional"
              value={form.username}
              onChange={(e) => updateForm('username', e.target.value)}
            />
            {fieldErrors.username && <p className="mt-1 text-xs text-red-300">{fieldErrors.username}</p>}
          </div>
          <div>
            <select
              className={`theme-soft border rounded-lg px-3 py-2 text-sm w-full ${fieldErrors.requestedRole ? 'border-red-400/70' : 'border-white/10'}`}
              value={form.requestedRole}
              onChange={(e) => updateForm('requestedRole', e.target.value)}
            >
              <option value="INSTRUCTOR">Instructor</option>
              <option value="DJ">DJ</option>
              {canAssignAdminRole && <option value="ADMINISTRADOR">Administrador</option>}
            </select>
            {fieldErrors.requestedRole && <p className="mt-1 text-xs text-red-300">{fieldErrors.requestedRole}</p>}
          </div>
          <p className="text-xs theme-text-muted pt-1">
            Instructor/DJ quedan bloqueados hasta registrar el primer pago. Al registrar ese pago se envía la clave temporal.
          </p>
          <button
            onClick={() => void handleSubmit()}
            disabled={submitting}
            className="w-full btn-base btn-primary py-3 rounded-xl disabled:opacity-60 mt-2"
          >
            {submitting ? 'Creando...' : 'Crear usuario'}
          </button>
        </div>
      </div>
    </div>
  )
}
