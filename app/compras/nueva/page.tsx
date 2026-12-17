'use client'

import { useState, useRef, useEffect } from 'react'
import { useForm, useFieldArray, Controller, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import Link from 'next/link'

const itemSchema = z.object({
  codigo:              z.string(),
  descripcion:         z.string().min(1, 'Requerido'),
  unidad:              z.string().min(1, 'Requerido'),
  cantidad:            z.string().min(1, 'Requerido'),
  precio_unitario:     z.string(),
  proveedor_sugerido:  z.string(),
  fecha_requerida:     z.string().optional(),
})

const formSchema = z.object({
  solicitante_nombre: z.string().min(2, 'Requerido'),
  solicitante_email: z.string().email('Email inválido'),
  // Spec: SC-002 — el área se identifica por id, no por texto libre.
  area_id: z.string().min(1, 'Selecciona un área'),
  // Spec: SC-002 CA-04/CA-05 — aprobador alternativo opcional, solo
  // relevante si el área tiene alternativos activos configurados.
  aprobador_elegido_id: z.string().optional(),
  prioridad: z.enum(['excepcional', 'alta', 'media', 'baja']),
  tipo_compra: z.enum(['producto', 'servicio', 'alquiler', 'importacion', 'consumible']),
  centro_costo: z.enum(['costo', 'gasto', 'activo', 'inventario']),
  descripcion_general: z.string().min(10, 'Mínimo 10 caracteres'),
  items: z.array(itemSchema).min(1, 'Agrega al menos un ítem'),
  // Spec CA-03 / CA-05: campos de regularización
  es_regularizacion:                      z.boolean(),
  fecha_provision:                        z.string().optional(),
  proveedor_regularizacion_nombre:        z.string().optional(),
  proveedor_regularizacion_identificacion: z.string().optional(),
}).superRefine((data, ctx) => {
  // Spec RN-03: campos obligatorios cuando es regularización
  if (data.es_regularizacion) {
    if (!data.fecha_provision) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Requerido en regularización', path: ['fecha_provision'] })
    }
    if (!data.proveedor_regularizacion_nombre) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Requerido en regularización', path: ['proveedor_regularizacion_nombre'] })
    }
  }
})

type FormData = z.infer<typeof formSchema>

type ItemPayload = {
  codigo: string
  descripcion: string
  unidad: string
  cantidad: number
  precio_unitario: number
  fecha_requerida?: string
  proveedor_sugerido?: string
}

type EstadoEnvio = 'idle' | 'enviando' | 'exitoso' | 'error'

type InvItem = {
  id: string
  codigo: string
  descripcion: string
  costo_unitario: number
  saldo_existencias: number
  categoria: string
}

type InventarioSearchProps = {
  value: string
  onChange: (val: string) => void
  onSelect: (item: InvItem) => void
}

