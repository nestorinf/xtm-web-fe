import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { getApiUrl } from '../config'
import Avatar from '../components/Avatar'
import { Skeleton } from '../components/Skeleton'
import { AVATAR_ACCEPT_ATTR, avatarValidationMessage, validateAvatarFile } from '../utils/imageFile'

const Icon = ({ name, className = '' }: { name: string; className?: string }) => (
  <span className={`material-icons ${className}`}>{name}</span>
)

const InstagramIcon = ({ className = '' }: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} xmlns="http://www.w3.org/2000/svg">
    <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" stroke="white" strokeWidth="2" />
    <circle cx="12" cy="12" r="4.8" stroke="white" strokeWidth="2" />
    <circle cx="17.6" cy="6.4" r="1.3" fill="white" />
  </svg>
)

const resolveAssetUrl = (value: unknown) => {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw) || raw.startsWith('data:') || raw.startsWith('blob:')) return raw
  return getApiUrl(raw)
}

const ROLE_LABELS: Record<string, string> = {
  ROOT: 'Root',
  ADMINISTRADOR: 'Administrador',
  INSTRUCTOR: 'Instructor',
  DJ: 'DJ',
}

type SocialKey = 'instagram' | 'facebook' | 'tiktok'

const isSocialKey = (value: string): value is SocialKey =>
  value === 'instagram' || value === 'facebook' || value === 'tiktok'

// Combina las filas de redes sociales recibidas del backend sobre el estado
// previo, respetando el mismo criterio de whitelist de redes soportadas.
const mergeSocialRows = (
  prev: Record<SocialKey, string>,
  rows: { redSocial: string; username: string }[],
): Record<SocialKey, string> => {
  const next = { ...prev }
  rows.forEach((row) => {
    if (isSocialKey(row.redSocial)) {
      next[row.redSocial] = row.username
    }
  })
  return next
}

const SOCIAL_NETWORKS: { key: SocialKey; label: string; icon: string; color: string }[] = [
  { key: 'instagram', label: 'Instagram', icon: 'instagram', color: 'radial-gradient(circle at 30% 110%, #fdf497 0%, #fdf497 5%, #fd5949 45%, #d6249f 60%, #285aeb 90%)' },
  { key: 'facebook', label: 'Facebook', icon: 'f', color: '#1877F2' },
  { key: 'tiktok', label: 'TikTok', icon: 'music_note', color: '#111111' },
]

const PHONE_PREFIXES = ['0424', '0412', '0422', '0414', '0416', '0426']

