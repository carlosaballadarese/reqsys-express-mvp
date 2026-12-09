'use client'

import { useEffect, useRef, useState } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { formatNumeroOc } from '@/lib/oc-utils'
import { SelectorLineasNPModal, type ItemAgregado } from '@/components/SelectorLineasNPModal'
import { ComboConAlta } from '@/components/ComboConAlta'

// ─── Tipos ────────────────────────────────────────────────────────────────────

type OC = {
  id: string
  numero_oc: string | null
  numero_np: string | null
  nota_pedido_id: string | null
  // Spec: HU-016 — solo presente cuando nota_pedido_id es NULL (OC consolidada);
  // lista real de NPs enlazadas vía items_oc.item_np_id (ver GET del endpoint).
  nps_origen?: { id: string; numero: string }[]
  proveedor: string
  proveedor_id: string | null
  proveedor_ruc: string | null
  proveedor_direccion: string | null
  proveedor_telefono: string | null
  proveedor_contacto: string | null
  proveedor_email: string | null
  fecha_np: string | null
  fecha_oc: string | null
  descripcion_oc: string | null
  area: string | null
  tipo_compra: string | null
  centro_costo: string | null
  numero_factura: string | null
  fecha_factura: string | null
  numero_cotizacion: string | null
  valor_total: number
  valor_retenido: number
  valor_a_pagar: number
  banco: string | null
  tipo_pago: string | null
  mes_pago: string | null
  dias_credito: number
  fecha_vencimiento: string | null
  estado_oc: string
  creado_por_id: string | null
  creado_por_nombre: string | null
  aprobado_por_nombre:  string | null
  aprobado_por_rol:     string | null
  aprobador_np_nombre:  string | null
  aprobador_np_area:    string | null
  condiciones_minimas:  string | null
  motivo_cancelacion:   string | null
  created_at: string
}

type ItemExcedido = {
  item_np_id:   string
  linea:        number
  descripcion:  string
  solicitado:   number
  comprometido: number
  saldo:        number
  nuevo:        number
  exceso:       number
}

// Spec: HU-047 CA-03/CA-04 — mismo shape de lib/bodega-recepcion-oc.ts
type ItemCoberturaOC = {
  item_oc_id: string
  linea: number
  descripcion: string
  cantidad_comprada: number
  cantidad_recibida: number
  saldo: number
  porcentaje: number
  sobre_recepcion: boolean
}
type CoberturaRecepcionResult = {
  por_item: ItemCoberturaOC[]
  oc_recibida_100: boolean
}

type ItemOC = {
  id?: string
  linea: number
  item_np_id: string | null
  codigo: string
  descripcion: string
  unidad: string
  cantidad: number | string
  precio_unitario: number | string
  tipo: string | null
  informacion_adicional: string | null
  fecha_entrega: string | null
  justificacion_cantidad: string | null
  // Spec: SC-015 — trazabilidad por línea (null si el ítem no tiene NP de origen)
  np_id?: string | null
  np_numero?: string | null
  np_linea?: number | null
}

type NPItem = {
  id: string
  linea: number
  descripcion: string
  cantidad: number
  // Spec: SC-015 — permite derivar en vivo el indicador de NP origen en modo edición
  np_id: string
  np_numero: string
}

// Spec: Historial de Estados de la OC — fila cruda de `auditoria` filtrada
// por entidad_id en el GET (ver app/api/compras/ordenes/[id]/route.ts).
type Historial = {
  id: string
  created_at: string
  usuario_nombre: string | null
  usuario_email: string | null
  accion: string
  referencia: string | null
  detalle: Record<string, unknown> | null
}

// Hotfix de producción (2026-11-07): el PUT de edición devuelve códigos de
// error crudos (ver app/api/compras/ordenes/[id]/route.ts) que antes se
// mostraban tal cual al usuario (ej. "justificacion_requerida", sin ningún
// detalle de a qué línea se refería). Se traducen los 3 códigos conocidos a
// un mensaje legible; cualquier otro `data.error` ya es texto humano y se
// muestra sin cambios.
function mensajeErrorGuardar(data: {
  error?: string
  lineas?: number[]
  errores?: { linea_oc: number; cantidad_oc: number; cantidad_np: number }[]
}): string {
  if (data.error === 'justificacion_requerida') {
    const detalle = (data.errores ?? [])
      .map(e => `línea ${e.linea_oc} (cantidad OC: ${e.cantidad_oc}, cantidad NP: ${e.cantidad_np})`)
      .join('; ')
    return `Falta justificación de cantidad en ${detalle || 'una o más líneas'}. Selecciona el ítem de NP vinculado en esa línea y completa el campo "Justificación de cantidad".`
  }
  if (data.error === 'item_sin_enlace_np') {
    return `Todas las líneas con NP origen deben tener un ítem de NP vinculado (línea${(data.lineas?.length ?? 0) > 1 ? 's' : ''} ${(data.lineas ?? []).join(', ')}).`
  }
  if (data.error === 'item_no_pertenece_a_np') {
    return `Una o más líneas están vinculadas a un ítem que no pertenece a ninguna de las NPs de esta OC (línea${(data.lineas?.length ?? 0) > 1 ? 's' : ''} ${(data.lineas ?? []).join(', ')}).`
  }
  return data.error || 'Error al guardar'
}

type Proveedor = {
  id: string; nombre: string; clasificacion: string | null
  categoria: string | null; ciudad: string | null
  ruc: string | null; telefono: string | null
  email: string | null; contacto: string | null; direccion: string | null
}

type InvItem = {
  id: string; codigo: string; descripcion: string
  costo_unitario: number; saldo_existencias: number
}

type Empresa = {
  razon_social: string
  ruc: string | null
  direccion: string | null
  contacto: string | null
  telefono: string | null
  email: string | null
}

// ─── Constantes ───────────────────────────────────────────────────────────────

const ESTADOS = ['en_proceso', 'en_aprobacion_gerencia', 'en_aprobacion_compras', 'rechazada', 'aprobada']

const ESTADO_LABEL: Record<string, string> = {
  en_proceso:               'En Proceso',
  en_aprobacion_gerencia:   'Aprobación Gerencia',
  en_aprobacion_compras:    'Aprobación Compras',
  rechazada:                'Rechazada',
  aprobada:                 'Aprobada',
  cancelada:                'Cancelada',
}

const ESTADO_BADGE: Record<string, string> = {
  en_proceso:               'bg-yellow-100 text-yellow-800',
  en_aprobacion_gerencia:   'bg-purple-100 text-purple-800',
  en_aprobacion_compras:    'bg-blue-100 text-blue-800',
  rechazada:                'bg-red-100 text-red-800',
  aprobada:                 'bg-green-100 text-green-800',
  cancelada:                'bg-gray-100 text-gray-600',
}

const TIPOS_ITEM = ['BIENES', 'SERVICIOS']

// Spec: Historial de Estados — etiquetas/colores/íconos por acción de
// auditoría de OC, mismo criterio visual que HISTORIAL_ICON/LABEL de NP.
const HISTORIAL_LABEL: Record<string, string> = {
  crear_oc:             'Creada',
  convertir_np_a_oc:    'Generada desde NP',
  consolidar_np_a_oc:   'Generada (consolidada)',
  editar_oc:            'Editada',
  oc_linea_agregada:    'Línea agregada',
  oc_linea_quitada:     'Línea quitada',
  enviar_aprobacion_oc: 'Enviada a aprobación',
  aprobar_oc:           'Aprobada',
  rechazar_oc:          'Rechazada',
  cambiar_estado_oc:    'Cambio de estado',
  cancelar_oc:          'Cancelada',
}

const HISTORIAL_BADGE: Record<string, string> = {
  crear_oc:             'bg-slate-100 text-slate-700',
  convertir_np_a_oc:    'bg-slate-100 text-slate-700',
  consolidar_np_a_oc:   'bg-slate-100 text-slate-700',
  editar_oc:            'bg-yellow-100 text-yellow-800',
  oc_linea_agregada:    'bg-teal-100 text-teal-700',
  oc_linea_quitada:     'bg-slate-100 text-slate-600',
  enviar_aprobacion_oc: 'bg-blue-100 text-blue-800',
  aprobar_oc:           'bg-green-100 text-green-800',
  rechazar_oc:          'bg-red-100 text-red-800',
  cambiar_estado_oc:    'bg-purple-100 text-purple-800',
  cancelar_oc:          'bg-red-100 text-red-800',
}

const HISTORIAL_ICON: Record<string, string> = {
  crear_oc:             '+',
  convertir_np_a_oc:    '+',
  consolidar_np_a_oc:   '+',
  editar_oc:            '✎',
  oc_linea_agregada:    '+',
  oc_linea_quitada:     '−',
  enviar_aprobacion_oc: '→',
  aprobar_oc:           '✓',
  rechazar_oc:          '✗',
  cambiar_estado_oc:    '↻',
  cancelar_oc:          '✗',
}

// Deriva una segunda línea legible a partir del `detalle` JSON ya guardado
// por cada endpoint (ver registrarAuditoria en los 9 puntos que mutan OC) —
// sin inventar datos nuevos, solo traduciendo lo que ya se audita.
function notaAuditoriaOC(h: Historial): string | null {
  const d = h.detalle ?? {}
  switch (h.accion) {
    case 'aprobar_oc':
    case 'rechazar_oc':
    case 'cancelar_oc': {
      const motivo = d.motivo
      return typeof motivo === 'string' && motivo.trim() ? motivo : null
    }
    case 'cambiar_estado_oc': {
      const anterior = typeof d.estado_anterior === 'string' ? d.estado_anterior : null
      const nuevo    = typeof d.estado_nuevo === 'string' ? d.estado_nuevo : null
      if (!anterior && !nuevo) return null
      const de = anterior ? (ESTADO_LABEL[anterior] ?? anterior) : '—'
      const a  = nuevo    ? (ESTADO_LABEL[nuevo]    ?? nuevo)    : '—'
      return `De "${de}" a "${a}"`
    }
    case 'enviar_aprobacion_oc': {
      const aprobador = typeof d.aprobador === 'string' ? d.aprobador : null
      const total     = typeof d.valor_total === 'number' ? d.valor_total : null
      if (!aprobador) return null
      return `Aprobador: ${aprobador}${total !== null ? ` · Total: $${total.toFixed(2)}` : ''}`
    }
    case 'oc_linea_agregada':
    case 'oc_linea_quitada': {
      const desc = typeof d.descripcion === 'string' ? d.descripcion : null
      const cant = d.cantidad
      if (!desc) return null
      return `${desc}${cant !== undefined && cant !== null ? ` (cantidad ${cant})` : ''}`
    }
    case 'consolidar_np_a_oc': {
      const nps = Array.isArray(d.numeros_np) ? d.numeros_np.join(', ') : null
      return nps ? `NPs: ${nps}` : null
    }
    case 'convertir_np_a_oc': {
      const np = typeof d.numero_np === 'string' ? d.numero_np : null
      return np ? `NP: ${np}` : null
    }
    default:
      return null
  }
}