function InventarioSearch({ value, onChange, onSelect }: InventarioSearchProps) {
  const [resultados, setResultados] = useState<InvItem[]>([])
  const [abierto, setAbierto] = useState(false)
  const [cargando, setCargando] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const wrapperRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setAbierto(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [])

  function handleInput(val: string) {
    onChange(val)
    if (timerRef.current) clearTimeout(timerRef.current)
    if (val.length < 2) { setResultados([]); setAbierto(false); return }
    timerRef.current = setTimeout(async () => {
      setCargando(true)
      try {
        const res = await fetch(`/api/compras/inventario/search-interno?q=${encodeURIComponent(val)}`)
        const data = await res.json()
        setResultados(data)
        setAbierto(true)
      } finally {
        setCargando(false)
      }
    }, 300)
  }

  function handleSelect(item: InvItem) {
    onSelect(item)
    setAbierto(false)
    setResultados([])
  }

  return (
    <div ref={wrapperRef} className="relative">
      <Input
        value={value}
        onChange={e => handleInput(e.target.value)}
        onFocus={() => (resultados.length > 0 || value.length >= 2) && setAbierto(true)}
        placeholder="Busca por descripción o código AL-I..."
        className="mt-1 h-8 text-sm"
      />
      {cargando && (
        <span className="absolute right-2 top-2.5 text-xs text-slate-400">buscando...</span>
      )}
      {abierto && (
        <ul className="absolute z-50 mt-1 w-full bg-white border border-slate-200 rounded-md shadow-lg max-h-56 overflow-y-auto text-sm">
          {resultados.length === 0 && !cargando && (
            <li className="px-3 py-2 text-slate-400 text-xs italic">Sin coincidencias en inventario</li>
          )}
          {resultados.map(item => (
            <li
              key={item.id}
              onMouseDown={() => handleSelect(item)}
              className="px-3 py-2 hover:bg-blue-50 cursor-pointer border-b last:border-0 flex items-center justify-between"
            >
              <div>
                <span className="font-mono text-xs text-slate-400 mr-2">{item.codigo}</span>
                <span className="text-slate-800">{item.descripcion}</span>
              </div>
              <div className="flex gap-2 shrink-0 ml-2">
                <span className="text-xs text-green-600">Stock: {Number(item.saldo_existencias ?? 0).toFixed(0)}</span>
                {item.costo_unitario > 0 && (
                  <span className="text-xs text-blue-600">${Number(item.costo_unitario).toFixed(2)}</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function TotalEstimado({ control, puedeVer }: { control: ReturnType<typeof useForm<FormData>>['control']; puedeVer: boolean }) {
  const items = useWatch({ control, name: 'items' })
  const total = (items ?? []).reduce(
    (acc, item) => acc + (parseFloat(item.cantidad) || 0) * (parseFloat(item.precio_unitario) || 0),
    0
  )
  if (!puedeVer) return null
  return (
    <div className="flex justify-end pt-2 border-t">
      <div className="text-right">
        <span className="text-sm text-slate-500">Total Estimado:</span>
        <span className="ml-3 text-lg font-bold text-blue-700">${total.toFixed(2)}</span>
      </div>
    </div>
  )
}

type ProveedorCatalogo = { id: string; nombre: string; ruc: string | null }
type AreaCatalogo = { id: string; nombre: string }
type AlternativoCoordinador = { id: string; nombre: string; email: string; activo: boolean }

export default function NuevaNotaPedido() {
  const [estado, setEstado]           = useState<EstadoEnvio>('idle')
  const [numeroNP, setNumeroNP]       = useState('')
  const [errorMsg, setErrorMsg]       = useState('')
  // Spec: HU-009 CA-01/CA-13 — distingue el mensaje de éxito según la acción realizada
  const [accionRealizada, setAccionRealizada] = useState<'borrador' | 'enviar'>('enviar')
  const [areas, setAreas]             = useState<AreaCatalogo[]>([])
  const [unidades, setUnidades]       = useState<string[]>(['EA'])
  const [puedeVerPrecio, setPuedeVerPrecio] = useState(false)
  // Spec CA-03/CA-04: estado de regularización
  const [esRegularizacion, setEsRegularizacion] = useState(false)
  const [modoProveedor, setModoProveedor]       = useState<'existente' | 'libre'>('existente')
  const [proveedoresCatalogo, setProveedoresCatalogo] = useState<ProveedorCatalogo[]>([])
  // Spec: SC-002 CA-04 — alternativos activos del área elegida (vacío = no se
  // muestra el selector de aprobador, comportamiento idéntico al actual).
  const [alternativos, setAlternativos] = useState<AlternativoCoordinador[]>([])
  // Spec: coordinador natural del área — se ofrece como opción explícita
  // "Área propia" cuando hay alternativos (en vez del genérico "Automático").
  const [coordinadorDefault, setCoordinadorDefault] = useState<{ id: string; nombre: string } | null>(null)
  // area_id del perfil, pendiente de aplicar al <select> una vez que `areas`
  // ya tenga sus <option> reales en el DOM (ver useEffect de precarga abajo).
  const [areaIdPerfilPendiente, setAreaIdPerfilPendiente] = useState<string | null>(null)

  const {
    register,
    control,
    handleSubmit,
    reset,
    setValue,
    formState: { errors },
  } = useForm<FormData>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      prioridad:        'media',
      tipo_compra:      'producto',
      centro_costo:     'costo',
      es_regularizacion: false,
      items: [{ codigo: '', descripcion: '', unidad: 'EA', cantidad: '1', precio_unitario: '0', proveedor_sugerido: '', fecha_requerida: '' }],
    },
  })

  useEffect(() => {
    // Cada catálogo se carga de forma independiente (Promise.allSettled, no
    // Promise.all): un fallo transitorio de red en UNO solo de los 4 fetches
    // (ej. timeout en /proveedores por una red lenta) ya no debe impedir que
    // los otros 3 se apliquen — con Promise.all, cualquier rechazo tumbaba
    // los 4 de una vez y el combo de Área quedaba completamente vacío, sin
    // ningún error visible al usuario (bug real reportado, Génesis Espín
    // Aguilar, TTHH, 2026-12-17 — el endpoint de áreas en sí respondía bien).
    async function loadAreas() {
      try {
        const res = await fetch('/api/compras/areas')
        if (res.ok) setAreas(await res.json())
      } catch (err) {
        console.error('Error cargando áreas:', err)
      }
    }
    async function loadUnidades() {
      try {
        const res = await fetch('/api/compras/unidades')
        if (res.ok) setUnidades(await res.json())
      } catch (err) {
        console.error('Error cargando unidades:', err)
      }
    }
    async function loadPerfil() {
      try {
        const res = await fetch('/api/auth/perfil')
        if (res.ok) {
          const p = await res.json()
          setPuedeVerPrecio(['compras', 'admin', 'asistente_compras'].includes(p.rol ?? ''))
          // Spec: SC-002 CA-01 — precarga el área del perfil (sigue editable).
          // No se aplica setValue() aquí directo: en este punto `areas` puede
          // no haberse re-renderizado todavía en el DOM (setAreas de arriba es
          // un setState async), y un <select> ignora en silencio un value que
          // no coincide con ninguna <option> existente — el campo quedaba
          // vacío para siempre pese a tener el dato correcto en el perfil.
          // Se difiere a un useEffect que depende de `areas` ya poblado.
          if (p.area_id) setAreaIdPerfilPendiente(p.area_id)
        }
      } catch (err) {
        console.error('Error cargando perfil:', err)
      }
    }
    async function loadProveedores() {
      try {
        const res = await fetch('/api/compras/proveedores?activo=true&limit=200')
        if (res.ok) {
          const data = await res.json()
          setProveedoresCatalogo((data.proveedores ?? data ?? []).map((p: any) => ({ id: p.id, nombre: p.nombre, ruc: p.ruc ?? null })))
        }
      } catch (err) {
        console.error('Error cargando proveedores:', err)
      }
    }
    loadAreas()
    loadUnidades()
    loadPerfil()
    loadProveedores()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Aplica la precarga del área del perfil recién cuando `areas` ya tiene la
  // opción real en el DOM — evita el race condition de asignar el value de
  // un <select> antes de que exista la <option> correspondiente.
  useEffect(() => {
    if (!areaIdPerfilPendiente) return
    if (areas.some(a => a.id === areaIdPerfilPendiente)) {
      setValue('area_id', areaIdPerfilPendiente)
      setAreaIdPerfilPendiente(null)
    }
  }, [areas, areaIdPerfilPendiente, setValue])

  const { fields, append, remove } = useFieldArray({ control, name: 'items' })

  // Spec: SC-002 CA-04/CA-14 — al cambiar de área, recarga los alternativos
  // activos disponibles y resetea cualquier aprobador elegido previamente
  // (el override es siempre relativo al área actual — mismo criterio que
  // aplica el backend en calcularAprobadorAsignado()/RN-04).
  const areaIdSeleccionada = useWatch({ control, name: 'area_id' })
  useEffect(() => {
    setValue('aprobador_elegido_id', '')
    setCoordinadorDefault(null)
    if (!areaIdSeleccionada) { setAlternativos([]); return }
    let cancelado = false
    fetch(`/api/compras/areas/${areaIdSeleccionada}/alternativos`)
      .then(res => (res.ok ? res.json() : { default: null, alternativos: [] }))
      .then((data: { default: { id: string; nombre: string } | null; alternativos: { coordinadores_area: AlternativoCoordinador | null }[] }) => {
        if (cancelado) return
        const activos = (data.alternativos ?? [])
          .map(r => r.coordinadores_area)
          .filter((c): c is AlternativoCoordinador => !!c && c.activo)
        setAlternativos(activos)
        setCoordinadorDefault(data.default ?? null)
        // Spec: cuando el área tiene alternativo(s), el selector arranca en el
        // primer alternativo (no en "automático") — evita que quien crea la NP
        // deje pasar por defecto una aprobación que quizás no corresponde
        // (ej. autoaprobación si el creador es el propio coordinador del área).
        // "Área propia" queda disponible como elección explícita en el combo.
        if (activos.length > 0) setValue('aprobador_elegido_id', activos[0].id)
      })
      .catch(() => { setAlternativos([]); setCoordinadorDefault(null) })
    return () => { cancelado = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [areaIdSeleccionada])

  // Spec: separar validación de envío para insertar modal de confirmación
  const [modalConfirmar, setModalConfirmar] = useState(false)
  const [datosPendientes, setDatosPendientes] = useState<FormData | null>(null)

  function handleValidarYAbrir(data: FormData) {
    setDatosPendientes(data)
    setModalConfirmar(true)
  }

  // Spec: HU-009 CA-13 — accion 'enviar' (default, comportamiento actual) o 'borrador'
  async function onSubmit(data: FormData, accion: 'borrador' | 'enviar' = 'enviar') {
    setEstado('enviando')
    setErrorMsg('')
    const itemsPayload: ItemPayload[] = data.items.map((item) => ({
      codigo:           item.codigo || '',
      descripcion:      item.descripcion,
      unidad:           item.unidad,
      cantidad:         Number(item.cantidad),
      precio_unitario:  Number(item.precio_unitario) || 0,
      proveedor_sugerido: item.proveedor_sugerido || undefined,
      fecha_requerida:  item.fecha_requerida || undefined,
    }))
    try {
      const res = await fetch('/api/compras/nps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion,
          encabezado: {
            ...data,
            es_regularizacion:                     data.es_regularizacion,
            fecha_provision:                       data.fecha_provision || null,
            proveedor_regularizacion_nombre:       data.proveedor_regularizacion_nombre || null,
            proveedor_regularizacion_identificacion: data.proveedor_regularizacion_identificacion || null,
          },
          items: itemsPayload,
        }),
      })
      const result = await res.json()
      if (result.success) {
        setNumeroNP(result.numero)
        setAccionRealizada(accion)
        setEstado('exitoso')
        reset()
      } else {
        setErrorMsg(result.error || 'Error al enviar la NP')
        setEstado('error')
      }
    } catch {
      setErrorMsg('Error de conexión. Intenta nuevamente.')
      setEstado('error')
    }
  }

  // Spec: HU-009 CA-13 — "Guardar borrador" no requiere modal de confirmación
  // (no envía email ni notifica a nadie), a diferencia de "Enviar a aprobación".
  const handleGuardarBorrador = handleSubmit((data) => onSubmit(data, 'borrador'))

  if (estado === 'exitoso') {
    const esBorrador = accionRealizada === 'borrador'
    return (
      <div className="flex items-center justify-center py-20 px-4">
        <Card className="w-full max-w-md text-center">
          <CardContent className="pt-8 pb-8 space-y-4">
            <div className="text-5xl">{esBorrador ? '📝' : '✅'}</div>
            <h2 className="text-xl font-semibold">
              {esBorrador ? 'Nota de Pedido guardada como borrador' : 'Nota de Pedido enviada'}
            </h2>
            <p className="text-slate-600">
              {esBorrador ? (
                <>Tu NP <strong>{numeroNP}</strong> quedó guardada. Puedes retomarla y enviarla a aprobación cuando esté lista, desde "Ver mis NPs".</>
              ) : (
                <>Tu solicitud <strong>{numeroNP}</strong> fue registrada y enviada al coordinador del área para su aprobación.</>
              )}
            </p>
            {!esBorrador && (
              <p className="text-sm text-slate-400">Recibirás un email cuando sea aprobada o rechazada.</p>
            )}
            <div className="flex gap-3 justify-center pt-2">
              <Button onClick={() => setEstado('idle')}>Nueva NP</Button>
              <Link href="/compras">
                <Button variant="outline">Ver mis NPs</Button>
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="bg-slate-50 py-8 px-4">
      <div className="max-w-3xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-slate-800">Nueva Nota de Pedido</h1>
          <p className="text-slate-500 text-sm mt-1">Sistema de Gestión de Requerimientos de Compras</p>
        </div>

        <form
          className="space-y-6"
          onKeyDown={e => {
            // Spec: Enter no envía el formulario (excepto en textarea y select que conservan su comportamiento nativo)
            if (e.key === 'Enter'
              && !(e.target instanceof HTMLTextAreaElement)
              && !(e.target instanceof HTMLSelectElement)) {
              e.preventDefault()
            }
          }}
        >
          {/* Datos del solicitante */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base text-slate-700">Datos del Solicitante</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Label htmlFor="solicitante_nombre">Nombre completo *</Label>
                <Input
                  id="solicitante_nombre"
                  {...register('solicitante_nombre')}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      // Spec: Enter en Nombre mueve el foco al campo Email
                      ;(document.getElementById('solicitante_email') as HTMLInputElement | null)?.focus()
                    }
                  }}
                  className="mt-1"
                />
                {errors.solicitante_nombre && <p className="text-red-500 text-xs mt-1">{errors.solicitante_nombre.message}</p>}
              </div>
              <div>
                <Label htmlFor="solicitante_email">Email corporativo *</Label>
                <Input id="solicitante_email" type="email" {...register('solicitante_email')} className="mt-1" />
                {errors.solicitante_email && <p className="text-red-500 text-xs mt-1">{errors.solicitante_email.message}</p>}
              </div>
            </CardContent>
          </Card>

          {/* Información general */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base text-slate-700">Información General</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label htmlFor="area_id">Área / Departamento *</Label>
                <select
                  id="area_id"
                  {...register('area_id')}
                  className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="">Selecciona un área...</option>
                  {areas.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
                </select>
                {errors.area_id && <p className="text-red-500 text-xs mt-1">{errors.area_id.message}</p>}
              </div>

              {/* Spec: SC-002 CA-04 — solo aparece si el área elegida tiene
                  aprobadores alternativos activos configurados. */}
              {alternativos.length > 0 && (
                <div>
                  <Label htmlFor="aprobador_elegido_id">Aprobador</Label>
                  <select
                    id="aprobador_elegido_id"
                    {...register('aprobador_elegido_id')}
                    className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {alternativos.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
                    {coordinadorDefault && (
                      <option value={coordinadorDefault.id}>Área propia ({coordinadorDefault.nombre})</option>
                    )}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <Label htmlFor="prioridad">Prioridad *</Label>
                  <select
                    id="prioridad"
                    {...register('prioridad')}
                    className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="baja">Baja (16-30d)</option>
                    <option value="media">Media (4-15d)</option>
                    <option value="alta">Alta (2-3d)</option>
                    <option value="excepcional">Excepcional (24h)</option>
                  </select>
                </div>
                <div>
                  <Label htmlFor="tipo_compra">Tipo de Compra *</Label>
                  <select
                    id="tipo_compra"
                    {...register('tipo_compra')}
                    className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="producto">Producto</option>
                    <option value="servicio">Servicio</option>
                    <option value="alquiler">Alquiler</option>
                    <option value="importacion">Importación</option>
                    <option value="consumible">Consumible</option>
                  </select>
                </div>
                <div>
                  <Label htmlFor="centro_costo">Centro de Costo *</Label>
                  <select
                    id="centro_costo"
                    {...register('centro_costo')}
                    className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="costo">Costo</option>
                    <option value="gasto">Gasto</option>
                    <option value="activo">Activo</option>
                    <option value="inventario">Inventario</option>
                  </select>
                </div>
              </div>

              <div>
                <Label htmlFor="descripcion_general">Descripción General *</Label>
                <Textarea
                  id="descripcion_general"
                  {...register('descripcion_general')}
                  placeholder="Describe el propósito del requerimiento..."
                  className="mt-1 min-h-[80px]"
                />
                {errors.descripcion_general && <p className="text-red-500 text-xs mt-1">{errors.descripcion_general.message}</p>}
              </div>

              {/* Spec CA-03/CA-04: bloque Regularización */}
              <div className="rounded-md border border-amber-200 bg-amber-50 p-4">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    {...register('es_regularizacion')}
                    onChange={(e) => {
                      const checked = e.target.checked
                      setEsRegularizacion(checked)
                      setValue('es_regularizacion', checked)
                      if (!checked) {
                        setValue('fecha_provision', '')
                        setValue('proveedor_regularizacion_nombre', '')
                        setValue('proveedor_regularizacion_identificacion', '')
                        setModoProveedor('existente')
                      }
                    }}
                    className="h-4 w-4 rounded border-amber-400 accent-amber-600"
                  />
                  <span className="font-medium text-amber-800">Esta es una Regularización</span>
                  <span className="text-xs text-amber-600">(bien o servicio ya adquirido)</span>
                </label>

                {esRegularizacion && (
                  <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <Label htmlFor="fecha_provision" className="text-amber-800">Fecha de Provisión *</Label>
                      <input
                        type="date"
                        id="fecha_provision"
                        {...register('fecha_provision')}
                        className="mt-1 w-full rounded-md border border-amber-300 bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                      />
                      {errors.fecha_provision && (
                        <p className="text-red-500 text-xs mt-1">{errors.fecha_provision.message}</p>
                      )}
                    </div>

                    <div>
                      <Label className="text-amber-800">Proveedor de Regularización *</Label>
                      <div className="mt-1 flex gap-2 mb-1">
                        <button type="button" onClick={() => setModoProveedor('existente')}
                          className={`text-xs px-2 py-1 rounded border transition-colors ${modoProveedor === 'existente' ? 'bg-amber-600 text-white border-amber-600' : 'bg-white text-amber-700 border-amber-300 hover:bg-amber-50'}`}>
                          Seleccionar
                        </button>
                        <button type="button" onClick={() => setModoProveedor('libre')}
                          className={`text-xs px-2 py-1 rounded border transition-colors ${modoProveedor === 'libre' ? 'bg-amber-600 text-white border-amber-600' : 'bg-white text-amber-700 border-amber-300 hover:bg-amber-50'}`}>
                          Texto libre
                        </button>
                      </div>

                      {modoProveedor === 'existente' ? (
                        <select
                          {...register('proveedor_regularizacion_nombre')}
                          onChange={(e) => {
                            const selected = proveedoresCatalogo.find(p => p.nombre === e.target.value)
                            setValue('proveedor_regularizacion_nombre', e.target.value)
                            setValue('proveedor_regularizacion_identificacion', selected?.ruc ?? '')
                          }}
                          className="w-full rounded-md border border-amber-300 bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                        >
                          <option value="">-- Seleccionar proveedor --</option>
                          {proveedoresCatalogo.map(p => (
                            <option key={p.id} value={p.nombre}>{p.nombre}{p.ruc ? ` (${p.ruc})` : ''}</option>
                          ))}
                        </select>
                      ) : (
                        <div className="flex flex-col gap-1">
                          <input type="text" {...register('proveedor_regularizacion_nombre')} placeholder="Nombre del proveedor"
                            className="w-full rounded-md border border-amber-300 bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400" />
                          <input type="text" {...register('proveedor_regularizacion_identificacion')} placeholder="Cédula / RUC (opcional)"
                            className="w-full rounded-md border border-amber-300 bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400" />
                        </div>
                      )}
                      {errors.proveedor_regularizacion_nombre && (
                        <p className="text-red-500 text-xs mt-1">{errors.proveedor_regularizacion_nombre.message}</p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Tabla de ítems */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base text-slate-700">Ítems del Requerimiento</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {fields.map((field, index) => (
                <div key={field.id} className="grid grid-cols-12 gap-2 items-start border rounded-md p-3 bg-slate-50">
                  <div className="col-span-12 sm:col-span-4">
                    <Label className="text-xs">Descripción *</Label>
                    <Controller
                      control={control}
                      name={`items.${index}.descripcion`}
                      render={({ field }) => (
                        <InventarioSearch
                          value={field.value ?? ''}
                          onChange={val => field.onChange(val)}
                          onSelect={inv => {
                            field.onChange(inv.descripcion)
                            setValue(`items.${index}.codigo`, inv.codigo, { shouldDirty: true })
                            if (inv.costo_unitario > 0) {
                              setValue(`items.${index}.precio_unitario`, String(inv.costo_unitario), { shouldDirty: true })
                            }
                          }}
                        />
                      )}
                    />
                    {errors.items?.[index]?.descripcion && (
                      <p className="text-red-500 text-xs mt-1">{errors.items[index]?.descripcion?.message}</p>
                    )}
                  </div>
                  <div className="col-span-3 sm:col-span-1">
                    <Label className="text-xs">Unidad *</Label>
                    <select
                      {...register(`items.${index}.unidad`)}
                      className="mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm h-8"
                    >
                      {unidades.map((u) => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </div>
                  <div className="col-span-4 sm:col-span-2">
                    <Label className="text-xs">Cantidad *</Label>
                    <Controller
                      control={control}
                      name={`items.${index}.cantidad`}
                      render={({ field }) => (
                        <Input
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={field.value}
                          onChange={e => field.onChange(e.target.value)}
                          className="mt-1 h-8 text-sm"
                        />
                      )}
                    />
                    {errors.items?.[index]?.cantidad && (
                      <p className="text-red-500 text-xs mt-1">{errors.items[index]?.cantidad?.message}</p>
                    )}
                  </div>
                  {/* Spec CA-06/CA-13: precio visible si rol con permiso O regularización */}
                  {(puedeVerPrecio || esRegularizacion) && (
                    <div className="col-span-5 sm:col-span-2">
                      <Label className="text-xs">P. Unit. USD</Label>
                      <Controller
                        control={control}
                        name={`items.${index}.precio_unitario`}
                        render={({ field }) => (
                          <Input
                            type="number"
                            step="0.01"
                            min="0"
                            value={field.value}
                            onChange={e => field.onChange(e.target.value)}
                            className="mt-1 h-8 text-sm"
                          />
                        )}
                      />
                    </div>
                  )}
                  {/* Spec CA-07: Fecha Requerida por ítem — todos los roles, todas las NPs */}
                  <div className="col-span-9 sm:col-span-2">
                    <Label className="text-xs">Fecha Requerida</Label>
                    <Controller
                      control={control}
                      name={`items.${index}.fecha_requerida`}
                      render={({ field }) => (
                        <input
                          type="date"
                          value={field.value ?? ''}
                          onChange={e => field.onChange(e.target.value)}
                          className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        />
                      )}
                    />
                  </div>

                  {/* Proveedor sugerido — campo opcional, visible para todos, en la misma fila */}
                  <div className={`col-span-9 ${puedeVerPrecio ? 'sm:col-span-2' : 'sm:col-span-2'}`}>
                    <Label className="text-xs">Proveedor</Label>
                    <Controller
                      control={control}
                      name={`items.${index}.proveedor_sugerido`}
                      render={({ field }) => (
                        <Input
                          value={field.value ?? ''}
                          onChange={e => field.onChange(e.target.value)}
                          placeholder="Sugerido (opcional)"
                          className="mt-1 h-8 text-sm"
                        />
                      )}
                    />
                  </div>
                  <div className="col-span-3 sm:col-span-1 flex items-end justify-end">
                    {fields.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => remove(index)}
                        className="h-8 w-8 p-0 text-red-400 hover:text-red-600 hover:bg-red-50 mt-4"
                      >
                        ✕
                      </Button>
                    )}
                  </div>
                </div>
              ))}

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => append({ codigo: '', descripcion: '', unidad: 'EA', cantidad: '1', precio_unitario: '0', proveedor_sugerido: '', fecha_requerida: '' })}
                className="w-full"
              >
                + Agregar ítem
              </Button>

              <TotalEstimado control={control} puedeVer={puedeVerPrecio || esRegularizacion} />
            </CardContent>
          </Card>

          {estado === 'error' && (
            <div className="bg-red-50 border border-red-200 rounded-md p-3 text-red-700 text-sm">
              {errorMsg}
            </div>
          )}

          {/* Spec: envío solo mediante clic explícito, no por Enter */}
          <div className="flex flex-col sm:flex-row gap-3">
            {/* Spec: HU-009 CA-13 — Guardar borrador es opcional, para pausar y retomar más tarde */}
            <Button
              type="button"
              variant="outline"
              disabled={estado === 'enviando'}
              onClick={handleGuardarBorrador}
              className="sm:w-56 h-12 text-base"
            >
              {estado === 'enviando' ? 'Guardando...' : 'Guardar borrador'}
            </Button>
            <Button
              type="button"
              disabled={estado === 'enviando'}
              onClick={handleSubmit(handleValidarYAbrir)}
              className="flex-1 h-12 text-base btn-primary"
            >
              {estado === 'enviando' ? 'Enviando...' : 'Enviar Nota de Pedido'}
            </Button>
          </div>
        </form>
      </div>

      {/* Spec: modal de confirmación antes de enviar — solo se abre tras validación Zod exitosa */}
      {modalConfirmar && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center"
          style={{ background: 'rgba(0,0,0,0.5)' }}
          onClick={e => { if (e.target === e.currentTarget) setModalConfirmar(false) }}
        >
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm mx-4 overflow-hidden">
            <div className="px-6 py-4" style={{ background: 'linear-gradient(90deg, #0d2e2e, #1a5252)' }}>
              <h2 className="text-white font-semibold text-base">Confirmar envío</h2>
              <p className="text-xs mt-0.5" style={{ color: 'rgba(201,168,64,0.9)' }}>Nota de Pedido</p>
            </div>
            <div className="px-6 py-5 space-y-4">
              <p className="text-sm text-slate-700">
                ¿Deseas enviar esta NP a aprobación? Se notificará al Coordinador del área por correo electrónico.
              </p>
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setModalConfirmar(false)}
                  className="flex-1 py-2 rounded-lg text-sm font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => { setModalConfirmar(false); if (datosPendientes) onSubmit(datosPendientes) }}
                  className="flex-1 py-2 rounded-lg text-sm font-medium text-white transition-colors"
                  style={{ background: '#1a5252' }}
                >
                  Sí, enviar NP
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