export default function Profile() {
  const navigate = useNavigate()
  const authUser = useAuthStore((s) => s.user)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canEditProfile = hasPermission('user_edit_profile')
  const canChangePassword = hasPermission('user_change_password')
  const updateUsername = useAuthStore((s) => s.updateUsername)
  const uploadAvatar = useAuthStore((s) => s.uploadAvatar)
  const fetchPhone = useAuthStore((s) => s.fetchPhone)
  const updatePhoneAction = useAuthStore((s) => s.updatePhone)
  const fetchSocialNetworks = useAuthStore((s) => s.fetchSocialNetworks)
  const updateSocialNetworkAction = useAuthStore((s) => s.updateSocialNetwork)
  const initialUsername = (authUser?.username || '').toLowerCase()
  const [username, setUsername] = useState(initialUsername)
  const [savingUsername, setSavingUsername] = useState(false)
  const [uploadingAvatar, setUploadingAvatar] = useState(false)
  const [toast, setToast] = useState('')
  const [socials, setSocials] = useState<Record<SocialKey, string>>({ instagram: '', facebook: '', tiktok: '' })
  const [editingSocial, setEditingSocial] = useState<SocialKey | null>(null)
  const [socialDraft, setSocialDraft] = useState('')
  const [phone, setPhone] = useState<{ prefix: string; number: string }>({ prefix: '', number: '' })
  const [editingPhone, setEditingPhone] = useState(false)
  const [phonePrefixDraft, setPhonePrefixDraft] = useState(PHONE_PREFIXES[0])
  const [phoneNumberDraft, setPhoneNumberDraft] = useState('')
  const [savingSocial, setSavingSocial] = useState(false)
  const [savingPhone, setSavingPhone] = useState(false)
  const [socialsLoading, setSocialsLoading] = useState(true)
  const [phoneLoading, setPhoneLoading] = useState(true)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const label = authUser?.username || `${authUser?.name || ''} ${authUser?.lastName || ''}`.trim() || '?'
  const avatarUrl = resolveAssetUrl(authUser?.avatarUrl)
  const usernameChanged = username.trim() !== initialUsername

  const showToast = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2200)
  }

  useEffect(() => {
    let active = true
    fetchPhone()
      .then((full) => {
        if (!active || !full) return
        setPhone({ prefix: full.slice(0, 4), number: full.slice(4) })
      })
      .finally(() => {
        if (active) setPhoneLoading(false)
      })
    fetchSocialNetworks()
      .then((rows) => {
        if (!active) return
        setSocials((prev) => mergeSocialRows(prev, rows))
      })
      .finally(() => {
        if (active) setSocialsLoading(false)
      })
    return () => {
      active = false
    }
  }, [fetchPhone, fetchSocialNetworks])

  const handleAvatarPick = async (file: File | null) => {
    if (!file || !canEditProfile) return
    const validationError = validateAvatarFile(file)
    if (validationError) {
      showToast(avatarValidationMessage(validationError))
      return
    }
    setUploadingAvatar(true)
    try {
      await uploadAvatar(file)
      showToast('Avatar actualizado')
    } catch (e: any) {
      showToast(e?.message || 'No se pudo subir el avatar')
    } finally {
      setUploadingAvatar(false)
    }
  }

  const handleSaveUsername = async () => {
    const normalized = username.trim().toLowerCase()
    if (!normalized) {
      showToast('Usuario requerido')
      return
    }
    setSavingUsername(true)
    try {
      await updateUsername(normalized)
      showToast('Perfil actualizado')
    } catch (e: any) {
      showToast(e?.message || 'No se pudo actualizar el usuario')
    } finally {
      setSavingUsername(false)
    }
  }

  const handleCancelUsername = () => {
    setUsername(initialUsername)
  }

  const startEditSocial = (key: SocialKey) => {
    setSocialDraft(socials[key])
    setEditingSocial(key)
  }

  const cancelEditSocial = () => setEditingSocial(null)

  const saveSocial = async (key: SocialKey) => {
    const normalized = socialDraft.trim().toLowerCase().replace(/[^a-z0-9_.]/g, '')
    setSavingSocial(true)
    try {
      await updateSocialNetworkAction(key, normalized)
      setSocials((prev) => ({ ...prev, [key]: normalized }))
      setEditingSocial(null)
      showToast(normalized ? 'Red social actualizada' : 'Red social eliminada')
    } catch (e: any) {
      showToast(e?.message || 'No se pudo actualizar la red social')
    } finally {
      setSavingSocial(false)
    }
  }

  const startEditPhone = () => {
    setPhonePrefixDraft(phone.prefix || PHONE_PREFIXES[0])
    setPhoneNumberDraft(phone.number)
    setEditingPhone(true)
  }

  const cancelEditPhone = () => setEditingPhone(false)

  const savePhone = async () => {
    if (phoneNumberDraft.length !== 7) {
      showToast('Ingresa los 7 dígitos')
      return
    }
    setSavingPhone(true)
    try {
      await updatePhoneAction(phonePrefixDraft + phoneNumberDraft)
      setPhone({ prefix: phonePrefixDraft, number: phoneNumberDraft })
      setEditingPhone(false)
      showToast('Teléfono actualizado')
    } catch (e: any) {
      showToast(e?.message || 'No se pudo actualizar el teléfono')
    } finally {
      setSavingPhone(false)
    }
  }

  return (
    <div className="theme-app-bg min-h-screen pb-28">
      <div className="sticky top-0 liquid-glass z-10 px-4 pt-3 pb-3 flex items-center gap-2">
        <button onClick={() => navigate(-1)} className="w-9 h-9 rounded-full theme-soft theme-pressable flex items-center justify-center shrink-0" aria-label="Volver">
          <Icon name="arrow_back" />
        </button>
        <h1 className="text-lg font-bold truncate flex-1">Mi perfil</h1>
      </div>

      <div className="px-4 pt-4 flex items-center gap-4">
        <button
          onClick={() => canEditProfile && fileInputRef.current?.click()}
          disabled={uploadingAvatar || !canEditProfile}
          className="relative w-20 h-20 shrink-0"
          aria-label="Cambiar avatar"
        >
          <Avatar src={avatarUrl} label={label} size={80} uploading={uploadingAvatar} />
          {!uploadingAvatar && canEditProfile && (
            <span className="absolute bottom-0 right-0 w-7 h-7 rounded-full bg-xtreme-green text-black flex items-center justify-center border-2 border-black/40">
              <Icon name="photo_camera" className="text-[14px]" />
            </span>
          )}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept={AVATAR_ACCEPT_ATTR}
          className="hidden"
          onChange={(e) => void handleAvatarPick(e.target.files?.[0] || null)}
        />
        <div className="min-w-0">
          <p className="text-xl font-black truncate">
            {authUser?.name} {authUser?.lastName}
          </p>
          {authUser?.username && <p className="text-sm theme-text-muted truncate">@{authUser.username}</p>}
        </div>
      </div>

      <div className="px-4 mt-8">
        <h2 className="text-xs font-bold uppercase tracking-wider theme-text-muted mb-3">Cuenta</h2>
        <div className="rounded-2xl theme-surface border border-white/10 p-4">
          <label className="text-xs theme-text-muted font-semibold uppercase tracking-wider">Usuario</label>
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24))}
            placeholder="usuario"
            disabled={savingUsername || !canEditProfile}
            className="w-full mt-1 theme-surface border rounded-lg px-4 py-3 outline-none disabled:opacity-60"
          />
          <div
            className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
              usernameChanged && canEditProfile ? 'grid-rows-[1fr] opacity-100 mt-3' : 'grid-rows-[0fr] opacity-0'
            }`}
          >
            <div className="overflow-hidden">
              <div className="flex items-center gap-2">
                <button
                  onClick={handleCancelUsername}
                  disabled={savingUsername}
                  className="flex-1 h-11 rounded-xl theme-soft flex items-center justify-center gap-2 text-sm font-bold text-gray-300 disabled:opacity-60 active:scale-[0.98] transition-transform"
                >
                  <Icon name="close" className="text-[18px]" />
                  Cancelar
                </button>
                <button
                  onClick={() => void handleSaveUsername()}
                  disabled={savingUsername}
                  className="flex-1 h-11 rounded-xl bg-xtreme-green text-black flex items-center justify-center gap-2 text-sm font-bold disabled:opacity-60 active:scale-[0.98] transition-transform"
                >
                  {savingUsername ? (
                    <Icon name="autorenew" className="text-[18px] animate-spin" />
                  ) : (
                    <Icon name="check" className="text-[18px]" />
                  )}
                  {savingUsername ? 'Guardando...' : 'Guardar'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="px-4 mt-6">
        <h2 className="text-xs font-bold uppercase tracking-wider theme-text-muted mb-2">Redes sociales</h2>
        <div className="space-y-1.5">
          {socialsLoading ? (
            SOCIAL_NETWORKS.map((network) => (
              <div key={network.key} className="rounded-xl theme-surface border border-white/10 p-2.5 flex items-center gap-2.5">
                <Skeleton className="w-8 h-8 rounded-full shrink-0" />
                <div className="flex-1 min-w-0 space-y-1.5">
                  <Skeleton className="h-3" style={{ width: '40%' }} />
                  <Skeleton className="h-2.5" style={{ width: '25%' }} />
                </div>
              </div>
            ))
          ) : SOCIAL_NETWORKS.map((network) => {
            const value = socials[network.key]
            const isEditing = editingSocial === network.key
            return (
              <div key={network.key} className="rounded-xl theme-surface border border-white/10 overflow-hidden">
                <button
                  type="button"
                  onClick={() => canEditProfile && (isEditing ? cancelEditSocial() : startEditSocial(network.key))}
                  disabled={!canEditProfile}
                  className="w-full flex items-center gap-2.5 p-2.5 text-left disabled:opacity-70"
                >
                  <span
                    className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
                    style={{ background: network.color }}
                  >
                    {network.icon === 'f' ? (
                      <span className="text-white font-black text-sm">f</span>
                    ) : network.icon === 'instagram' ? (
                      <InstagramIcon className="w-4 h-4" />
                    ) : (
                      <Icon name={network.icon} className="text-white text-[16px]" />
                    )}
                  </span>
                  <span className="flex-1 min-w-0">
                    <p className="text-sm font-semibold leading-tight">{network.label}</p>
                    {value ? (
                      <p className="text-xs theme-text-muted truncate">@{value}</p>
                    ) : (
                      <p className="text-xs theme-text-muted">No agregado</p>
                    )}
                  </span>
                  <Icon name={isEditing ? 'expand_less' : 'expand_more'} className="theme-text-muted text-[18px]" />
                </button>
                <div
                  className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                    isEditing ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                  }`}
                >
                  <div className="overflow-hidden">
                    <div className="flex items-center gap-2 px-2.5 pb-2.5">
                      <div className="relative flex-1">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 theme-text-muted text-sm">@</span>
                        <input
                          value={socialDraft}
                          onChange={(e) => setSocialDraft(e.target.value)}
                          placeholder="usuario"
                          autoFocus={isEditing}
                          className="w-full theme-surface border rounded-lg pl-7 pr-3 py-2 text-sm outline-none"
                        />
                      </div>
                      <button
                        onClick={cancelEditSocial}
                        className="w-8 h-8 rounded-xl theme-soft flex items-center justify-center shrink-0 active:scale-[0.98] transition-transform"
                        aria-label="Cancelar"
                      >
                        <Icon name="close" className="text-[16px]" />
                      </button>
                      <button
                        onClick={() => void saveSocial(network.key)}
                        disabled={savingSocial}
                        className="w-8 h-8 rounded-xl bg-xtreme-green text-black flex items-center justify-center shrink-0 active:scale-[0.98] transition-transform disabled:opacity-60"
                        aria-label="Guardar"
                      >
                        <Icon name={savingSocial ? 'autorenew' : 'check'} className={`text-[16px] ${savingSocial ? 'animate-spin' : ''}`} />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {canChangePassword && (
        <div className="px-4 mt-6">
          <h2 className="text-xs font-bold uppercase tracking-wider theme-text-muted mb-3">Seguridad</h2>
          <button
            onClick={() => navigate('/account/change-password')}
            className="w-full flex items-center justify-between rounded-2xl theme-surface border border-white/10 p-4 theme-pressable"
          >
            <span className="flex items-center gap-3 text-sm font-semibold">
              <Icon name="lock_reset" className="text-xtreme-green text-[20px]" />
              Cambiar contraseña
            </span>
            <Icon name="chevron_right" className="theme-text-muted" />
          </button>
        </div>
      )}

      <div className="px-4 mt-6">
        <h2 className="text-xs font-bold uppercase tracking-wider theme-text-muted mb-3">Información</h2>
        <div className="rounded-2xl theme-surface border border-white/10 divide-y divide-white/10">
          <div className="flex items-center gap-3 p-4">
            <Icon name="mail" className="theme-text-muted text-[18px] shrink-0" />
            <span className="text-sm theme-text-muted flex-1">Correo</span>
            <span className="text-sm font-semibold truncate ml-3">{authUser?.email}</span>
          </div>

          <div>
            {phoneLoading ? (
              <div className="flex items-center gap-3 p-4">
                <Icon name="call" className="theme-text-muted text-[18px] shrink-0" />
                <span className="text-sm theme-text-muted flex-1">Teléfono</span>
                <Skeleton className="h-3 w-24" />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => canEditProfile && (editingPhone ? cancelEditPhone() : startEditPhone())}
                disabled={!canEditProfile}
                className="w-full flex items-center gap-3 p-4 text-left disabled:opacity-70"
              >
                <Icon name="call" className="theme-text-muted text-[18px] shrink-0" />
                <span className="text-sm theme-text-muted flex-1">Teléfono</span>
                {phone.number ? (
                  <span className="text-sm font-semibold truncate ml-3">{phone.prefix}-{phone.number}</span>
                ) : (
                  <span className="text-sm theme-text-muted ml-3">No agregado</span>
                )}
                <Icon name={editingPhone ? 'expand_less' : 'expand_more'} className="theme-text-muted text-[18px] shrink-0" />
              </button>
            )}
            <div
              className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                editingPhone ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
              }`}
            >
              <div className="overflow-hidden">
                <div className="flex items-center gap-2 px-4 pb-4">
                  <select
                    value={phonePrefixDraft}
                    onChange={(e) => setPhonePrefixDraft(e.target.value)}
                    className="theme-surface border rounded-lg px-2.5 py-2 text-sm outline-none shrink-0"
                  >
                    {PHONE_PREFIXES.map((prefix) => (
                      <option key={prefix} value={prefix}>{prefix}</option>
                    ))}
                  </select>
                  <input
                    value={phoneNumberDraft}
                    onChange={(e) => setPhoneNumberDraft(e.target.value.replace(/\D/g, '').slice(0, 7))}
                    placeholder="1234567"
                    inputMode="numeric"
                    maxLength={7}
                    autoFocus={editingPhone}
                    className="flex-1 min-w-0 theme-surface border rounded-lg px-3 py-2 text-sm outline-none"
                  />
                  <button
                    onClick={cancelEditPhone}
                    className="w-8 h-8 rounded-xl theme-soft flex items-center justify-center shrink-0 active:scale-[0.98] transition-transform"
                    aria-label="Cancelar"
                  >
                    <Icon name="close" className="text-[16px]" />
                  </button>
                  <button
                    onClick={() => void savePhone()}
                    disabled={savingPhone}
                    className="w-8 h-8 rounded-xl bg-xtreme-green text-black flex items-center justify-center shrink-0 active:scale-[0.98] transition-transform disabled:opacity-60"
                    aria-label="Guardar"
                  >
                    <Icon name={savingPhone ? 'autorenew' : 'check'} className={`text-[16px] ${savingPhone ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 p-4">
            <Icon name="badge" className="theme-text-muted text-[18px] shrink-0" />
            <span className="text-sm theme-text-muted flex-1">Rol</span>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold">{ROLE_LABELS[authUser?.role || ''] || 'Sin rol'}</span>
              {authUser?.permissions?.includes('dj_master_access') && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-purple-500/15 text-purple-300">DJ Master</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {toast && (
        <div className="fixed bottom-36 left-1/2 -translate-x-1/2 theme-soft theme-text-primary text-sm font-semibold px-5 py-2.5 rounded-full shadow-xl z-[230] fade-in-up">
          {toast}
        </div>
      )}
    </div>
  )
}