// ─── Autocomplete proveedor ───────────────────────────────────────────────────

function ProveedorSearch({ value, onChange, onSelect }: {
  value: string; onChange: (v: string) => void; onSelect: (p: Proveedor) => void
}) {
  const [resultados, setResultados] = useState<Proveedor[]>([])
  const [abierto, setAbierto]       = useState(false)
  const [cargando, setCargando]     = useState(false)
  const timerRef                    = useRef<ReturnType<typeof setTimeout> | null>(null)
  const wrapperRef                  = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const fn = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) setAbierto(false)
    }
    document.addEventListener('mousedown', fn)
    return () => document.removeEventListener('mousedown', fn)
  }, [])

  function handleInput(val: string) {
    onChange(val)
    if (timerRef.current) clearTimeout(timerRef.current)
    if (val.length < 2) { setResultados([]); setAbierto(false); return }
    timerRef.current = setTimeout(async () => {
      setCargando(true)
      try {
        const res = await fetch(`/api/compras/proveedores?q=${encodeURIComponent(val)}`)
        setResultados(await res.json())
        setAbierto(true)
      } finally { setCargando(false) }
    }, 300)
  }

  return (
    <div ref={wrapperRef} className="relative mt-1">
      <Input value={value} onChange={e => handleInput(e.target.value)}
        onFocus={() => resultados.length > 0 && setAbierto(true)}
        placeholder="Busca por nombre, categoría o contacto..." className="h-8 text-sm" />
      {cargando && <span className="absolute right-2 top-2 text-xs text-slate-400">buscando...</span>}
      {abierto && (
        <ul className="absolute z-50 mt-1 w-full bg-white border border-slate-200 rounded-md shadow-lg max-h-56 overflow-y-auto text-sm">
          {resultados.length === 0 && !cargando && (
            <li className="px-3 py-2 text-slate-400 text-xs italic">Sin coincidencias</li>
          )}
          {resultados.map(p => (
            <li key={p.id} onMouseDown={() => { onSelect(p); setAbierto(false); setResultados([]) }}
              className="px-3 py-2 hover:bg-blue-50 cursor-pointer border-b last:border-0">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-800">{p.nombre}</span>
                {p.clasificacion && (
                  <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium ${
                    p.clasificacion === 'CRITICO' ? 'bg-red-100 text-red-700' :
                    p.clasificacion === 'NO CRITICO' ? 'bg-green-100 text-green-700' :
                    'bg-slate-100 text-slate-600'
                  }`}>{p.clasificacion}</span>
                )}
              </div>
              <div className="text-xs text-slate-400 mt-0.5 flex gap-3">
                {p.categoria && <span>{p.categoria}</span>}
                {p.ciudad    && <span>· {p.ciudad}</span>}
                {p.ruc       && <span>· RUC {p.ruc}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ─── Autocomplete inventario ──────────────────────────────────────────────────

function InventarioSearch({ value, onChange, onSelect }: {
  value: string; onChange: (v: string) => void; onSelect: (i: InvItem) => void
}) {
  const [resultados, setResultados] = useState<InvItem[]>([])
  const [abierto, setAbierto]       = useState(false)
  const [cargando, setCargando]     = useState(false)
  const timerRef                    = useRef<ReturnType<typeof setTimeout> | null>(null)
  const wrapperRef                  = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const fn = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) setAbierto(false)
    }
    document.addEventListener('mousedown', fn)
    return () => document.removeEventListener('mousedown', fn)
  }, [])

  function handleInput(val: string) {
    onChange(val)
    if (timerRef.current) clearTimeout(timerRef.current)
    if (val.length < 2) { setResultados([]); setAbierto(false); return }
    timerRef.current = setTimeout(async () => {
      setCargando(true)
      try {
        const res = await fetch(`/api/compras/inventario/search-interno?q=${encodeURIComponent(val)}`)
        setResultados(await res.json())
        setAbierto(true)
      } finally { setCargando(false) }
    }, 300)
  }

  return (
    <div ref={wrapperRef} className="relative">
      <Input value={value} onChange={e => handleInput(e.target.value)}
        onFocus={() => resultados.length > 0 && setAbierto(true)}
        placeholder="Descripción o código AL-I..." className="h-7 text-xs min-w-[180px]" />
      {cargando && <span className="absolute right-2 top-1.5 text-xs text-slate-400">...</span>}
      {abierto && (
        <ul className="absolute z-50 mt-1 w-72 bg-white border border-slate-200 rounded-md shadow-lg max-h-48 overflow-y-auto text-sm">
          {resultados.length === 0 && !cargando && (
            <li className="px-3 py-2 text-slate-400 text-xs italic">Sin coincidencias</li>
          )}
          {resultados.map(item => (
            <li key={item.id} onMouseDown={() => { onSelect(item); setAbierto(false); setResultados([]) }}
              className="px-3 py-2 hover:bg-blue-50 cursor-pointer border-b last:border-0 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="font-mono text-xs text-slate-400 mr-1">{item.codigo}</span>
                <span className="text-slate-800 text-xs">{item.descripcion}</span>
              </div>
              <div className="flex gap-2 shrink-0">
                <span className="text-xs text-green-600">Stock: {Number(item.saldo_existencias ?? 0).toFixed(0)}</span>
                {item.costo_unitario > 0 && <span className="text-xs text-blue-600">${Number(item.costo_unitario).toFixed(2)}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ─── Página ───────────────────────────────────────────────────────────────────

export default function DetalleOCPage() {
  const params = useParams()
  const id     = params.id as string

  const [oc, setOc]             = useState<OC | null>(null)
  const [items, setItems]       = useState<ItemOC[]>([])
  const [empresa, setEmpresa]   = useState<Empresa | null>(null)
  const [cargando, setCargando] = useState(true)
  const [errorMsg, setErrorMsg] = useState('')

  // Edición
  const [editando, setEditando]       = useState(false)
  const [guardando, setGuardando]         = useState(false)
  const [errorEdit, setErrorEdit]         = useState('')
  const [sobrecompraEdit, setSobrecompraEdit] = useState<{ items_excedidos: ItemExcedido[] } | null>(null)
  const [areas, setAreas]             = useState<{ id: string; nombre: string }[]>([])
  const [unidades, setUnidades]       = useState<string[]>(['EA'])
  const [proveedorId, setProveedorId] = useState<string | null>(null)
  const [proveedorSnap, setProveedorSnap] = useState<Partial<Proveedor>>({})
  const [form, setForm]               = useState<Record<string, string>>({})
  const [itemsEdit, setItemsEdit]     = useState<ItemOC[]>([])
  // Spec: SC-016 — "Agregar líneas de NP"
  const [selectorNPAbierto, setSelectorNPAbierto] = useState(false)
  const [npItemsEdit, setNpItemsEdit] = useState<NPItem[]>([])
  const [cantidadNPMap, setCantidadNPMap] = useState<Record<string, number>>({})

  // Rol
  const [rol, setRol]     = useState('')
  const [userId, setUserId] = useState('')

  // Cambio de estado (admin)
  const [cambiandoEstado, setCambiandoEstado]   = useState(false)
  const [nuevoEstado, setNuevoEstado]           = useState('')
  const [guardandoEstado, setGuardandoEstado]   = useState(false)
  const [errCambiarEstado, setErrCambiarEstado] = useState('')

  // Cancelar OC
  const [modalCancelar, setModalCancelar]   = useState(false)
  const [motivoCancelar, setMotivoCancelar] = useState('')
  const [cancelando, setCancelando]         = useState(false)
  const [errCancelar, setErrCancelar]       = useState('')

  // Enviar a aprobación
  const [enviando, setEnviando]   = useState(false)
  const [msgEnvio, setMsgEnvio]   = useState('')
  const [errEnvio, setErrEnvio]   = useState('')

  // Aprobar / Rechazar
  const [motivoRechazo, setMotivoRechazo]   = useState('')
  const [aprobando, setAprobando]           = useState(false)
  const [msgAprobacion, setMsgAprobacion]   = useState('')
  const [errAprobacion, setErrAprobacion]   = useState('')

  // Spec: HU-047 CA-04 — Trazabilidad de Recepción
  const [coberturaRecepcion, setCoberturaRecepcion] = useState<CoberturaRecepcionResult | null>(null)
  const [modalRecepcion, setModalRecepcion] = useState(false)
  const [cantidadesRecepcion, setCantidadesRecepcion] = useState<Record<string, string>>({})
  const [generandoRecepcion, setGenerandoRecepcion] = useState(false)
  const [errRecepcion, setErrRecepcion] = useState('')
  // Spec: hallazgo real de usuario (2026-11-26) — la recepción adicional no
  // tiene de dónde inferir la bodega (sus líneas no traen código real que
  // matchear contra inventario), así que se pide explícita al generar.
  const [bodegasRecepcion, setBodegasRecepcion] = useState<{ id: string; nombre: string }[]>([])
  const [bodegaIdRecepcion, setBodegaIdRecepcion] = useState('')

  // Spec: Historial de Estados — bitácora de la OC
  const [historial, setHistorial] = useState<Historial[]>([])

  useEffect(() => {
    fetch('/api/compras/bodega/bodegas').then((r) => r.json()).then((d) => setBodegasRecepcion(Array.isArray(d) ? d : [])).catch(() => {})
  }, [])

  function cargar() {
    setCargando(true)
    fetch(`/api/compras/ordenes/${id}`)
      .then(r => r.json())
      .then(data => {
        if (data.error) { setErrorMsg(data.error); setCargando(false); return }
        // Spec: HU-016 — nps_origen viaja como campo hermano de "oc" en la respuesta
        // (GET /api/compras/ordenes/[id]), no anidado dentro de él.
        setOc({ ...data.oc, nps_origen: data.nps_origen })
        setItems(data.items)
        setCoberturaRecepcion(data.cobertura_recepcion ?? null)
        setHistorial(data.historial ?? [])
        setNuevoEstado(data.oc.estado_oc)
        setCargando(false)
      })
      .catch(() => { setErrorMsg('Error de conexión'); setCargando(false) })
  }

  useEffect(() => {
    cargar()
    fetch('/api/compras/areas').then(r => r.json()).then(setAreas).catch(console.error)
    fetch('/api/compras/unidades').then(r => r.json()).then(setUnidades).catch(console.error)
    fetch('/api/auth/perfil').then(r => r.json()).then(d => {
      if (d?.id) { setRol(d.rol); setUserId(d.id) }
    }).catch(console.error)
    fetch('/api/compras/configuracion/empresa')
      .then(r => r.json())
      .then(d => { if (!d.error) setEmpresa(d) })
      .catch(console.error)
  }, [id])

  function iniciarEdicion() {
    if (!oc) return
    setForm({
      proveedor:         oc.proveedor,
      fecha_oc:          oc.fecha_oc?.slice(0, 10) ?? '',
      descripcion_oc:    oc.descripcion_oc ?? '',
      area:              oc.area ?? '',
      tipo_compra:       oc.tipo_compra ?? '',
      centro_costo:      oc.centro_costo ?? '',
      numero_factura:    oc.numero_factura ?? '',
      fecha_factura:     oc.fecha_factura?.slice(0, 10) ?? '',
      valor_retenido:    String(oc.valor_retenido),
      tipo_pago:         oc.tipo_pago ?? '',
      banco:             oc.banco ?? '',
      dias_credito:      String(oc.dias_credito),
      fecha_vencimiento: oc.fecha_vencimiento?.slice(0, 10) ?? '',
      mes_pago:          oc.mes_pago ?? '',
      numero_cotizacion:   oc.numero_cotizacion ?? '',
      condiciones_minimas: oc.condiciones_minimas ?? '',
    })
    setProveedorId(oc.proveedor_id)
    setProveedorSnap({
      ruc:       oc.proveedor_ruc ?? undefined,
      direccion: oc.proveedor_direccion ?? undefined,
      telefono:  oc.proveedor_telefono ?? undefined,
      contacto:  oc.proveedor_contacto ?? undefined,
      email:     oc.proveedor_email ?? undefined,
    })
    setItemsEdit(items.map(i => ({
      ...i,
      cantidad:               String(i.cantidad),
      precio_unitario:        String(i.precio_unitario),
      tipo:                   i.tipo ?? null,
      informacion_adicional:  i.informacion_adicional ?? null,
      fecha_entrega:          i.fecha_entrega ?? null,
      justificacion_cantidad: i.justificacion_cantidad ?? null,
    })))

    // Cargar ítems NP para selector y mapa de cantidades.
    // Hotfix de producción (2026-11-07): OC-2026-0484 (consolidada desde 4 NPs)
    // quedó bloqueada con "justificacion_requerida" sin ningún campo para
    // resolverlo — esta rama solo cubría OCs de 1 sola NP (nota_pedido_id
    // seteado); en una consolidada (HU-016) nota_pedido_id es NULL y
    // cantidadNPMap quedaba vacío, así que el backend exigía la
    // justificación (valida contra items_np real) pero la UI nunca mostraba
    // el textarea para escribirla. Deuda técnica ya documentada en
    // sdd-validation.md de HU-016 como "no bloqueante" — resultó serlo.
    if (oc.nota_pedido_id) {
      fetch(`/api/compras/nps/${oc.nota_pedido_id}`)
        .then(r => r.json())
        .then(data => {
          const npItems: NPItem[] = (data.items ?? []).map((it: { id: string; linea: number; descripcion: string; cantidad: number }) => ({
            id:          it.id,
            linea:       it.linea,
            descripcion: it.descripcion,
            cantidad:    Number(it.cantidad),
            np_id:       oc.nota_pedido_id as string,
            np_numero:   data.np?.numero ?? '',
          }))
          setNpItemsEdit(npItems)
          setCantidadNPMap(npItems.reduce(
            (acc, it) => ({ ...acc, [it.id]: it.cantidad }),
            {} as Record<string, number>
          ))
        })
        .catch(console.error)
    } else if (oc.nps_origen && oc.nps_origen.length > 0) {
      Promise.all(
        oc.nps_origen.map(npOrigen =>
          fetch(`/api/compras/nps/${npOrigen.id}`)
            .then(r => r.json())
            .then(data => (data.items ?? []).map((it: { id: string; linea: number; descripcion: string; cantidad: number }): NPItem => ({
              id:          it.id,
              linea:       it.linea,
              descripcion: `${data.np?.numero ?? npOrigen.numero} — ${it.descripcion}`,
              cantidad:    Number(it.cantidad),
              np_id:       npOrigen.id,
              np_numero:   data.np?.numero ?? npOrigen.numero,
            })))
        )
      )
        .then(listas => {
          const npItems = listas.flat()
          setNpItemsEdit(npItems)
          setCantidadNPMap(npItems.reduce(
            (acc, it) => ({ ...acc, [it.id]: it.cantidad }),
            {} as Record<string, number>
          ))
        })
        .catch(console.error)
    } else {
      setNpItemsEdit([])
      setCantidadNPMap({})
    }

    setEditando(true)
    setErrorEdit('')
  }

  function setField(key: string, val: string) { setForm(f => ({ ...f, [key]: val })) }

  function setItemEdit(i: number, key: keyof ItemOC, val: string | null) {
    setItemsEdit(prev => prev.map((it, idx) => idx === i ? { ...it, [key]: val } : it))
  }

  function agregarItem() {
    setItemsEdit(prev => [...prev, {
      item_np_id: null, codigo: '', descripcion: '', unidad: 'EA', cantidad: '1',
      precio_unitario: '0', linea: prev.length + 1, tipo: null,
      informacion_adicional: null, fecha_entrega: null,
      justificacion_cantidad: null,
    }])
  }

  function eliminarItem(i: number) { setItemsEdit(prev => prev.filter((_, idx) => idx !== i)) }

  // Spec: SC-016 RN-04 — fusiona las líneas elegidas en el modal con las ya
  // existentes (nunca las reemplaza); el guardado real sigue ocurriendo con
  // el botón "Guardar Cambios" ya existente, que persiste el array completo
  // vía PUT (ya soporta reemplazo total de ítems desde HU-016).
  function agregarLineasDeNP(items: ItemAgregado[]) {
    setItemsEdit(prev => [
      ...prev,
      ...items.map((it, idx) => ({
        item_np_id:             it.item_np_id,
        codigo:                 it.codigo ?? '',
        descripcion:            it.descripcion,
        unidad:                 it.unidad,
        cantidad:               it.cantidad,
        precio_unitario:        it.precio_unitario,
        tipo:                   null,
        informacion_adicional:  null,
        fecha_entrega:          null,
        justificacion_cantidad: it.justificacion_cantidad ?? null,
        linea:                  prev.length + idx + 1,
      } as ItemOC)),
    ])
    setSelectorNPAbierto(false)
  }

  const totalEdit         = itemsEdit.reduce((acc, it) => acc + (parseFloat(String(it.cantidad)) || 0) * (parseFloat(String(it.precio_unitario)) || 0), 0)
  const valorRetenidoEdit = Number(form.valor_retenido) || 0
  const ivaEdit           = totalEdit * 0.15

  async function handleGuardar(sobrecompra_confirmada = false) {
    if (!proveedorId) { setErrorEdit('Debe seleccionar un proveedor registrado'); return }
    if (itemsEdit.length === 0)  { setErrorEdit('La OC debe tener al menos un ítem'); return }
    if (itemsEdit.some(i => !String(i.descripcion).trim())) { setErrorEdit('Todos los ítems deben tener descripción'); return }
    // Hotfix de producción (2026-11-07): este bloque antes solo corría para
    // `oc?.nota_pedido_id` (OC de 1 sola NP) — una OC consolidada (HU-016)
    // tiene nota_pedido_id=NULL, así que nunca se pre-validaba en el cliente
    // y el error llegaba crudo desde el backend sin que el usuario pudiera
    // corregirlo. Replica exactamente la condición `npLinked` del backend
    // (app/api/compras/ordenes/[id]/route.ts): enlazada a NP si ya tenía
    // nota_pedido_id O si alguna línea entrante trae item_np_id.
    const npLinked = Boolean(oc?.nota_pedido_id) || itemsEdit.some(i => i.item_np_id)
    // CA-02: todos los ítems con NP origen deben tener item_np_id
    if (npLinked && itemsEdit.some(i => !i.item_np_id)) {
      setErrorEdit('Todos los ítems deben estar vinculados a una línea de la NP.'); return
    }
    // CA-03: justificación requerida cuando la cantidad difiere de la NP
    if (npLinked) {
      const sinJustificacion = itemsEdit.filter(i =>
        i.item_np_id &&
        cantidadNPMap[i.item_np_id] !== undefined &&
        Number(i.cantidad) !== cantidadNPMap[i.item_np_id] &&
        !i.justificacion_cantidad?.trim()
      )
      if (sinJustificacion.length > 0) { setErrorEdit('Ingresa la justificación de cantidad para los ítems cuya cantidad difiere de la NP.'); return }
    }

    setGuardando(true); setErrorEdit('')
    try {
      const res = await fetch(`/api/compras/ordenes/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          proveedor_id: proveedorId,
          valor_total:  totalEdit,
          sobrecompra_confirmada,
          items: itemsEdit.map(i => ({
            item_np_id:             i.item_np_id || null,
            codigo:                 i.codigo || null,
            descripcion:            i.descripcion,
            unidad:                 i.unidad,
            cantidad:               Number(i.cantidad) || 0,
            precio_unitario:        Number(i.precio_unitario) || 0,
            tipo:                   i.tipo || null,
            informacion_adicional:  i.informacion_adicional || null,
            fecha_entrega:          i.fecha_entrega || null,
            justificacion_cantidad: i.justificacion_cantidad?.trim() || null,
          })),
        }),
      })
      const data = await res.json()
      if (res.status === 409 && data.error === 'sobrecompra') {
        // Spec: HU-016 cambió items_excedidos de un arreglo plano a uno agrupado
        // por NP ({np_id, items: ItemExcedido[]}[], ver lib/np-multi-oc.ts) — esta
        // tabla nunca se actualizó y asumía el formato plano antiguo, lo que
        // producía un TypeError no capturado en render (i.descripcion undefined)
        // para cualquier OC enlazada a NP que disparara sobrecompra. Se aplana
        // aquí para no perder el contexto de "por cuál NP" en el resto del cambio.
        const grupos = (data.items_excedidos ?? []) as { np_id: string; items: ItemExcedido[] }[]
        setSobrecompraEdit({ items_excedidos: grupos.flatMap(g => g.items) })
        return
      }
      if (data.success) { setEditando(false); cargar() }
      else setErrorEdit(mensajeErrorGuardar(data))
    } catch { setErrorEdit('Error de conexión') }
    finally  { setGuardando(false) }
  }

  async function handleCancelar() {
    if (!motivoCancelar.trim()) { setErrCancelar('El motivo es requerido'); return }
    setCancelando(true); setErrCancelar('')
    try {
      const res = await fetch(`/api/compras/ordenes/${id}/cancelar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo: motivoCancelar }),
      })
      const data = await res.json()
      if (data.success) {
        setModalCancelar(false)
        setMotivoCancelar('')
        cargar()
      } else {
        setErrCancelar(data.error || 'Error al cancelar')
      }
    } catch { setErrCancelar('Error de conexión') }
    finally { setCancelando(false) }
  }

  // Spec: HU-047 CA-02 — genera un Documento de Ingreso adicional con las
  // líneas/cantidades que Bodega marcó como recibidas en este envío. No
  // bloquea por exceder el saldo visible (RN-04/CA-05) — solo el backend
  // decide si bloquear (RN-03: nada pendiente en ninguna línea elegida).
  async function handleGenerarRecepcion() {
    const lineas = Object.entries(cantidadesRecepcion)
      .map(([item_oc_id, cant]) => ({ item_oc_id, cantidad: Number(cant) }))
      .filter((l) => l.cantidad > 0)
    if (lineas.length === 0) { setErrRecepcion('Ingresa al menos una cantidad mayor a 0'); return }
    if (!bodegaIdRecepcion) { setErrRecepcion('Selecciona la bodega donde ingresa esta recepción'); return }

    setGenerandoRecepcion(true); setErrRecepcion('')
    try {
      const res = await fetch(`/api/compras/ordenes/${id}/recepciones`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lineas, bodega_id: bodegaIdRecepcion }),
      })
      const data = await res.json()
      if (res.ok) {
        setModalRecepcion(false)
        setCantidadesRecepcion({})
        setBodegaIdRecepcion('')
        cargar()
      } else {
        setErrRecepcion(data.error || 'Error al generar la recepción')
      }
    } catch { setErrRecepcion('Error de conexión') }
    finally { setGenerandoRecepcion(false) }
  }

  async function handleCambiarEstado() {
    if (!nuevoEstado || nuevoEstado === oc?.estado_oc) return
    setGuardandoEstado(true); setErrCambiarEstado('')
    try {
      const res  = await fetch(`/api/compras/ordenes/${id}/estado`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ estado: nuevoEstado }),
      })
      const data = await res.json()
      if (data.success) {
        // Fix: si quedaba una sesión de edición abierta (p.ej. un "Guardar
        // Cambios" anterior rechazado con 409 porque el estado ya había
        // avanzado) esta acción NO la cerraba — el botón "Editar" seguía
        // oculto (solo se muestra con !editando) aunque el estado ya
        // estuviera de vuelta en "en_proceso", dando la falsa impresión de
        // que el botón desapareció. Se fuerza una vista de detalle limpia.
        setCambiandoEstado(false); setEditando(false); setErrorEdit(''); cargar()
      } else {
        setErrCambiarEstado(data.error || 'Error al cambiar el estado')
      }
    } catch { setErrCambiarEstado('Error de conexión') }
    finally { setGuardandoEstado(false) }
  }

  async function handleEnviarAprobacion() {
    setEnviando(true); setMsgEnvio(''); setErrEnvio('')
    try {
      const res  = await fetch(`/api/compras/ordenes/${id}/enviar-aprobacion`, { method: 'POST' })
      const data = await res.json()
      if (data.success) { setMsgEnvio(`OC ${data.numero_oc ?? ''} enviada a aprobación de ${data.aprobador}`); cargar() }
      else setErrEnvio(data.message || data.error || 'Error al enviar')
    } catch { setErrEnvio('Error de conexión') }
    finally   { setEnviando(false) }
  }

  async function handleAprobar(accion: 'aprobar' | 'rechazar') {
    setAprobando(true); setMsgAprobacion(''); setErrAprobacion('')
    try {
      const res  = await fetch(`/api/compras/ordenes/${id}/aprobar`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ accion, motivo: motivoRechazo || undefined }),
      })
      const data = await res.json()
      if (data.success) {
        setMsgAprobacion(accion === 'aprobar' ? 'OC aprobada correctamente' : 'OC rechazada')
        setMotivoRechazo('')
        cargar()
      } else setErrAprobacion(data.error || 'Error')
    } catch { setErrAprobacion('Error de conexión') }
    finally   { setAprobando(false) }
  }

  if (cargando) return <div className="min-h-screen flex items-center justify-center text-slate-400">Cargando...</div>
  if (errorMsg || !oc) return (
    <div className="min-h-screen flex items-center justify-center text-slate-500">
      <div className="text-center space-y-3">
        <p>{errorMsg || 'OC no encontrada'}</p>
        <Link href="/compras/ordenes" className="text-blue-600 text-sm hover:underline">← Volver</Link>
      </div>
    </div>
  )

  const totalOC = items.reduce((acc, i) => acc + (Number(i.cantidad) || 0) * (Number(i.precio_unitario) || 0), 0)
  const ivaOC   = totalOC * 0.15

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Header */}
      <div className="page-header px-6 py-4">
        <div className="max-w-5xl mx-auto flex items-center justify-between">
          <div>
            <Link href="/compras/ordenes" className="text-blue-300 text-xs hover:text-white">← Órdenes de Compra</Link>
            <h1 className="text-xl font-bold mt-1">
              {formatNumeroOc(oc.numero_oc)}
              {/* Spec: SC-016 RN-07 — alerta de 30+ días en_proceso */}
              {oc.estado_oc === 'en_proceso' &&
                Math.floor((Date.now() - new Date(oc.created_at).getTime()) / 86400000) >= 30 && (
                <span className="ml-2 text-xs font-semibold text-red-300 align-middle">⚠ 30+ días en proceso</span>
              )}
            </h1>
            {oc.nota_pedido_id && oc.numero_np ? (
              <p className="text-blue-300 text-xs mt-0.5">
                Originada de{' '}
                <Link href={`/compras/${oc.nota_pedido_id}`} className="underline hover:text-white">{oc.numero_np}</Link>
              </p>
            ) : oc.nps_origen && oc.nps_origen.length > 0 ? (
              // Spec: HU-016 Decisión 3 — OC consolidada (2+ NPs), sin una NP "principal"
              <p className="text-blue-300 text-xs mt-0.5">
                Originada de:{' '}
                {oc.nps_origen.map((np, idx) => (
                  <span key={np.id}>
                    <Link href={`/compras/${np.id}`} className="underline hover:text-white">{np.numero}</Link>
                    {idx < oc.nps_origen!.length - 1 ? ', ' : ''}
                  </span>
                ))}
              </p>
            ) : null}
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            {/* Spec: botones PDF y Excel solo para OCs aprobadas */}
            {oc.estado_oc === 'aprobada' && (
              <>
                <a href={`/api/compras/ordenes/${id}/pdf`} download>
                  <Button className="bg-white/10 hover:bg-white/20 text-white text-sm border border-white/30">
                    ⬇ PDF
                  </Button>
                </a>
                <a href={`/api/compras/ordenes/${id}/excel`} download>
                  <Button className="bg-white/10 hover:bg-white/20 text-white text-sm border border-white/30">
                    ⬇ Excel
                  </Button>
                </a>
              </>
            )}
            <span className={`inline-flex items-center px-3 py-1 rounded-full text-sm font-medium ${ESTADO_BADGE[oc.estado_oc] ?? 'bg-slate-100 text-slate-700'}`}>
              {ESTADO_LABEL[oc.estado_oc] ?? oc.estado_oc}
            </span>
            {!editando && oc.estado_oc === 'en_proceso' && (
              <Button onClick={iniciarEdicion} className="bg-white/10 hover:bg-white/20 text-white text-sm">
                Editar
              </Button>
            )}
          </div>
        </div>
      </div>

      <div className="max-w-5xl mx-auto px-6 py-6 space-y-6">

        {/* Cambio de estado */}
        <Card>
          <CardContent className="pt-4 pb-4">
            <div className="flex items-center gap-3 flex-wrap justify-between">
              <div className="flex items-center gap-3 flex-wrap">
                <span className="text-sm font-medium text-slate-700">Estado:</span>
                {!cambiandoEstado ? (
                  <>
                    <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium ${ESTADO_BADGE[oc.estado_oc] ?? ''}`}>
                      {ESTADO_LABEL[oc.estado_oc] ?? oc.estado_oc}
                    </span>
                    {/* Fix: deshabilitado mientras hay una sesión de edición abierta —
                        cambiar el estado desde aquí invalidaba a mitad de camino el
                        "Guardar Cambios" que el usuario ya tenía abierto más abajo
                        (409 "Solo se pueden editar OCs en estado En Proceso"), sin
                        avisarle que la causa fue este mismo botón. */}
                    <button
                      onClick={() => setCambiandoEstado(true)}
                      disabled={editando}
                      title={editando ? 'Termina o cancela la edición en curso antes de cambiar el estado' : undefined}
                      className="text-xs text-blue-600 hover:underline disabled:text-slate-300 disabled:no-underline disabled:cursor-not-allowed"
                    >
                      Cambiar estado
                    </button>
                  </>
                ) : (
                  <>
                    <select value={nuevoEstado} onChange={e => setNuevoEstado(e.target.value)}
                      className="h-8 rounded-md border border-input bg-background px-2 text-sm">
                      {ESTADOS.map(e => <option key={e} value={e}>{ESTADO_LABEL[e]}</option>)}
                    </select>
                    <Button onClick={handleCambiarEstado} disabled={guardandoEstado || nuevoEstado === oc.estado_oc} className="h-8 btn-primary text-sm">
                      {guardandoEstado ? 'Guardando...' : 'Confirmar'}
                    </Button>
                    <button onClick={() => { setCambiandoEstado(false); setNuevoEstado(oc.estado_oc); setErrCambiarEstado('') }} className="text-xs text-slate-500 hover:underline">Cancelar</button>
                  </>
                )}
                {errCambiarEstado && <span className="text-xs text-red-600">{errCambiarEstado}</span>}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {/* Enviar a aprobación */}
                {oc.estado_oc === 'en_proceso' &&
                 ['compras', 'admin', 'asistente_compras'].includes(rol) &&
                 (rol !== 'asistente_compras' || oc.creado_por_id === userId) && (
                  <>
                    {msgEnvio && <span className="text-xs text-green-600">{msgEnvio}</span>}
                    {errEnvio && <span className="text-xs text-red-600">{errEnvio}</span>}
                    {/* Spec: SC-016 Decisión 4/RN-03 — relabel "Enviar a Aprobación" →
                        "Emitir OC"; mismo endpoint, ahora asigna numero_oc si faltaba.
                        Fix: deshabilitado mientras `editando` es true — misma razón
                        que "Cambiar estado" arriba, evita invalidar a mitad de camino
                        un "Guardar Cambios" abierto. */}
                    <Button
                      onClick={handleEnviarAprobacion}
                      disabled={enviando || editando}
                      title={editando ? 'Termina o cancela la edición en curso antes de emitir la OC' : undefined}
                      className="h-8 btn-primary text-sm"
                    >
                      {enviando ? 'Emitiendo...' : 'Emitir OC'}
                    </Button>
                  </>
                )}
                {/* Cancelar OC */}
                {!['cancelada', 'rechazada'].includes(oc.estado_oc) &&
                 ['compras', 'admin'].includes(rol) && (
                  <Button
                    onClick={() => { setMotivoCancelar(''); setErrCancelar(''); setModalCancelar(true) }}
                    disabled={editando}
                    title={editando ? 'Termina o cancela la edición en curso antes de cancelar la OC' : undefined}
                    variant="outline"
                    className="h-8 text-sm border-red-300 text-red-600 hover:bg-red-50"
                  >
                    ✕ Cancelar OC
                  </Button>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Modal cancelación OC */}
        {modalCancelar && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
            <div className="bg-white rounded-xl shadow-xl p-6 w-full max-w-md mx-4 space-y-4">
              <h2 className="text-base font-bold text-red-700">Cancelar Orden de Compra</h2>
              <p className="text-sm text-slate-600">
                Esta acción cancelará la OC <span className="font-semibold">{formatNumeroOc(oc.numero_oc)}</span> y liberará
                las unidades comprometidas en la NP de origen. Es una acción permanente.
              </p>
              {oc.estado_oc === 'aprobada' && (
                <p className="text-xs bg-amber-50 border border-amber-200 text-amber-700 rounded px-3 py-2">
                  ⚠️ Esta OC está <strong>Aprobada</strong>. La cancelación revertirá la NP a "Aprobada"
                  si su cobertura baja del 100%.
                </p>
              )}
              <div>
                <label className="text-xs font-medium text-slate-700 block mb-1">
                  Motivo de cancelación <span className="text-red-500">*</span>
                </label>
                <textarea
                  value={motivoCancelar}
                  onChange={e => setMotivoCancelar(e.target.value)}
                  rows={3}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-red-300"
                  placeholder="Describe el motivo de la cancelación..."
                />
              </div>
              {errCancelar && (
                <p className="text-red-600 text-xs bg-red-50 border border-red-200 rounded px-3 py-2">{errCancelar}</p>
              )}
              <div className="flex gap-3">
                <Button variant="outline" className="flex-1" onClick={() => setModalCancelar(false)} disabled={cancelando}>
                  Volver
                </Button>
                <Button
                  className="flex-1 bg-red-600 hover:bg-red-700 text-white"
                  onClick={handleCancelar}
                  disabled={cancelando}
                >
                  {cancelando ? 'Cancelando...' : 'Confirmar Cancelación'}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Aprobar / Rechazar */}
        {((oc.estado_oc === 'en_aprobacion_compras' && ['compras', 'admin'].includes(rol)) ||
          (oc.estado_oc === 'en_aprobacion_gerencia' && ['gerencia', 'admin'].includes(rol))) && (
          <Card className="border-amber-300 bg-amber-50">
            <CardHeader className="pb-2 pt-4">
              <CardTitle className="text-base text-amber-800">
                Aprobación Requerida — {oc.estado_oc === 'en_aprobacion_compras' ? 'Compras' : 'Gerencia'}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm text-slate-700">
                Total OC: <span className="font-bold">${Number(oc.valor_total).toFixed(2)}</span>
                {' · '}Proveedor: <span className="font-medium">{oc.proveedor}</span>
              </p>
              <div>
                <Label className="text-xs">Notas / Motivo de rechazo (opcional)</Label>
                <Textarea value={motivoRechazo} onChange={e => setMotivoRechazo(e.target.value)}
                  className="mt-1 text-sm min-h-[60px]" placeholder="Agregar comentario..." />
              </div>
              {errAprobacion && <p className="text-red-600 text-xs bg-red-50 border border-red-200 rounded px-3 py-2">{errAprobacion}</p>}
              {msgAprobacion && <p className="text-green-600 text-xs bg-green-50 border border-green-200 rounded px-3 py-2">{msgAprobacion}</p>}
              <div className="flex gap-3">
                <Button onClick={() => handleAprobar('aprobar')} disabled={aprobando} className="btn-primary">
                  {aprobando ? 'Procesando...' : 'Aprobar OC'}
                </Button>
                <Button onClick={() => handleAprobar('rechazar')} disabled={aprobando} variant="outline" className="text-red-600 border-red-300 hover:bg-red-50">
                  {aprobando ? 'Procesando...' : 'Rechazar OC'}
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Aviso OC cancelada */}
        {oc.estado_oc === 'cancelada' && (
          <div className="border border-red-200 bg-red-50 rounded-lg px-4 py-3 text-sm text-red-800 space-y-1">
            <p className="font-semibold">✕ Orden de Compra Cancelada</p>
            {oc.motivo_cancelacion && (
              <p className="text-xs text-red-700">Motivo: {oc.motivo_cancelacion}</p>
            )}
          </div>
        )}

        {/* Vista detalle */}
        {!editando && (
          <>
            {/* Bloque proveedor (snapshot) */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base text-slate-700">Datos del Proveedor</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-sm">
                  <div className="sm:col-span-2">
                    <p className="text-xs text-slate-500">Nombre / Razón Social</p>
                    <p className="font-medium">{oc.proveedor}</p>
                  </div>
                  <div><p className="text-xs text-slate-500">RUC</p><p className="font-mono">{oc.proveedor_ruc ?? '—'}</p></div>
                  <div><p className="text-xs text-slate-500">Dirección</p><p>{oc.proveedor_direccion ?? '—'}</p></div>
                  <div><p className="text-xs text-slate-500">Contacto</p><p>{oc.proveedor_contacto ?? '—'}</p></div>
                  <div><p className="text-xs text-slate-500">Teléfono</p><p>{oc.proveedor_telefono ?? '—'}</p></div>
                  <div><p className="text-xs text-slate-500">Email</p><p>{oc.proveedor_email ?? '—'}</p></div>
                </div>
              </CardContent>
            </Card>

            {/* Bloque FACTURAR A (empresa) */}
            {empresa && (
              <Card className="bg-slate-50">
                <CardHeader className="pb-2 pt-4">
                  <CardTitle className="text-xs text-slate-500 uppercase tracking-wide">Facturar A</CardTitle>
                </CardHeader>
                <CardContent className="pt-0">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
                    <div className="sm:col-span-2">
                      <p className="text-xs text-slate-500">Razón Social</p>
                      <p className="font-medium">{empresa.razon_social}</p>
                    </div>
                    <div><p className="text-xs text-slate-500">RUC</p><p className="font-mono">{empresa.ruc ?? '—'}</p></div>
                    <div><p className="text-xs text-slate-500">Dirección</p><p>{empresa.direccion ?? '—'}</p></div>
                    <div><p className="text-xs text-slate-500">Contacto</p><p>{empresa.contacto ?? '—'}</p></div>
                    <div><p className="text-xs text-slate-500">Teléfono</p><p>{empresa.telefono ?? '—'}</p></div>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Datos de la orden */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base text-slate-700">Datos de la Orden</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-sm">
                  <div><p className="text-xs text-slate-500">Número OC</p><p className="font-mono font-medium">{formatNumeroOc(oc.numero_oc)}</p></div>
                  {oc.numero_cotizacion && <div><p className="text-xs text-slate-500">N° Cotización</p><p className="font-medium">{oc.numero_cotizacion}</p></div>}
                  <div><p className="text-xs text-slate-500">Fecha OC</p><p className="font-medium">{oc.fecha_oc ? new Date(oc.fecha_oc).toLocaleDateString('es-VE', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}</p></div>
                  <div><p className="text-xs text-slate-500">Área</p><p className="font-medium">{oc.area ?? '—'}</p></div>
                  <div><p className="text-xs text-slate-500">Tipo de Compra</p><p className="font-medium capitalize">{oc.tipo_compra ?? '—'}</p></div>
                  <div><p className="text-xs text-slate-500">Centro de Costo</p><p className="font-medium">{oc.centro_costo ?? '—'}</p></div>
                  <div><p className="text-xs text-slate-500">Tipo de Pago</p><p className="font-medium capitalize">{oc.tipo_pago ?? '—'}</p></div>
                  <div><p className="text-xs text-slate-500">N° Factura</p><p className="font-medium">{oc.numero_factura ?? '—'}</p></div>
                  <div><p className="text-xs text-slate-500">Fecha Factura</p><p className="font-medium">{oc.fecha_factura ? new Date(oc.fecha_factura).toLocaleDateString('es-VE', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}</p></div>
                  <div><p className="text-xs text-slate-500">Banco</p><p className="font-medium">{oc.banco ?? '—'}</p></div>
                  <div><p className="text-xs text-slate-500">Días Crédito</p><p className="font-medium">{oc.dias_credito}</p></div>
                  <div><p className="text-xs text-slate-500">Fecha Vencimiento</p><p className="font-medium">{oc.fecha_vencimiento ? new Date(oc.fecha_vencimiento).toLocaleDateString('es-VE', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}</p></div>
                  <div><p className="text-xs text-slate-500">Mes de Pago</p><p className="font-medium">{oc.mes_pago ?? '—'}</p></div>
                  {oc.creado_por_nombre && <div><p className="text-xs text-slate-500">Preparado por</p><p className="font-medium">{oc.creado_por_nombre}</p></div>}
                  {oc.aprobado_por_nombre && <div><p className="text-xs text-slate-500">Aprobado por</p><p className="font-medium">{oc.aprobado_por_nombre}</p></div>}
                </div>
                {oc.descripcion_oc && (
                  <div className="mt-4 bg-slate-50 rounded-md p-3 text-sm">
                    <p className="text-xs text-slate-500 mb-1">DESCRIPCIÓN</p>
                    <p>{oc.descripcion_oc}</p>
                  </div>
                )}
                {oc.condiciones_minimas && (
                  <div className="mt-3 bg-amber-50 border border-amber-200 rounded-md p-3 text-sm">
                    <p className="text-xs text-slate-500 mb-1 font-semibold uppercase">Condiciones Mínimas para Proveedores</p>
                    <p className="text-slate-700">{oc.condiciones_minimas}</p>
                  </div>
                )}
                {/* Totales con IVA */}
                <div className="mt-4 bg-slate-50 rounded-md p-3 text-sm flex flex-col gap-1">
                  <div className="flex justify-between"><span className="text-slate-500">Subtotal</span><span className="font-medium">${Number(oc.valor_total).toFixed(2)}</span></div>
                  <div className="flex justify-between"><span className="text-slate-500">IVA 15%</span><span className="font-medium">${ivaOC.toFixed(2)}</span></div>
                  <div className="flex justify-between"><span className="text-slate-500">Total con IVA</span><span className="font-medium">${(Number(oc.valor_total) + ivaOC).toFixed(2)}</span></div>
                  <div className="flex justify-between border-t pt-1 mt-1"><span className="text-slate-500">Retención</span><span className="font-medium text-red-600">- ${Number(oc.valor_retenido).toFixed(2)}</span></div>
                  <div className="flex justify-between border-t pt-1 mt-1"><span className="font-semibold">Valor a Pagar</span><span className="font-bold text-blue-700">${Number(oc.valor_a_pagar).toFixed(2)}</span></div>
                </div>
              </CardContent>
            </Card>

            {/* Ítems */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base text-slate-700">Ítems</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-xs text-slate-500 uppercase">
                        <th className="text-left py-2 pr-3">#</th>
                        <th className="text-left py-2 pr-3">Tipo</th>
                        <th className="text-left py-2 pr-3">Código</th>
                        <th className="text-left py-2 pr-3">Descripción</th>
                        <th className="text-left py-2 pr-3">Info Adicional</th>
                        <th className="text-center py-2 pr-3">Cantidad</th>
                        <th className="text-right py-2 pr-3">P. Unit.</th>
                        <th className="text-right py-2 pr-3">Total</th>
                        <th className="text-left py-2 pr-3">Fecha Entrega</th>
                        <th className="text-left py-2 pr-3">Justificación Cantidad</th>
                        <th className="text-left py-2">NP Origen</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map(item => (
                        <tr key={item.id} className="border-b last:border-0">
                          <td className="py-2 pr-3 text-slate-500">{item.linea}</td>
                          <td className="py-2 pr-3 text-xs text-slate-500">{item.tipo ?? '—'}</td>
                          <td className="py-2 pr-3 font-mono text-xs text-slate-400">{item.codigo || '—'}</td>
                          <td className="py-2 pr-3">{item.descripcion}</td>
                          <td className="py-2 pr-3 text-xs text-slate-500">{item.informacion_adicional ?? '—'}</td>
                          <td className="py-2 pr-3 text-center">{item.cantidad} {item.unidad}</td>
                          <td className="py-2 pr-3 text-right">${Number(item.precio_unitario).toFixed(2)}</td>
                          <td className="py-2 pr-3 text-right font-medium">${((Number(item.cantidad) || 0) * (Number(item.precio_unitario) || 0)).toFixed(2)}</td>
                          <td className="py-2 pr-3 text-xs text-slate-500">{item.fecha_entrega ? new Date(item.fecha_entrega).toLocaleDateString('es-VE', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}</td>
                          <td className="py-2 pr-3 text-xs text-slate-500">{item.justificacion_cantidad ?? '—'}</td>
                          {/* Spec: SC-015 — enlace solo en pantalla (RN-02) */}
                          <td className="py-2 text-xs">
                            {item.np_numero
                              ? <Link href={`/compras/${item.np_id}`} className="text-teal-700 hover:underline">{item.np_numero} / L{item.np_linea}</Link>
                              : <span className="text-slate-400">—</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-slate-50">
                        <td colSpan={8} className="py-2 pr-3 text-right font-semibold">Subtotal</td>
                        <td className="py-2 pr-3 text-right font-bold text-blue-700">${totalOC.toFixed(2)}</td>
                        <td></td>
                        <td></td>
                      </tr>
                      <tr className="bg-slate-50">
                        <td colSpan={8} className="py-1 pr-3 text-right text-slate-500 text-xs">IVA 15%</td>
                        <td className="py-1 pr-3 text-right text-slate-500 text-xs">${ivaOC.toFixed(2)}</td>
                        <td></td>
                        <td></td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </CardContent>
            </Card>

            {/* Spec: HU-047 CA-04 — Trazabilidad de Recepción */}
            {coberturaRecepcion && coberturaRecepcion.por_item.length > 0 && (
              <Card>
                <CardHeader className="pb-3">
                  <div className="flex items-center justify-between">
                    <CardTitle className="text-base text-slate-700 flex items-center gap-2">
                      Trazabilidad de Recepción
                      {coberturaRecepcion.oc_recibida_100 && (
                        <span className="text-xs font-normal bg-green-100 text-green-700 px-2 py-0.5 rounded">100% recibida</span>
                      )}
                    </CardTitle>
                    {!coberturaRecepcion.oc_recibida_100 && ['bodega', 'asistente_compras', 'compras', 'admin'].includes(rol) && (
                      <Button size="sm" variant="outline" onClick={() => setModalRecepcion(true)}>
                        + Generar recepción adicional
                      </Button>
                    )}
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b text-xs text-slate-500 uppercase">
                          <th className="text-left py-2 pr-3">Línea</th>
                          <th className="text-left py-2 pr-3">Descripción</th>
                          <th className="text-center py-2 pr-3">Comprado</th>
                          <th className="text-center py-2 pr-3">Recibido</th>
                          <th className="text-center py-2 pr-3">Saldo</th>
                          <th className="text-center py-2">%</th>
                        </tr>
                      </thead>
                      <tbody>
                        {coberturaRecepcion.por_item.map((it) => (
                          <tr key={it.item_oc_id} className="border-b last:border-0">
                            <td className="py-2 pr-3 text-slate-500">{it.linea}</td>
                            <td className="py-2 pr-3">{it.descripcion}</td>
                            <td className="py-2 pr-3 text-center">{it.cantidad_comprada}</td>
                            <td className="py-2 pr-3 text-center">
                              {it.cantidad_recibida}
                              {it.sobre_recepcion && (
                                <span className="ml-1 text-xs text-amber-600" title="Recibido excede lo comprado">⚠ excedido</span>
                              )}
                            </td>
                            <td className="py-2 pr-3 text-center">{it.saldo}</td>
                            <td className="py-2 text-center">
                              <div className="flex items-center gap-2">
                                <div className="w-16 h-1.5 bg-slate-200 rounded-full overflow-hidden">
                                  <div
                                    className={`h-full ${it.saldo <= 0 ? 'bg-green-500' : it.porcentaje > 0 ? 'bg-amber-500' : 'bg-red-400'}`}
                                    style={{ width: `${it.porcentaje}%` }}
                                  />
                                </div>
                                <span className="text-xs text-slate-500">{it.porcentaje.toFixed(0)}%</span>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Spec: Historial de Estados — bitácora de la OC */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base text-slate-700">Historial de Estados</CardTitle>
              </CardHeader>
              <CardContent>
                {historial.length === 0 ? (
                  <p className="text-slate-400 text-sm">Sin historial registrado.</p>
                ) : (
                  <div className="space-y-0">
                    {historial.map((h, i) => {
                      const nota = notaAuditoriaOC(h)
                      return (
                        <div key={h.id} className="flex gap-4">
                          <div className="flex flex-col items-center">
                            <div className="w-8 h-8 rounded-full bg-white border-2 border-slate-200 flex items-center justify-center text-sm shrink-0">
                              {HISTORIAL_ICON[h.accion] ?? '•'}
                            </div>
                            {i < historial.length - 1 && <div className="w-0.5 flex-1 bg-slate-200 my-1" />}
                          </div>
                          <div className="pb-4 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${HISTORIAL_BADGE[h.accion] ?? 'bg-slate-100 text-slate-700'}`}>
                                {HISTORIAL_LABEL[h.accion] ?? h.accion.replace(/_/g, ' ')}
                              </span>
                              <span className="text-xs text-slate-400">
                                {new Date(h.created_at).toLocaleString('es-VE', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                              </span>
                            </div>
                            {(h.usuario_nombre || h.usuario_email) && (
                              <p className="text-xs text-slate-500 mt-0.5">{h.usuario_nombre}{h.usuario_email ? ` · ${h.usuario_email}` : ''}</p>
                            )}
                            {nota && <p className="text-sm text-slate-700 mt-1">{nota}</p>}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        )}

        {/* Spec: HU-047 CA-02 — modal Generar recepción adicional */}
        {modalRecepcion && coberturaRecepcion && (
          <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
            <Card className="max-w-lg w-full overflow-visible">
              <CardHeader>
                <CardTitle className="text-base">Generar recepción adicional</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-xs text-slate-500">
                  Ingresa la cantidad que llegó en este envío para cada línea con saldo pendiente.
                </p>
                <ComboConAlta
                  label="Bodega"
                  value={bodegaIdRecepcion}
                  onChange={setBodegaIdRecepcion}
                  opciones={bodegasRecepcion}
                  onCreado={(nuevo) => setBodegasRecepcion((prev) => [...prev, nuevo])}
                  crearEndpoint="/api/compras/bodega/bodegas"
                  construirBody={(nombre, extra) => ({ nombre, codigo: extra.codigo, referencia: extra.referencia || null })}
                  camposExtra={[{ key: 'codigo', label: 'Código', requerido: true }, { key: 'referencia', label: 'Referencia (opcional)' }]}
                />
                {coberturaRecepcion.por_item.filter((it) => it.saldo > 0).map((it) => (
                  <div key={it.item_oc_id} className="flex items-center justify-between gap-3">
                    <div className="text-sm">
                      <div className="font-medium">{it.descripcion}</div>
                      <div className="text-xs text-slate-500">Saldo pendiente: {it.saldo} de {it.cantidad_comprada}</div>
                    </div>
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      className="w-28"
                      placeholder="0"
                      value={cantidadesRecepcion[it.item_oc_id] ?? ''}
                      onChange={(e) => setCantidadesRecepcion((prev) => ({ ...prev, [it.item_oc_id]: e.target.value }))}
                    />
                  </div>
                ))}
                {errRecepcion && <p className="text-xs text-red-600">{errRecepcion}</p>}
                <div className="flex justify-end gap-2 pt-2">
                  <Button variant="outline" size="sm" onClick={() => { setModalRecepcion(false); setErrRecepcion(''); setBodegaIdRecepcion('') }}>Cancelar</Button>
                  <Button size="sm" onClick={handleGenerarRecepcion} disabled={generandoRecepcion}>
                    {generandoRecepcion ? 'Generando...' : 'Generar recepción'}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {/* Formulario de edición */}
        {editando && (
          <Card className="border-blue-200">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base text-blue-800">Editando {formatNumeroOc(oc.numero_oc)}</CardTitle>
                <button onClick={() => setEditando(false)} className="text-xs text-slate-500 hover:underline">Cancelar</button>
              </div>
            </CardHeader>
            <CardContent className="space-y-6">

              {/* Ítems */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <p className="text-sm font-medium text-slate-700">Ítems</p>
                  <div className="flex gap-3">
                    {/* Spec: SC-016 — "Agregar líneas de NP" (Mejora 3, función 4) */}
                    <button type="button" onClick={() => setSelectorNPAbierto(true)} className="text-xs text-blue-600 hover:underline font-medium">+ Agregar líneas de NP</button>
                    <button type="button" onClick={agregarItem} className="text-xs text-blue-600 hover:underline font-medium">+ Agregar ítem</button>
                  </div>
                </div>
                <div className="space-y-2">
                  {itemsEdit.map((item, i) => (
                    <div key={i} className="border rounded-lg p-3 bg-slate-50 space-y-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-slate-400 font-medium w-5 shrink-0">{i + 1}</span>
                        <div className="flex-1">
                          <div className="flex items-center justify-between">
                            <Label className="text-xs text-slate-500">Descripción *</Label>
                            <a href="/compras/inventario/nuevo" target="_blank" rel="noopener noreferrer"
                              className="text-xs text-blue-600 hover:underline">¿No existe? Crear ítem →</a>
                          </div>
                          <InventarioSearch
                            value={String(item.descripcion)}
                            onChange={val => setItemEdit(i, 'descripcion', val)}
                            onSelect={inv => setItemsEdit(prev => prev.map((it, idx) => idx === i ? {
                              ...it,
                              descripcion:     inv.descripcion,
                              codigo:          inv.codigo,
                              precio_unitario: inv.costo_unitario > 0 ? String(inv.costo_unitario) : String(it.precio_unitario),
                            } : it))}
                          />
                        </div>
                        {itemsEdit.length > 1 && (
                          <button type="button" onClick={() => eliminarItem(i)} className="text-red-400 hover:text-red-600 text-sm mt-4 shrink-0">✕</button>
                        )}
                      </div>
                      <div className="flex items-end gap-2 flex-wrap pl-7">
                        <div>
                          <Label className="text-xs text-slate-500">Tipo</Label>
                          <select value={item.tipo ?? ''} onChange={e => setItemEdit(i, 'tipo', e.target.value || null)}
                            className="mt-0.5 h-7 rounded-md border border-input bg-background px-1 text-xs w-24 block">
                            <option value="">—</option>
                            {TIPOS_ITEM.map(t => <option key={t} value={t}>{t}</option>)}
                          </select>
                        </div>
                        <div>
                          <Label className="text-xs text-slate-500">Código</Label>
                          <Input value={String(item.codigo)} onChange={e => setItemEdit(i, 'codigo', e.target.value)} className="h-7 text-xs font-mono w-28 mt-0.5" placeholder="AL-I-0000" />
                        </div>
                        <div>
                          <Label className="text-xs text-slate-500">Unidad</Label>
                          <select value={item.unidad} onChange={e => setItemEdit(i, 'unidad', e.target.value)} className="mt-0.5 h-7 rounded-md border border-input bg-background px-1 text-xs w-16 block">
                            {unidades.map(u => <option key={u} value={u}>{u}</option>)}
                          </select>
                        </div>
                        <div>
                          <Label className="text-xs text-slate-500">Cantidad</Label>
                          <Input type="number" step="0.01" min="0" value={String(item.cantidad)} onChange={e => setItemEdit(i, 'cantidad', e.target.value)} className="h-7 text-xs w-20 mt-0.5" />
                        </div>
                        <div>
                          <Label className="text-xs text-slate-500">P. Unit. USD</Label>
                          <Input type="number" step="0.01" min="0" value={String(item.precio_unitario)} onChange={e => setItemEdit(i, 'precio_unitario', e.target.value)} className="h-7 text-xs w-24 mt-0.5" />
                        </div>
                        <div>
                          <Label className="text-xs text-slate-500">Fecha Entrega</Label>
                          <Input type="date" value={item.fecha_entrega ?? ''} onChange={e => setItemEdit(i, 'fecha_entrega', e.target.value || null)} className="h-7 text-xs w-32 mt-0.5" />
                        </div>
                        <div className="ml-auto text-right">
                          <Label className="text-xs text-slate-500">Total</Label>
                          <p className="text-sm font-bold text-blue-700 mt-0.5">
                            ${((parseFloat(String(item.cantidad)) || 0) * (parseFloat(String(item.precio_unitario)) || 0)).toFixed(2)}
                          </p>
                        </div>
                      </div>
                      <div className="pl-7">
                        <Label className="text-xs text-slate-500">Información Adicional</Label>
                        <Input value={item.informacion_adicional ?? ''} onChange={e => setItemEdit(i, 'informacion_adicional', e.target.value || null)} className="h-7 text-xs mt-0.5" placeholder="Especificaciones, notas..." />
                      </div>
                      {/* Spec: SC-015 — indicador de solo lectura, derivado en vivo del ítem de
                          NP actualmente vinculado (con fallback al dato servido por el GET) */}
                      {item.item_np_id && (() => {
                        const candidato = npItemsEdit.find(n => n.id === item.item_np_id)
                        const numero = candidato?.np_numero || item.np_numero
                        const linea  = candidato?.linea ?? item.np_linea
                        const npId   = candidato?.np_id ?? item.np_id
                        return (
                          <p className="pl-7 text-xs text-slate-500">
                            NP origen:{' '}
                            {numero
                              ? <Link href={`/compras/${npId}`} className="text-teal-700 hover:underline">{numero} / L{linea}</Link>
                              : '—'}
                          </p>
                        )
                      })()}
                      {/* CA-06: selector de ítem NP cuando hay NP origen */}
                      {npItemsEdit.length > 0 && (
                        <div className="pl-7">
                          <Label className="text-xs text-slate-500">Ítem de NP vinculado *</Label>
                          <select
                            value={item.item_np_id ?? ''}
                            onChange={e => {
                              const val = e.target.value || null
                              setItemsEdit(prev => prev.map((it, idx) => idx === i ? {
                                ...it,
                                item_np_id: val,
                                justificacion_cantidad: null,
                              } : it))
                            }}
                            className="mt-0.5 w-full h-7 rounded-md border border-input bg-background px-2 text-xs"
                          >
                            <option value="">— Selecciona el ítem de NP —</option>
                            {npItemsEdit.map(n => (
                              <option key={n.id} value={n.id}>
                                Línea {n.linea} — {n.descripcion.slice(0, 50)}{n.descripcion.length > 50 ? '…' : ''} (cant: {n.cantidad})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      {/* CA-07: justificación condicional cuando cantidad difiere de la NP */}
                      {item.item_np_id &&
                       cantidadNPMap[item.item_np_id] !== undefined &&
                       Number(item.cantidad) !== cantidadNPMap[item.item_np_id] && (
                        <div className="pl-7">
                          <Label className="text-xs text-amber-600 font-semibold">
                            Justificación de cantidad * <span className="font-normal text-slate-400">(solicitado en NP: {cantidadNPMap[item.item_np_id]})</span>
                          </Label>
                          <textarea
                            value={item.justificacion_cantidad ?? ''}
                            onChange={e => setItemEdit(i, 'justificacion_cantidad', e.target.value || null)}
                            rows={2}
                            placeholder="Explica por qué la cantidad difiere de lo solicitado en la NP..."
                            className="mt-0.5 w-full rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs resize-none focus:outline-none focus:ring-1 focus:ring-amber-400"
                          />
                        </div>
                      )}
                    </div>
                  ))}
                  <div className="flex justify-end pt-1 border-t gap-4">
                    <span className="text-sm text-slate-500">Subtotal: <span className="font-bold text-blue-700">${totalEdit.toFixed(2)}</span></span>
                    <span className="text-sm text-slate-500">IVA 15%: <span className="font-medium">${ivaEdit.toFixed(2)}</span></span>
                  </div>
                </div>
              </div>

              {/* Proveedor */}
              <div>
                <Label className="text-xs">Proveedor *</Label>
                <ProveedorSearch
                  value={form.proveedor ?? ''}
                  onChange={val => { setField('proveedor', val); setProveedorId(null); setProveedorSnap({}) }}
                  onSelect={p => {
                    setField('proveedor', p.nombre)
                    setProveedorId(p.id)
                    setProveedorSnap({ ruc: p.ruc, direccion: p.direccion, telefono: p.telefono, contacto: p.contacto, email: p.email })
                  }}
                />
                <div className="flex items-center justify-between mt-1">
                  {proveedorId
                    ? <p className="text-xs text-green-600">✓ Proveedor registrado — {proveedorSnap.ruc ? `RUC ${proveedorSnap.ruc}` : 'sin RUC'}</p>
                    : <p className="text-xs text-amber-600">Escribe para buscar en el registro de proveedores</p>
                  }
                  <a href="/compras/proveedores/nueva" target="_blank" rel="noopener noreferrer"
                    className="text-xs text-blue-600 hover:underline shrink-0 ml-2">¿No existe? Crear proveedor →</a>
                </div>
              </div>

              {/* Datos */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs">Número de OC</Label>
                  <div className="mt-1 h-8 px-3 flex items-center rounded-md border border-slate-200 bg-slate-50 text-sm font-mono text-blue-700 font-medium">{formatNumeroOc(oc.numero_oc)}</div>
                </div>
                <div>
                  <Label className="text-xs">N° Cotización</Label>
                  <Input value={form.numero_cotizacion ?? ''} onChange={e => setField('numero_cotizacion', e.target.value)} className="mt-1 h-8 text-sm" />
                </div>
                <div>
                  <Label className="text-xs">Fecha OC</Label>
                  <Input type="date" value={form.fecha_oc ?? ''} onChange={e => setField('fecha_oc', e.target.value)} className="mt-1 h-8 text-sm" />
                </div>
                <div>
                  <Label className="text-xs">Área</Label>
                  <select value={form.area ?? ''} onChange={e => setField('area', e.target.value)} className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2 text-sm">
                    <option value="">Selecciona...</option>
                    {areas.map(a => <option key={a.id} value={a.nombre}>{a.nombre}</option>)}
                  </select>
                </div>
                <div>
                  <Label className="text-xs">Tipo de Compra</Label>
                  <select value={form.tipo_compra ?? ''} onChange={e => setField('tipo_compra', e.target.value)} className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2 text-sm">
                    <option value="">Selecciona...</option>
                    <option value="bienes">Bienes</option>
                    <option value="servicios">Servicios</option>
                    <option value="obra">Obra</option>
                  </select>
                </div>
                <div>
                  <Label className="text-xs">Centro de Costo</Label>
                  <Input value={form.centro_costo ?? ''} onChange={e => setField('centro_costo', e.target.value)} className="mt-1 h-8 text-sm" />
                </div>
                <div>
                  <Label className="text-xs">Tipo de Pago</Label>
                  <select value={form.tipo_pago ?? ''} onChange={e => setField('tipo_pago', e.target.value)} className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2 text-sm">
                    <option value="">Selecciona...</option>
                    <option value="contado">Contado</option>
                    <option value="credito">Crédito</option>
                    <option value="anticipado">Anticipado</option>
                  </select>
                </div>
                <div>
                  <Label className="text-xs">Número de Factura</Label>
                  <Input value={form.numero_factura ?? ''} onChange={e => setField('numero_factura', e.target.value)} className="mt-1 h-8 text-sm" />
                </div>
                <div>
                  <Label className="text-xs">Fecha Factura</Label>
                  <Input type="date" value={form.fecha_factura ?? ''} onChange={e => setField('fecha_factura', e.target.value)} className="mt-1 h-8 text-sm" />
                </div>
                <div>
                  <Label className="text-xs">Valor Retenido USD</Label>
                  <Input type="number" step="0.01" value={form.valor_retenido ?? '0'} onChange={e => setField('valor_retenido', e.target.value)} className="mt-1 h-8 text-sm" />
                </div>
                <div>
                  <Label className="text-xs">Banco</Label>
                  <Input value={form.banco ?? ''} onChange={e => setField('banco', e.target.value)} className="mt-1 h-8 text-sm" />
                </div>
                <div>
                  <Label className="text-xs">Días Crédito</Label>
                  <Input type="number" value={form.dias_credito ?? '0'} onChange={e => setField('dias_credito', e.target.value)} className="mt-1 h-8 text-sm" />
                </div>
                <div>
                  <Label className="text-xs">Fecha Vencimiento</Label>
                  <Input type="date" value={form.fecha_vencimiento ?? ''} onChange={e => setField('fecha_vencimiento', e.target.value)} className="mt-1 h-8 text-sm" />
                </div>
                <div>
                  <Label className="text-xs">Mes de Pago</Label>
                  <Input value={form.mes_pago ?? ''} onChange={e => setField('mes_pago', e.target.value)} className="mt-1 h-8 text-sm" placeholder="Ej: Enero 2026" />
                </div>
              </div>

              <div>
                <Label className="text-xs">Descripción OC</Label>
                <Textarea value={form.descripcion_oc ?? ''} onChange={e => setField('descripcion_oc', e.target.value)} className="mt-1 text-sm min-h-[60px]" />
              </div>

              <div>
                <Label className="text-xs">Condiciones Mínimas para Proveedores</Label>
                <Textarea value={(form as any).condiciones_minimas ?? ''} onChange={e => setField('condiciones_minimas', e.target.value)} className="mt-1 text-sm min-h-[70px]" placeholder="Certificaciones (API, ASTM, ISO, CE, UL), fichas técnicas, garantías mínimas, normas SSO, etc." />
              </div>

              <div className="bg-slate-50 rounded-md p-3 text-sm flex flex-col gap-1">
                <div className="flex justify-between"><span className="text-slate-500">Subtotal</span><span className="font-medium">${totalEdit.toFixed(2)}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">IVA 15%</span><span className="font-medium">${ivaEdit.toFixed(2)}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Retención</span><span className="font-medium text-red-600">- ${valorRetenidoEdit.toFixed(2)}</span></div>
                <div className="flex justify-between border-t pt-1 mt-1"><span className="font-semibold">Valor a Pagar</span><span className="font-bold text-blue-700">${(totalEdit - valorRetenidoEdit).toFixed(2)}</span></div>
              </div>

              {errorEdit && <p className="text-red-600 text-xs bg-red-50 border border-red-200 rounded px-3 py-2">{errorEdit}</p>}

              {/* Diálogo sobrecompra en edición OC */}
              {sobrecompraEdit && (
                <div className="border border-amber-300 bg-amber-50 rounded-lg p-4 space-y-3">
                  <p className="text-sm font-semibold text-amber-800">⚠️ Sobrecompra detectada</p>
                  <p className="text-xs text-amber-700">La cantidad ingresada supera el saldo disponible en la NP:</p>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-amber-600 border-b border-amber-200">
                          <th className="text-left py-1 pr-2">Ítem</th>
                          <th className="text-right py-1 pr-2">Saldo</th>
                          <th className="text-right py-1 pr-2">Nuevo</th>
                          <th className="text-right py-1">Exceso</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sobrecompraEdit.items_excedidos.map(i => (
                          <tr key={i.item_np_id} className="border-b border-amber-100">
                            <td className="py-1 pr-2">{i.linea}. {i.descripcion.slice(0, 35)}{i.descripcion.length > 35 ? '…' : ''}</td>
                            <td className="py-1 pr-2 text-right text-green-700">{i.saldo}</td>
                            <td className="py-1 pr-2 text-right">{i.nuevo}</td>
                            <td className="py-1 text-right text-red-600 font-semibold">+{i.exceso}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-xs text-amber-700">¿Desea continuar con esta sobrecompra?</p>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" className="flex-1 border-amber-300 text-amber-700"
                      onClick={() => setSobrecompraEdit(null)}>Cancelar</Button>
                    <Button size="sm" className="flex-1 bg-amber-600 hover:bg-amber-700 text-white"
                      disabled={guardando}
                      onClick={() => { setSobrecompraEdit(null); handleGuardar(true) }}>
                      Sí, continuar con sobrecompra
                    </Button>
                  </div>
                </div>
              )}

              <div className="flex gap-3">
                <Button onClick={() => handleGuardar(false)} disabled={guardando} className="flex-1 btn-primary">
                  {guardando ? 'Guardando...' : 'Guardar Cambios'}
                </Button>
                <Button variant="outline" onClick={() => setEditando(false)}>Cancelar</Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Spec: SC-016 — "Agregar líneas de NP" */}
        {selectorNPAbierto && (
          <SelectorLineasNPModal
            proveedorInicial={oc.proveedor}
            onClose={() => setSelectorNPAbierto(false)}
            onAgregar={agregarLineasDeNP}
          />
        )}
      </div>
    </div>
  )
}
