import { useState } from 'react'
import { Navigate, useNavigate, useLocation } from 'react-router-dom'
import { useAuthStore } from '../stores/authStore'
import { useLibraryStore } from '../stores/libraryStore'

type LocationState = { email?: string; password?: string }

export default function Terms() {
  const navigate = useNavigate()
  const location = useLocation()
  const { email, password } = (location.state as LocationState) || {}
  const [termsChecked, setTermsChecked] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const acceptTerms = useAuthStore(s => s.acceptTerms)
  const login = useAuthStore(s => s.login)
  const fetchLibrary = useLibraryStore(s => s.fetchLibrary)

  // Se llega acá solo desde el formulario de login, con las credenciales en
  // memoria (router state, nunca persistidas). Sin eso no hay nada que
  // validar — de vuelta al login.
  if (!email || !password) {
    return <Navigate to="/login" replace />
  }

  const handleAccept = async () => {
    if (!termsChecked) return
    setLoading(true)
    setError('')
    try {
      await acceptTerms(email, password)
      // Recién ahora se llama al login real — emite el token.
      const result = await login(email, password)
      if ('sessionConflict' in result) {
        navigate('/login', { state: { email, password, sessionConflict: result.deviceInfo } })
        return
      }
      if ('mfaRequired' in result) {
        navigate('/login', {
          state: { email, password, mfaChallenge: { id: result.challengeId, expiresAt: result.expiresAt } },
        })
        return
      }
      if ('termsRequired' in result) {
        setError('No se pudo confirmar la aceptación. Intenta de nuevo.')
        return
      }
      await fetchLibrary()
      if (result.mustChangePassword) navigate('/change-password')
      else navigate('/')
    } catch (err: any) {
      setError(err.message)
      setLoading(false)
    }
  }

  const handleReject = () => {
    navigate('/login', { replace: true })
  }

  if (loading) {
    return (
      <div className="min-h-screen theme-app-bg flex flex-col items-center justify-center px-6 relative overflow-hidden">
        <div className="absolute inset-0 theme-auth-overlay" />
        <div className="relative z-10 flex flex-col items-center gap-5">
          <img
            src="/logo-transparent.png"
            alt="XTM"
            className="w-24 h-24 object-contain animate-pulse"
            style={{ filter: 'drop-shadow(0 0 20px rgba(158,254,60,0.32)) drop-shadow(0 0 34px rgba(0,0,232,0.28))' }}
          />
          <div className="w-6 h-6 border-2 border-xtreme-green border-t-transparent rounded-full animate-spin" />
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen theme-app-bg flex flex-col items-center justify-center px-6 relative overflow-hidden">
      <div className="absolute inset-0 theme-auth-overlay" />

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

      <div className="w-full max-w-sm rounded-3xl p-7 relative z-10 fade-in-up liquid-glass-strong">
        <h2 className="text-xl font-bold mb-6">Términos y Condiciones</h2>

        <div className="space-y-4">
          <p className="text-sm theme-text-muted">
            Antes de continuar, lee y acepta los Términos y Condiciones de uso de XTM.
          </p>
          <div className="rounded-xl theme-surface border border-white/10 p-4 max-h-64 overflow-y-auto text-sm theme-text-secondary space-y-3">
            <h2>TÉRMINOS Y CONDICIONES DE USO DE LA APLICACIÓN XB-MUSIC</h2>

            <p>El presente documento constituye un contrato legal y vinculante entre el usuario (en lo adelante, <strong>"Instructor Certificado"</strong>) y la sociedad mercantil XTM (propietaria exclusiva de la marca y del Sistema de Entrenamiento <strong>XTREME BIKE</strong>).</p>

            <p>Estos términos rigen el acceso y uso de la plataforma digital <strong>XB-MUSIC</strong>, diseñada exclusivamente para la reproducción, gestión y sincronización de contenidos musicales estructurados para impartir clases de Xtreme Bike.</p>

            <p>Al registrarse y utilizar el Servicio XB-MUSIC, el usuario declara que ha leído, comprendido y acepta sin reservas la totalidad de estas cláusulas. Si no está de acuerdo, debe abstenerse de usar el servicio o acceder a sus contenidos.</p>

            <ol>
              <li><strong>Exclusividad:</strong> Esta herramienta es un canal digital exclusivo para Instructores Certificados y Activos de la red institucional de XTREME BIKE. El acceso es estrictamente personal, confidencial e intransferible. La infraestructura de software, el hosting y el soporte tecnológico de vanguardia son provistos en el backend por nuestro proveedor tecnológico.</li>

              <li><strong>Requisitos de Edad y Capacidad:</strong> Para utilizar el servicio, el usuario debe tener 18 años o más y poseer plena capacidad legal para contratar en la República Bolivariana de Venezuela.</li>

              <li><strong>Acceso Restringido:</strong> El uso de esta aplicación está restringido exclusivamente a Instructores Certificados y Activos de la red institucional de XTREME BIKE. La falsificación de credenciales o el uso de la app por personal no calificado dará lugar al cierre inmediato de la cuenta sin derecho a reembolso. Xtreme Bike se reserva el derecho absoluto de admisión y exclusión, pudiendo denegar el acceso o revocar cuentas de forma discrecional.</li>

              <li><strong>Licencia de Uso:</strong> Las aplicaciones y el contenido se otorgan bajo una licencia de uso personal, temporal, revocable, no exclusiva e intransferible. Queda estrictamente prohibido descargar, extraer, copiar, desencriptar, ripear, alojar los archivos musicales en carpetas abiertas, o redistribuir el contenido bajo cualquier modalidad comercial.</li>

              <li><strong>Cuentas Monousuario:</strong> Las cuentas son monousuario. Compartir o vender las credenciales a terceros, así como la detección de accesos simultáneos desde IPs distintas, generará el bloqueo inmediato y permanente de la cuenta.</li>

              <li><strong>Derechos de Ejecución Pública:</strong> El Instructor reconoce expresamente que el pago de la suscripción únicamente cubre el derecho técnico de uso del reproductor web, y no incluye, otorga ni tramita licencias de "Ejecución Pública" o "Comunicación Pública" de la música. Es responsabilidad exclusiva del Instructor o del establecimiento donde se dicten las clases gestionar y pagar los aranceles correspondientes ante las entidades de gestión colectiva locales, tales como SACVEN y AVINPRO.</li>

              <li><strong>Suscripciones y Cancelaciones:</strong> Las suscripciones se renuevan mensualmente. Las solicitudes de cancelación se procesarán al finalizar el ciclo vigente, sin reembolsos por periodos parciales no utilizados.</li>

              <li><strong>Limitación de Responsabilidad:</strong> Xtreme Bike no asume responsabilidad ni reembolsos por fallas de conectividad de Internet, caídas de servidores, mantenimiento técnico o eventos de fuerza mayor. El catálogo de audio puede ser modificado, sustituido o eliminado en cualquier momento sin generar derecho a indemnización.</li>

              <li><strong>Indemnidad:</strong> El Instructor asume el uso de la herramienta bajo su propio riesgo y cuenta, obligándose a mantener de forma permanente indemne a Xtreme Bike ante cualquier reclamación de terceros derivada del uso de la plataforma en sus sesiones de entrenamiento.</li>

              <li><strong>Jurisdicción y Domicilio:</strong> Para la interpretación y ejecución de este contrato, las partes eligen como domicilio único, exclusivo y excluyente a la ciudad de Caracas, República Bolivariana de Venezuela, sometiéndose de forma expresa a sus tribunales y renunciando a cualquier otro fuero.</li>
            </ol>
          </div>
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input
              type="checkbox"
              checked={termsChecked}
              onChange={e => setTermsChecked(e.target.checked)}
              className="mt-0.5 shrink-0"
            />
            <span>He leído y acepto los Términos y Condiciones.</span>
          </label>
          {error && <p className="text-red-400 text-sm">{error}</p>}
          <button
            type="button"
            onClick={handleAccept}
            disabled={!termsChecked}
            className="w-full btn-base btn-primary py-3.5 rounded-xl flex items-center justify-center space-x-2 disabled:opacity-50 transition-opacity shadow-[0_10px_20px_rgba(158,254,60,0.28)]"
          >
            <span>Aceptar y continuar</span>
          </button>
          <button
            type="button"
            onClick={handleReject}
            className="w-full text-xs theme-text-muted hover:text-xtreme-green transition-colors"
          >
            Rechazar y volver al login
          </button>
        </div>
      </div>
    </div>
  )
}
