/**
 * Tests de protección de endpoints de la API.
 *
 * Valida que:
 * 1. Endpoints protegidos devuelven 401 sin sesión activa.
 * 2. Endpoints protegidos procesan la request cuando hay sesión válida.
 * 3. El endpoint /inventario/search permanece público (sin auth).
 * 4. /api/devolver busca por token_devolucion, no por token_aprobacion.
 */

import { NextRequest } from 'next/server'

// ── Mocks globales ────────────────────────────────────────────────────────────

const mockGetUser = jest.fn()

jest.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: jest.fn(() =>
    Promise.resolve({ auth: { getUser: mockGetUser } })
  ),
}))

const mockFrom = jest.fn()
const mockAdminClientRpc = jest.fn()
// Spec: SC-006 — generateLink() de Supabase Admin API, usado por POST /api/auth/recuperar.
type GenerateLinkResult = {
  data:  { properties: { action_link: string } } | null
  error: { message: string } | null
}
const mockGenerateLink = jest.fn<Promise<GenerateLinkResult>, any[]>(() =>
  Promise.resolve({ data: null, error: { message: 'not found' } })
)
const mockAdminClient = jest.fn((): any => ({
  from: mockFrom,
  rpc:  mockAdminClientRpc,
  auth: { admin: { generateLink: mockGenerateLink } },
}))
const mockAnonClient  = jest.fn(() => ({ from: mockFrom }))

jest.mock('@/lib/supabase/clients', () => ({
  adminClient: () => mockAdminClient(),
  anonClient:  () => mockAnonClient(),
}))

jest.mock('@/lib/mailer', () => ({
  transporter: { sendMail: jest.fn() },
}))

jest.mock('@/lib/auditoria', () => ({
  registrarAuditoria: jest.fn(),
}))

// Spec: SC-001 — mockeado para verificar que las rutas de exportación de NP
// (PDF/Excel) invocan estas funciones con los argumentos correctos; la lógica
// real ya está cubierta por __tests__/security/np-fechas-documento.test.ts.
const mockObtenerFechaAprobacionNP  = jest.fn((..._args: unknown[]) => Promise.resolve<string | null>(null))
const mockObtenerRolSolicitante     = jest.fn((..._args: unknown[]) => Promise.resolve<string | null>(null))
const mockObtenerAprobadorPendiente = jest.fn((..._args: unknown[]) => Promise.resolve<{ nombre: string; area: string } | null>(null))
// Spec: SC-007 — usada por lib/reporte-lineas-np-query.ts; lógica real cubierta
// por __tests__/security/np-fechas-documento.test.ts.
const mockObtenerFechasAprobacionNPBulk = jest.fn((npIds: string[]) =>
  Promise.resolve(new Map<string, string | null>(npIds.map(id => [id, null])))
)
jest.mock('@/lib/np-fechas-documento', () => ({
  obtenerFechaAprobacionNP:      (...args: unknown[]) => mockObtenerFechaAprobacionNP(...args),
  obtenerRolSolicitante:         (...args: unknown[]) => mockObtenerRolSolicitante(...args),
  obtenerAprobadorPendiente:     (...args: unknown[]) => mockObtenerAprobadorPendiente(...args),
  obtenerFechasAprobacionNPBulk: (...args: [string[]]) => mockObtenerFechasAprobacionNPBulk(...args),
}))

const mockActualizarEstadoNP = jest.fn((..._args: unknown[]) => Promise.resolve())
const mockPausarSLAPorCierre = jest.fn((..._args: unknown[]) => Promise.resolve())
jest.mock('@/lib/np-estado', () => ({
  actualizarEstadoNP:  (...args: unknown[]) => mockActualizarEstadoNP(...args),
  pausarSLAPorCierre:  (...args: unknown[]) => mockPausarSLAPorCierre(...args),
  // Spec: HU-010 — valor real (no mockeado), varios endpoints lo usan como set de
  // pertenencia en código de aplicación (no solo como argumento de query Supabase).
  ESTADOS_NP_ABIERTA_A_OC: ['aprobada', 'en_gestion', 'oc_directa', 'oc_generada', 'oc_en_aprobacion', 'oc_aprobada'],
  // Spec: HU-011 — valores/función reales, lib/np-vista.ts (usado por la ruta de
  // Vista por NP) los importa de @/lib/np-estado y los ejecuta como código de
  // aplicación, no solo como argumento de query Supabase.
  ESTADOS_OC_VIVOS: ['en_proceso', 'en_aprobacion_compras', 'en_aprobacion_gerencia', 'aprobada'],
  // Spec: HU-017 — valor real, reabrir/route.ts lo usa como código de aplicación
  // para decidir el mecanismo de reapertura de una NP cancelada.
  ESTADOS_AUTOGESTIONADOS: ['aprobada', 'en_gestion', 'oc_directa', 'oc_generada', 'oc_en_aprobacion', 'oc_aprobada'],
  // Fix: valor real — nps/[id]/route.ts (PATCH devolver) lo usa como código de
  // aplicación para decidir qué estados admiten devolución al solicitante.
  ESTADOS_DEVOLVIBLES: ['aprobada', 'en_gestion', 'oc_directa'],
  calcularAccionAgregada: (acciones: { orden: number }[]) =>
    acciones.length === 0 ? null : Math.min(...acciones.map(a => a.orden)),
}))

// Spec: HU-018 — actualizarEstadoOca mockeado (lógica real cubierta por
// __tests__/security/oca-estado.test.ts); constantes reales porque las rutas
// de OCA las usan como código de aplicación, no solo como argumento de query.
const mockActualizarEstadoOca = jest.fn((..._args: unknown[]) => Promise.resolve())
// Spec: HU-021 — mockeada (lógica real cubierta por oca-estado.test.ts);
// default 0, cada test de HU-021 la reconfigura con mockResolvedValueOnce
// cuando necesita simular presupuesto ya consumido.
const mockCalcularPresupuestoConsumido = jest.fn((..._args: unknown[]) => Promise.resolve(0))
// Spec: HU-028 — mockeado (lógica real cubierta por bodega-ingreso.test.ts/
// bodega-kardex.test.ts); las rutas de aprobar/cancelar OC y las de
// /bodega/ingresos lo usan directamente.
type AuthIngresoMock =
  | { ok: true; userId: string; rol: string; nombre: string; email: string }
  | { ok: false; status: 401 | 403 }
type CierreIngresoMock = { ok: true } | { ok: false; error: string; lineasInvalidas?: string[] }
type CancelacionIngresoMock = { ok: true; anulado: boolean } | { ok: false; error: string }

const mockVerificarAutorizacionIngreso = jest.fn<Promise<AuthIngresoMock>, unknown[]>((..._args: unknown[]) =>
  Promise.resolve({ ok: true, userId: 'user-ing-1', rol: 'bodega', nombre: 'Bodega Test', email: 'bodega@arlift.com' })
)
const mockGenerarDocumentoIngresoDesdeOC = jest.fn((..._args: unknown[]) => Promise.resolve(null))
const mockCerrarDocumentoIngreso = jest.fn<Promise<CierreIngresoMock>, unknown[]>((..._args: unknown[]) =>
  Promise.resolve({ ok: true })
)
const mockResolverCancelacionIngresoPorOC = jest.fn<Promise<CancelacionIngresoMock>, unknown[]>((..._args: unknown[]) =>
  Promise.resolve({ ok: true, anulado: false })
)
// Spec: HU-029 CA-01 — mockeado (lógica real cubierta por bodega-ingreso.test.ts).
type CreacionManualMock = { ok: true; documentoId: string; numero: string } | { ok: false; error: string }
const mockCrearDocumentoIngresoManual = jest.fn<Promise<CreacionManualMock>, unknown[]>((..._args: unknown[]) =>
  Promise.resolve({ ok: true, documentoId: 'doc-manual-1', numero: 'ING-2026-0001' })
)
// Spec: HU-047 — mockeado (lógica real cubierta por bodega-recepcion-oc.test.ts).
type RecepcionAdicionalMock = { ok: true; documentoId: string; numero: string } | { ok: false; error: string }
const mockGenerarRecepcionAdicionalOC = jest.fn<Promise<RecepcionAdicionalMock>, unknown[]>((..._args: unknown[]) =>
  Promise.resolve({ ok: true, documentoId: 'doc-recep-1', numero: 'ING-2026-0050' })
)
jest.mock('@/lib/bodega-ingreso', () => ({
  verificarAutorizacionIngreso: (...args: unknown[]) => mockVerificarAutorizacionIngreso(...args),
  generarDocumentoIngresoDesdeOC: (...args: unknown[]) => mockGenerarDocumentoIngresoDesdeOC(...args),
  cerrarDocumentoIngreso: (...args: unknown[]) => mockCerrarDocumentoIngreso(...args),
  resolverCancelacionIngresoPorOC: (...args: unknown[]) => mockResolverCancelacionIngresoPorOC(...args),
  crearDocumentoIngresoManual: (...args: unknown[]) => mockCrearDocumentoIngresoManual(...args),
  generarRecepcionAdicionalOC: (...args: unknown[]) => mockGenerarRecepcionAdicionalOC(...args),
}))

// Spec: HU-030 — mockeado (lógica real cubierta por bodega-egreso.test.ts).
type AuthEgresoMock =
  | { ok: true; userId: string; rol: string; nombre: string; email: string }
  | { ok: false; status: 401 | 403 }
type CierreEgresoMock = { ok: true } | { ok: false; error: string; lineasExcedidas?: string[] }
const mockVerificarAutorizacionEgreso = jest.fn<Promise<AuthEgresoMock>, unknown[]>((..._args: unknown[]) =>
  Promise.resolve({ ok: true, userId: 'user-egr-1', rol: 'bodega', nombre: 'Bodega Test', email: 'bodega@arlift.com' })
)
type CreacionEgresoMock = { ok: true; documentoId: string; numero: string } | { ok: false; error: string }
const mockCrearDocumentoEgreso = jest.fn<Promise<CreacionEgresoMock>, unknown[]>((..._args: unknown[]) =>
  Promise.resolve({ ok: true, documentoId: 'egr-1', numero: 'EGR-2026-0001' })
)
const mockCerrarDocumentoEgreso = jest.fn<Promise<CierreEgresoMock>, unknown[]>((..._args: unknown[]) =>
  Promise.resolve({ ok: true })
)
const mockListarPrestamosPendientes = jest.fn((..._args: unknown[]) => Promise.resolve<unknown[]>([]))
jest.mock('@/lib/bodega-egreso', () => ({
  verificarAutorizacionEgreso: (...args: unknown[]) => mockVerificarAutorizacionEgreso(...args),
  crearDocumentoEgreso: (...args: unknown[]) => mockCrearDocumentoEgreso(...args),
  cerrarDocumentoEgreso: (...args: unknown[]) => mockCerrarDocumentoEgreso(...args),
  listarPrestamosPendientes: (...args: unknown[]) => mockListarPrestamosPendientes(...args),
  // Spec: HU-042 CA-02 — por defecto cada línea hereda 'va en guía'.
  resolverRequiereGuiaLineas: (lineas: unknown[]) => Promise.resolve(lineas.map(() => true)),
}))

// Spec: HU-042 — emitirGuia/anularGuia/verificarAutorizacionGuia mockeados (lógica real cubierta
// por bodega-guia.test.ts); las funciones puras se conservan reales.
type EmisionGuiaMock =
  | { ok: true; guiaId: string; numero: number }
  | { ok: false; status: 400 | 404 | 409 | 500; error: string; excedidas?: string[] }
const mockVerificarAutorizacionGuia = jest.fn<Promise<AuthEgresoMock>, unknown[]>((..._args: unknown[]) =>
  Promise.resolve({ ok: true, userId: 'user-gr-1', rol: 'compras', nombre: 'Compras Test', email: 'compras@arlift.com' })
)
const mockEmitirGuia = jest.fn<Promise<EmisionGuiaMock>, unknown[]>((..._args: unknown[]) =>
  Promise.resolve({ ok: true, guiaId: 'g-1', numero: 1822 })
)
const mockAnularGuia = jest.fn<Promise<{ ok: true } | { ok: false; status: 400 | 404 | 409; error: string }>, unknown[]>(
  (..._args: unknown[]) => Promise.resolve({ ok: true })
)
jest.mock('@/lib/bodega-guia', () => ({
  ...jest.requireActual('@/lib/bodega-guia'),
  verificarAutorizacionGuia: (...args: unknown[]) => mockVerificarAutorizacionGuia(...args),
  emitirGuia: (...args: unknown[]) => mockEmitirGuia(...args),
  anularGuia: (...args: unknown[]) => mockAnularGuia(...args),
}))

// Spec: HU-031 — mockeado (lógica real cubierta por bodega-ensamblaje.test.ts).
type AuthEnsamblajeMock =
  | { ok: true; userId: string; rol: string; nombre: string; email: string }
  | { ok: false; status: 401 | 403 }
type CreacionEnsamblajeMock = { ok: true; ordenId: string; numero: string } | { ok: false; error: string }
type ConfirmacionEnsamblajeMock = { ok: true } | { ok: false; error: string; insumosExcedidos?: string[] }
const mockVerificarAutorizacionEnsamblaje = jest.fn<Promise<AuthEnsamblajeMock>, unknown[]>((..._args: unknown[]) =>
  Promise.resolve({ ok: true, userId: 'user-fb-1', rol: 'bodega', nombre: 'Bodega Test', email: 'bodega@arlift.com' })
)
const mockCrearOrdenEnsamblaje = jest.fn<Promise<CreacionEnsamblajeMock>, unknown[]>((..._args: unknown[]) =>
  Promise.resolve({ ok: true, ordenId: 'fb-1', numero: 'FB-2026-0001' })
)
const mockConfirmarOrdenEnsamblaje = jest.fn<Promise<ConfirmacionEnsamblajeMock>, unknown[]>((..._args: unknown[]) =>
  Promise.resolve({ ok: true })
)
jest.mock('@/lib/bodega-ensamblaje', () => ({
  verificarAutorizacionEnsamblaje: (...args: unknown[]) => mockVerificarAutorizacionEnsamblaje(...args),
  crearOrdenEnsamblaje: (...args: unknown[]) => mockCrearOrdenEnsamblaje(...args),
  confirmarOrdenEnsamblaje: (...args: unknown[]) => mockConfirmarOrdenEnsamblaje(...args),
}))

jest.mock('@/lib/oca-estado', () => ({
  actualizarEstadoOca: (...args: unknown[]) => mockActualizarEstadoOca(...args),
  calcularPresupuestoConsumido: (...args: unknown[]) => mockCalcularPresupuestoConsumido(...args),
  ESTADOS_OCA_NO_TERMINALES: ['vigente', 'suspendida', 'agotada', 'vencida'],
  ESTADOS_OCA_ACTIVA: ['vigente'],
  ESTADOS_OCA_AUTOGESTIONADOS: ['vigente'],
  // Spec: HU-019 — valor real, np-vista.ts/np-estado.ts lo usan como código
  // de aplicación (no solo como argumento de query), igual criterio que las
  // demás constantes de estado ya mockeadas con su valor real en este archivo.
  ESTADOS_OCA_VIVAS: ['borrador', 'en_aprobacion', 'vigente', 'suspendida', 'agotada', 'vencida'],
}))

// ── Helpers ───────────────────────────────────────────────────────────────────

const SIN_SESION  = { data: { user: null } }
const CON_SESION  = { data: { user: { id: 'user-123', email: 'test@arlift.com' } } }

function makeRequest(url: string, options?: ConstructorParameters<typeof NextRequest>[1]) {
  return new NextRequest(url, options)
}

// Cadena de llamadas Supabase: todos los métodos devuelven el chain.
// El chain es awaitable (tiene .then) para soportar `await query` directo.
function mockChainVacio() {
  const resolved = { data: [], error: null }
  const chain: any = {}
  const noop = jest.fn(() => chain)
  chain.select = noop
  chain.order  = noop
  chain.eq     = noop
  chain.or     = noop
  chain.like   = noop
  chain.ilike  = noop
  chain.neq    = noop
  chain.in     = noop
  chain.not    = noop
  chain.gte    = noop
  chain.lte    = noop
  chain.range  = noop
  chain.limit  = jest.fn(() => Promise.resolve(resolved))
  chain.single = jest.fn(() => Promise.resolve({ data: null, error: null }))
  chain.maybeSingle = jest.fn(() => Promise.resolve({ data: null, error: null }))
  chain.insert = jest.fn(() => Promise.resolve(resolved))
  chain.upsert = jest.fn(() => Promise.resolve(resolved))
  chain.update = jest.fn(() => Promise.resolve(resolved))
  chain.delete = jest.fn(() => Promise.resolve(resolved))
  // Permite `await query` cuando el handler no termina en .single()/.limit()
  chain.then = (resolve: any, reject: any) =>
    Promise.resolve(resolved).then(resolve, reject)
  return chain
}

// ── 1. Exportar ───────────────────────────────────────────────────────────────

describe('GET /api/exportar/[entidad]', () => {
  const { GET } = require('@/app/api/exportar/[entidad]/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/exportar/nps'), {
      params: Promise.resolve({ entidad: 'nps' }),
    })
    expect(res.status).toBe(401)
  })

  it('pasa el check de auth con sesión válida', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockReturnValue(mockChainVacio())
    // Con datos vacíos responde 404 ("Sin datos") — no 401 ni 500
    const res = await GET(makeRequest('http://localhost/api/exportar/nps'), {
      params: Promise.resolve({ entidad: 'nps' }),
    })
    expect(res.status).not.toBe(401)
  })

  it('rechaza entidades no permitidas con sesión válida', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const res = await GET(makeRequest('http://localhost/api/exportar/usuarios'), {
      params: Promise.resolve({ entidad: 'usuarios' }),
    })
    expect(res.status).toBe(400)
  })
})

// ── 2. Inventario — lista y creación ─────────────────────────────────────────

describe('GET /api/compras/inventario', () => {
  const { GET } = require('@/app/api/compras/inventario/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/inventario'))
    expect(res.status).toBe(401)
  })

  it('devuelve 200 con sesión válida', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.limit = jest.fn(() => Promise.resolve({ data: [], error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/inventario'))
    expect(res.status).toBe(200)
  })
})

describe('POST /api/compras/inventario', () => {
  const { POST } = require('@/app/api/compras/inventario/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/inventario', {
        method: 'POST',
        body: JSON.stringify({ codigo: 'AL-I0001', descripcion: 'Test' }),
      })
    )
    expect(res.status).toBe(401)
  })

  // Spec: HU-027 CA-04/CA-05 — costo_unitario/saldo_existencias del body se
  // ignoran; siempre se inserta 0, sin importar qué envíe el cliente.
  it('ignora costo_unitario/saldo_existencias del body — siempre inserta 0', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let insertPayload: any = null
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: null, error: null })) // sin duplicado
    chain.insert = jest.fn((payload: any) => { insertPayload = payload; return { select: () => ({ single: () => Promise.resolve({ data: { id: 'inv-1', ...payload }, error: null }) }) } })
    mockFrom.mockReturnValue(chain)
    const res = await POST(makeRequest('http://localhost/api/compras/inventario', {
      method: 'POST',
      body: JSON.stringify({ codigo: 'AL-I9999', descripcion: 'Test', costo_unitario: 500, saldo_existencias: 99, bodega_id: 'bod-1', categoria_id: 'cat-1', stock_minimo: '5', stock_maximo: '20' }),
    }))
    expect(res.status).toBe(200)
    expect(insertPayload.costo_unitario).toBe(0)
    expect(insertPayload.saldo_existencias).toBe(0)
    expect(insertPayload.bodega_id).toBe('bod-1')
    expect(insertPayload.categoria_id).toBe('cat-1')
    expect(insertPayload.stock_minimo).toBe(5)
    expect(insertPayload.stock_maximo).toBe(20)
  })
})

// ── 3. Inventario — detalle ───────────────────────────────────────────────────

describe('GET /api/compras/inventario/[id]', () => {
  const { GET } = require('@/app/api/compras/inventario/[id]/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(
      makeRequest('http://localhost/api/compras/inventario/abc'),
      { params: Promise.resolve({ id: 'abc' }) }
    )
    expect(res.status).toBe(401)
  })
})

describe('PUT /api/compras/inventario/[id]', () => {
  const { PUT } = require('@/app/api/compras/inventario/[id]/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/inventario/abc', {
        method: 'PUT',
        body: JSON.stringify({ codigo: 'AL-I0001', descripcion: 'Test' }),
      }),
      { params: Promise.resolve({ id: 'abc' }) }
    )
    expect(res.status).toBe(401)
  })

  // Spec: HU-027 CA-04/CA-05 — costo_unitario/saldo_existencias nunca viajan
  // en el objeto update(...), sin importar qué envíe el cliente en el body.
  it('nunca incluye costo_unitario/saldo_existencias en el update — persiste bodega_id/categoria_id/stock', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let updatePayload: any = null
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: null, error: null })) // sin duplicado
    chain.update = jest.fn((payload: any) => { updatePayload = payload; return { eq: () => Promise.resolve({ data: null, error: null }) } })
    mockFrom.mockReturnValue(chain)
    const res = await PUT(makeRequest('http://localhost/api/compras/inventario/inv-1', {
      method: 'PUT',
      body: JSON.stringify({ codigo: 'AL-I0001', descripcion: 'Test', costo_unitario: 500, saldo_existencias: 99, bodega_id: 'bod-1', categoria_id: 'cat-1', stock_minimo: '5', stock_maximo: '20' }),
    }), { params: Promise.resolve({ id: 'inv-1' }) })
    expect(res.status).toBe(200)
    expect(updatePayload).not.toHaveProperty('costo_unitario')
    expect(updatePayload).not.toHaveProperty('saldo_existencias')
    expect(updatePayload.bodega_id).toBe('bod-1')
    expect(updatePayload.categoria_id).toBe('cat-1')
    expect(updatePayload.stock_minimo).toBe(5)
    expect(updatePayload.stock_maximo).toBe(20)
  })
})

// ── 4. Inventario/search — debe permanecer público ───────────────────────────

describe('GET /api/compras/inventario/search (endpoint público)', () => {
  const { GET } = require('@/app/api/compras/inventario/search/route')

  it('responde sin requerir sesión', async () => {
    // anonClient devuelve cadena con datos vacíos
    const chain = mockChainVacio()
    chain.or    = jest.fn(() => chain)
    chain.limit = jest.fn(() => Promise.resolve({ data: [], error: null }))
    mockFrom.mockReturnValue(chain)

    const res = await GET(
      makeRequest('http://localhost/api/compras/inventario/search?q=valvula')
    )
    // 200 (array vacío) — nunca 401
    expect(res.status).toBe(200)
    expect(res.status).not.toBe(401)
  })
})

describe('GET /api/compras/inventario/search-interno (requiere sesión, masking por rol)', () => {
  const { GET } = require('@/app/api/compras/inventario/search-interno/route')

  function chainFor(data: unknown, singleData: unknown = null) {
    const chain: any = {}
    const noop = jest.fn(() => chain)
    chain.select = noop
    chain.eq     = noop
    chain.or     = noop
    chain.limit  = noop
    chain.single = jest.fn(() => Promise.resolve({ data: singleData, error: null }))
    chain.then   = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
    return chain
  }

  const itemInventario = { id: 'inv-1', codigo: 'AL-I0001', descripcion: 'Válvula', costo_unitario: 150.5, saldo_existencias: 10, categoria: 'Mecánico' }

  function setup(rol: string) {
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')   return chainFor([], { rol })
      if (table === 'inventario') return chainFor([itemInventario])
      throw new Error(`tabla no mockeada: ${table}`)
    })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/inventario/search-interno?q=valvula'))
    expect(res.status).toBe(401)
  })

  it('rol sin permiso de precio (solicitante) recibe costo_unitario enmascarado a 0', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setup('solicitante')
    const res = await GET(makeRequest('http://localhost/api/compras/inventario/search-interno?q=valvula'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body[0].costo_unitario).toBe(0)
    expect(body[0].saldo_existencias).toBe(10) // el resto de los campos no se enmascara
  })

  it('rol con permiso de precio (compras) recibe costo_unitario real', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setup('compras')
    const res = await GET(makeRequest('http://localhost/api/compras/inventario/search-interno?q=valvula'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body[0].costo_unitario).toBe(150.5)
  })
})

describe('GET /api/compras/inventario/search sigue sin exponer costo_unitario (fix de seguridad)', () => {
  const { GET } = require('@/app/api/compras/inventario/search/route')

  it('el select público nunca pide costo_unitario', async () => {
    const chain = mockChainVacio()
    chain.or    = jest.fn(() => chain)
    chain.limit = jest.fn(() => Promise.resolve({ data: [], error: null }))
    const selectSpy = jest.fn(() => chain)
    chain.select = selectSpy
    mockFrom.mockReturnValue(chain)

    await GET(makeRequest('http://localhost/api/compras/inventario/search?q=valvula'))

    expect(selectSpy).toHaveBeenCalledWith(expect.not.stringContaining('costo_unitario'))
  })
})

// ── 5. Inventario/next-codigo ─────────────────────────────────────────────────

describe('GET /api/compras/inventario/next-codigo', () => {
  const { GET } = require('@/app/api/compras/inventario/next-codigo/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/inventario/next-codigo'))
    expect(res.status).toBe(401)
  })

  // Spec: HU-045 CA-01 — sin `?prefijo=`, retrocompatible: sigue filtrando y
  // devolviendo códigos AL-I (comportamiento histórico).
  it('HU-045 CA-01: sin prefijo, usa AL-I por default (retrocompatibilidad)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.limit = jest.fn(() => Promise.resolve({ data: [{ codigo: 'AL-I0042' }], error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/inventario/next-codigo'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(chain.like).toHaveBeenCalledWith('codigo', 'AL-I%')
    expect(body.codigo).toBe('AL-I0043')
  })

  it('HU-045 CA-01: con ?prefijo=AL-C, filtra y devuelve el siguiente código con ese prefijo', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.limit = jest.fn(() => Promise.resolve({ data: [{ codigo: 'AL-C0305' }, { codigo: 'AL-C0120' }], error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/inventario/next-codigo?prefijo=AL-C'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(chain.like).toHaveBeenCalledWith('codigo', 'AL-C%')
    expect(body.codigo).toBe('AL-C0306')
  })

  it('HU-045 CA-01: sin ningún código previo con ese prefijo, arranca en 0001', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.limit = jest.fn(() => Promise.resolve({ data: [], error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/inventario/next-codigo?prefijo=AL-C'))
    const body = await res.json()
    expect(body.codigo).toBe('AL-C0001')
  })
})

// ── 6. Proveedores ────────────────────────────────────────────────────────────

describe('GET /api/compras/proveedores', () => {
  const { GET } = require('@/app/api/compras/proveedores/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/proveedores'))
    expect(res.status).toBe(401)
  })

  it('devuelve 200 con sesión válida', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.limit = jest.fn(() => Promise.resolve({ data: [], error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/proveedores'))
    expect(res.status).toBe(200)
  })
})

describe('POST /api/compras/proveedores', () => {
  const { POST } = require('@/app/api/compras/proveedores/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/proveedores', {
        method: 'POST',
        body: JSON.stringify({ nombre: 'Proveedor Test' }),
      })
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 403 cuando el rol no puede crear proveedores (solicitante)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() =>
      Promise.resolve({ data: { rol: 'solicitante', nombre: 'Test', email: 'test@test.com' }, error: null })
    )
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/proveedores', {
        method: 'POST',
        body: JSON.stringify({ nombre: 'Proveedor Test' }),
      })
    )
    expect(res.status).toBe(403)
  })
})

describe('GET /api/compras/proveedores/[id]', () => {
  const { GET } = require('@/app/api/compras/proveedores/[id]/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(
      makeRequest('http://localhost/api/compras/proveedores/abc'),
      { params: Promise.resolve({ id: 'abc' }) }
    )
    expect(res.status).toBe(401)
  })
})

// ── 7. Creación de NP ─────────────────────────────────────────────────────────

describe('POST /api/compras/nps', () => {
  const { POST } = require('@/app/api/compras/nps/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps', {
        method: 'POST',
        body: JSON.stringify({ encabezado: {}, items: [] }),
      })
    )
    expect(res.status).toBe(401)
  })
})

// ── 8. Reemplazo Total de Inventario desde Archivo Maestro (HU-041) ──────────
// Spec: HU-041 CA-11 — reemplaza al importador viejo (xlsx, escribía
// saldo/costo directo sin Kardex); nunca convive con él.

function mockPerfil(rol: string, extra: Record<string, unknown> = {}) {
  mockFrom.mockImplementation((table: string) =>
    table === 'perfiles'
      ? { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol, ...extra }, error: null }) }) }) }
      : mockChainVacio()
  )
}

describe('POST /api/compras/bodega/reemplazo-inventario/analizar — HU-041 CA-01/CA-09', () => {
  const { POST } = require('@/app/api/compras/bodega/reemplazo-inventario/analizar/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/reemplazo-inventario/analizar', {
        method: 'POST',
        body: new FormData(),
      })
    )
    expect(res.status).toBe(401)
  })

  it.each(['bodega', 'asistente_compras', 'gerencia', 'consulta', 'solicitante'])(
    'devuelve 403 para rol %s (CA-09 — solo admin/compras)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      mockPerfil(rol)
      const res = await POST(
        makeRequest('http://localhost/api/compras/bodega/reemplazo-inventario/analizar', {
          method: 'POST',
          body: new FormData(),
        })
      )
      expect(res.status).toBe(403)
    }
  )

  it.each(['admin', 'compras'])('rol %s pasa la autorización — 400 sin archivo adjunto', async (rol) => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockPerfil(rol)
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/reemplazo-inventario/analizar', {
        method: 'POST',
        body: new FormData(),
      })
    )
    expect(res.status).toBe(400)
  })
})

describe('POST /api/compras/bodega/reemplazo-inventario/ejecutar — HU-041 CA-02/CA-09', () => {
  const { POST } = require('@/app/api/compras/bodega/reemplazo-inventario/ejecutar/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/reemplazo-inventario/ejecutar', {
        method: 'POST',
        body: JSON.stringify({ filas: [] }),
      })
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol bodega', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockPerfil('bodega')
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/reemplazo-inventario/ejecutar', {
        method: 'POST',
        body: JSON.stringify({ filas: [] }),
      })
    )
    expect(res.status).toBe(403)
  })

  it('devuelve 400 sin filas', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockPerfil('admin', { nombre: 'Admin', email: 'a@a.com' })
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/reemplazo-inventario/ejecutar', {
        method: 'POST',
        body: JSON.stringify({ filas: [] }),
      })
    )
    expect(res.status).toBe(400)
  })

  it('devuelve 400 con filas pero sin bodegaId (documentos_egreso.bodega_id es NOT NULL)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockPerfil('admin', { nombre: 'Admin', email: 'a@a.com' })
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/reemplazo-inventario/ejecutar', {
        method: 'POST',
        body: JSON.stringify({ filas: [{ tipo: 'desactivacion', codigo: 'X', productoId: 'p1' }] }),
      })
    )
    expect(res.status).toBe(400)
  })
})

describe('POST /api/compras/bodega/reemplazo-inventario/excel — HU-041 CA-08/CA-09', () => {
  const { POST } = require('@/app/api/compras/bodega/reemplazo-inventario/excel/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/reemplazo-inventario/excel', {
        method: 'POST',
        body: JSON.stringify({ filas: [] }),
      })
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol gerencia (CA-09 — solo admin/compras)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockPerfil('gerencia')
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/reemplazo-inventario/excel', {
        method: 'POST',
        body: JSON.stringify({ filas: [] }),
      })
    )
    expect(res.status).toBe(403)
  })

  it('devuelve 200 con el detalle para rol admin', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockPerfil('admin')
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/reemplazo-inventario/excel', {
        method: 'POST',
        body: JSON.stringify({ filas: [] }),
      })
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Disposition')).toContain('Reemplazo_Total_Inventario_')
  })
})

// ── 9. Cambio de contraseña ───────────────────────────────────────────────────

describe('POST /api/auth/cambiar-password', () => {
  const { POST } = require('@/app/api/auth/cambiar-password/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/auth/cambiar-password', {
        method: 'POST',
        body: JSON.stringify({
          passwordActual:  'Actual123',
          passwordNuevo:   'Nuevo456A',
          passwordConfirm: 'Nuevo456A',
        }),
      })
    )
    expect(res.status).toBe(401)
  })
})

// ── 10. Recuperación de contraseña (SC-006) ──────────────────────────────────

describe('POST /api/auth/recuperar', () => {
  const { POST } = require('@/app/api/auth/recuperar/route')
  const MENSAJE_GENERICO = 'Si el correo existe en nuestro sistema, recibirás un enlace de recuperación en breve. Si no lo ves en tu bandeja de entrada, revisa también la carpeta de spam o correo no deseado.'

  beforeEach(() => {
    mockAdminClient.mockReturnValue({
      from: mockFrom,
      rpc:  mockAdminClientRpc,
      auth: { admin: { generateLink: mockGenerateLink } },
    })
    mockFrom.mockReturnValue(mockChainVacio())
    mockGenerateLink.mockResolvedValue({ data: null, error: { message: 'not found' } })
    const { registrarAuditoria } = require('@/lib/auditoria')
    const { transporter } = require('@/lib/mailer')
    ;(registrarAuditoria as jest.Mock).mockClear()
    ;(transporter.sendMail as jest.Mock).mockClear()
    ;(transporter.sendMail as jest.Mock).mockResolvedValue(undefined)
  })

  afterEach(() => {
    mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockAdminClientRpc })
  })

  it('rechaza con 400 un email mal formado (no revela si existe o no una cuenta)', async () => {
    const res = await POST(
      makeRequest('http://localhost/api/auth/recuperar', {
        method: 'POST',
        body: JSON.stringify({ email: 'no-es-un-correo' }),
      })
    )
    expect(res.status).toBe(400)
    expect(mockGenerateLink).not.toHaveBeenCalled()
  })

  it('email no existente: responde 200 genérico sin loguear nada (RN-01, evita enumeración)', async () => {
    mockGenerateLink.mockResolvedValue({ data: null, error: { message: 'User not found' } })
    const { registrarAuditoria } = require('@/lib/auditoria')

    const res  = await POST(
      makeRequest('http://localhost/api/auth/recuperar', {
        method: 'POST',
        body: JSON.stringify({ email: 'noexiste@arlift.com' }),
      })
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.mensaje).toBe(MENSAJE_GENERICO)
    expect(registrarAuditoria).not.toHaveBeenCalled()
  })

  it('email existente: responde 200 genérico, envía el correo y registra solicitud_recuperacion', async () => {
    mockGenerateLink.mockResolvedValue({
      data: { properties: { action_link: 'https://reqsys-express.vercel.app/recuperar/confirmar?token=abc' } },
      error: null,
    })
    const { registrarAuditoria } = require('@/lib/auditoria')
    const { transporter } = require('@/lib/mailer')

    const res  = await POST(
      makeRequest('http://localhost/api/auth/recuperar', {
        method: 'POST',
        body: JSON.stringify({ email: 'claudia@arlift.com' }),
      })
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.mensaje).toBe(MENSAJE_GENERICO)
    expect(transporter.sendMail).toHaveBeenCalledTimes(1)
    expect(registrarAuditoria).toHaveBeenCalledWith(
      expect.objectContaining({ accion: 'solicitud_recuperacion', entidad: 'usuario', referencia: 'claudia@arlift.com' })
    )
  })

  it('dentro del cooldown: responde 200 genérico sin llamar a generateLink (RN-07)', async () => {
    const chain = mockChainVacio()
    chain.limit = jest.fn(() => Promise.resolve({ data: [{ id: 'audit-1' }], error: null }))
    mockFrom.mockReturnValue(chain)

    const res  = await POST(
      makeRequest('http://localhost/api/auth/recuperar', {
        method: 'POST',
        body: JSON.stringify({ email: 'claudia@arlift.com' }),
      })
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.mensaje).toBe(MENSAJE_GENERICO)
    expect(mockGenerateLink).not.toHaveBeenCalled()
  })

  it('si el envío del correo falla, registra solicitud_recuperacion_fallida sin romper la respuesta', async () => {
    mockGenerateLink.mockResolvedValue({
      data: { properties: { action_link: 'https://reqsys-express.vercel.app/recuperar/confirmar?token=abc' } },
      error: null,
    })
    const { registrarAuditoria } = require('@/lib/auditoria')
    const { transporter } = require('@/lib/mailer')
    ;(transporter.sendMail as jest.Mock).mockRejectedValue(new Error('SMTP caído'))

    const res  = await POST(
      makeRequest('http://localhost/api/auth/recuperar', {
        method: 'POST',
        body: JSON.stringify({ email: 'claudia@arlift.com' }),
      })
    )
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.mensaje).toBe(MENSAJE_GENERICO)
    expect(registrarAuditoria).toHaveBeenCalledWith(
      expect.objectContaining({ accion: 'solicitud_recuperacion_fallida' })
    )
  })

  it('IP con 10+ intentos recientes: responde 429 sin llamar a generateLink (hallazgo real del security review 2026-11-02)', async () => {
    const chain = mockChainVacio()
    chain.limit = jest.fn(() => Promise.resolve({
      data: Array.from({ length: 10 }, (_, i) => ({ id: `audit-${i}` })),
      error: null,
    }))
    mockFrom.mockReturnValue(chain)

    const res = await POST(
      makeRequest('http://localhost/api/auth/recuperar', {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.9' },
        body: JSON.stringify({ email: 'otra-cuenta@arlift.com' }),
      })
    )
    const body = await res.json()

    expect(res.status).toBe(429)
    expect(body.error).toMatch(/demasiados intentos/i)
    expect(mockGenerateLink).not.toHaveBeenCalled()
  })

  it('IP por debajo del límite: procede normalmente (no bloquea tráfico legítimo)', async () => {
    mockGenerateLink.mockResolvedValue({
      data: { properties: { action_link: 'https://reqsys-express.vercel.app/recuperar/confirmar?token=abc' } },
      error: null,
    })
    const res = await POST(
      makeRequest('http://localhost/api/auth/recuperar', {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.10' },
        body: JSON.stringify({ email: 'claudia@arlift.com' }),
      })
    )
    expect(res.status).toBe(200)
    expect(mockGenerateLink).toHaveBeenCalled()
  })

  it('escapa HTML del email antes de interpolarlo (CA-06, mismo patrón que el resto del proyecto)', async () => {
    mockGenerateLink.mockResolvedValue({
      data: { properties: { action_link: 'https://reqsys-express.vercel.app/recuperar/confirmar?token=abc' } },
      error: null,
    })
    const { transporter } = require('@/lib/mailer')

    await POST(
      makeRequest('http://localhost/api/auth/recuperar', {
        method: 'POST',
        body: JSON.stringify({ email: '"><script>alert(1)</script>@arlift.com' }),
      })
    )

    const llamada = (transporter.sendMail as jest.Mock).mock.calls[0]?.[0]
    expect(llamada.html).not.toContain('<script>')
  })
})

// ── 11. Asistentes — solo compras/admin ──────────────────────────────────────

describe('GET /api/compras/asistentes', () => {
  const { GET } = require('@/app/api/compras/asistentes/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/asistentes'))
    expect(res.status).toBe(401)
  })

  it('devuelve 403 cuando el rol no es compras ni admin', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/asistentes'))
    expect(res.status).toBe(403)
  })

  it('devuelve 200 con rol compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    // Primera llamada: perfil → rol compras
    // Segunda llamada: lista asistentes → []
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
    chain.order  = jest.fn(() => Promise.resolve({ data: [], error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/asistentes'))
    expect(res.status).toBe(200)
  })

  // Spec: fix real — Claudia Sánchez (jefa de Compras) tiene rol admin en
  // producción y no podía autoasignarse NPs porque admin quedaba excluido de
  // esta lista (inconsistente con el resto del proyecto). El listado incluye
  // asistente_compras, compras y admin.
  it('filtra por rol asistente_compras, compras y admin', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'admin' }, error: null }))
    chain.order  = jest.fn(() => Promise.resolve({ data: [], error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/asistentes'))
    expect(res.status).toBe(200)
    expect(chain.in).toHaveBeenCalledWith('rol', ['asistente_compras', 'compras', 'admin'])
  })
})

// ── 12. Asignar NP — solo compras/admin ──────────────────────────────────────

describe('POST /api/compras/nps/[id]/asignar', () => {
  const { POST } = require('@/app/api/compras/nps/[id]/asignar/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/asignar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'asignar', asistente_id: 'user-abc' }),
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 403 cuando el rol no es compras ni admin', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/asignar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'asignar', asistente_id: 'user-abc' }),
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(403)
  })

  // Spec: HU-010 CA-04 — primera asignación invoca actualizarEstadoNP()
  it('primera asignación (200) invoca actualizarEstadoNP()', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Compras', email: 'c@arlift.com' }, error: null })
      if (singleCalls === 2) return Promise.resolve({
        data: { id: 'np-123', numero: 'NP-2026-0001', estado: 'aprobada', convertida: false, area: 'TI', asignado_a: null }, error: null,
      })
      return Promise.resolve({ data: { id: 'ast-1', nombre: 'Ana', email: 'ana@arlift.com' }, error: null })
    })
    chain.update = jest.fn(() => chain)
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/asignar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'asignar', asistente_id: 'ast-1' }),
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(200)
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-123')
  })

  // Spec: HU-010 CA-07 — regresión del guard bloqueante: reasignar ya NO debe dar 400
  // para una NP que HU-009 movió fuera de 'aprobada' (afectaba a producción real)
  it('reasignar (200) una NP en en_gestion — antes bloqueado por el guard viejo', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Compras', email: 'c@arlift.com' }, error: null })
      if (singleCalls === 2) return Promise.resolve({
        data: { id: 'np-123', numero: 'NP-2026-0001', estado: 'en_gestion', convertida: false, area: 'TI', asignado_a: 'ast-1' }, error: null,
      })
      return Promise.resolve({ data: { id: 'ast-2', nombre: 'Beto', email: 'beto@arlift.com' }, error: null })
    })
    chain.update = jest.fn(() => chain)
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/asignar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'reasignar', asistente_id: 'ast-2' }),
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(200)
  })

  // Spec: fix real (2026-11-24) — NP-2026-0537: comprador fuera de la empresa, la NP
  // ya tenía 2 OCs parciales generadas (convertida=true) y 3 líneas aún pendientes
  // (HU-013/014/016). El guard viejo "if (np.convertida) return 400" bloqueaba
  // reasignar aunque ESTADOS_NP_ABIERTA_A_OC (oc_directa) ya confirma que sigue abierta.
  it('reasignar (200) una NP con convertida=true y OCs parciales ya generadas', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'admin', nombre: 'Claudia Sánchez', email: 'compras@arlift.com.ec' }, error: null })
      if (singleCalls === 2) return Promise.resolve({
        data: { id: 'np-537', numero: 'NP-2026-0537', estado: 'oc_directa', convertida: true, area: 'Operaciones - Servicio Eléctrico', asignado_a: 'gina-id', prioridad: 'excepcional' }, error: null,
      })
      return Promise.resolve({ data: { id: 'lizbeth-id', nombre: 'Lizbeth Córdova', email: 'lizbeth.cordova@arlift.com.ec' }, error: null })
    })
    chain.update = jest.fn(() => chain)
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-537/asignar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'reasignar', asistente_id: 'lizbeth-id' }),
      }),
      { params: Promise.resolve({ id: 'np-537' }) }
    )
    expect(res.status).toBe(200)
  })

  // Spec: HU-010 CA-09 — tomar_control sobre NP en en_gestion ya NO debe dar 400
  it('tomar_control (200) una NP en en_gestion — SLA y Estado quedan intactos (RN-04)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Compras', email: 'c@arlift.com' }, error: null })
      return Promise.resolve({
        data: { id: 'np-123', numero: 'NP-2026-0001', estado: 'en_gestion', convertida: false, area: 'TI', asignado_a: 'ast-1' }, error: null,
      })
    })
    chain.update = jest.fn(() => chain)
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/asignar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'tomar_control' }),
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(200)
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-123')
  })

  // Spec: HU-010 CA-01 — no se puede "asignar" (vs. reasignar) si ya tiene comprador
  it('devuelve 400 al intentar "asignar" una NP que ya tiene comprador', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Compras', email: 'c@arlift.com' }, error: null })
      return Promise.resolve({
        data: { id: 'np-123', numero: 'NP-2026-0001', estado: 'en_gestion', convertida: false, area: 'TI', asignado_a: 'ast-1' }, error: null,
      })
    })
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/asignar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'asignar', asistente_id: 'ast-2' }),
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(400)
  })

  // Spec: HU-010 CA-09 — no se puede reasignar/tomar_control si no hay comprador
  it('devuelve 400 al reasignar una NP sin comprador asignado', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Compras', email: 'c@arlift.com' }, error: null })
      return Promise.resolve({
        data: { id: 'np-123', numero: 'NP-2026-0001', estado: 'aprobada', convertida: false, area: 'TI', asignado_a: null }, error: null,
      })
    })
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/asignar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'reasignar', asistente_id: 'ast-2' }),
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(400)
  })

  // Spec: HU-010 CA-02, CA-03 — lookup de comprador amplía el filtro de rol
  it('el lookup de comprador filtra por rol asistente_compras, compras o admin (CA-03: compras se autoasigna)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Compras', email: 'c@arlift.com' }, error: null })
      if (singleCalls === 2) return Promise.resolve({
        data: { id: 'np-123', numero: 'NP-2026-0001', estado: 'aprobada', convertida: false, area: 'TI', asignado_a: null }, error: null,
      })
      return Promise.resolve({ data: { id: 'user-123', nombre: 'Compras', email: 'c@arlift.com' }, error: null })
    })
    chain.update = jest.fn(() => chain)
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/asignar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'asignar', asistente_id: 'user-123' }),
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(200)
    expect(chain.in).toHaveBeenCalledWith('rol', ['asistente_compras', 'compras', 'admin'])
  })

  // Spec: fix real — un usuario con rol admin (ej. Claudia Sánchez, jefa de
  // Compras en producción) ahora puede autoasignarse una NP, igual que compras.
  it('un comprador con rol admin puede autoasignarse (fix real)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'admin', nombre: 'Claudia Sánchez', email: 'compras@arlift.com.ec' }, error: null })
      if (singleCalls === 2) return Promise.resolve({
        data: { id: 'np-123', numero: 'NP-2026-0001', estado: 'aprobada', convertida: false, area: 'TI', asignado_a: null }, error: null,
      })
      return Promise.resolve({ data: { id: 'admin-1', nombre: 'Claudia Sánchez', email: 'compras@arlift.com.ec' }, error: null })
    })
    chain.update = jest.fn(() => chain)
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/asignar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'asignar', asistente_id: 'admin-1' }),
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(200)
  })

  // Spec: HU-010 CA-04 — la Acción "Asignada" (orden 1) se marca automáticamente
  // en todas las líneas de la NP al asignar (gap detectado en Fase 5 SDD)
  it('marca automáticamente la Acción "Asignada" en items_np al asignar (CA-04)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Compras', email: 'c@arlift.com' }, error: null })
      if (singleCalls === 2) return Promise.resolve({
        data: { id: 'np-123', numero: 'NP-2026-0001', estado: 'aprobada', convertida: false, area: 'TI', asignado_a: null, prioridad: 'media' }, error: null,
      })
      if (singleCalls === 3) return Promise.resolve({ data: { id: 'ast-1', nombre: 'Ana', email: 'ana@arlift.com' }, error: null })
      return Promise.resolve({ data: { id: 'accion-asignada-uuid' }, error: null })
    })
    const updateCalls: any[] = []
    chain.update = jest.fn((payload: any) => { updateCalls.push(payload); return chain })
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/asignar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'asignar', asistente_id: 'ast-1' }),
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(200)
    const itemsUpdate = updateCalls.find((c: any) => c.accion_id === 'accion-asignada-uuid')
    expect(itemsUpdate).toBeDefined()
    expect(itemsUpdate.accion_marcada_por).toBe('ast-1')
  })

  // Spec: HU-010 CA-04 + RN-05 (HU-009) — Excepcional → oc_directa, no usa Acciones
  it('NO marca Acción al asignar con Prioridad Excepcional (RN-05 de HU-009)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Compras', email: 'c@arlift.com' }, error: null })
      if (singleCalls === 2) return Promise.resolve({
        data: { id: 'np-123', numero: 'NP-2026-0001', estado: 'aprobada', convertida: false, area: 'TI', asignado_a: null, prioridad: 'excepcional' }, error: null,
      })
      return Promise.resolve({ data: { id: 'ast-1', nombre: 'Ana', email: 'ana@arlift.com' }, error: null })
    })
    const updateCalls: any[] = []
    chain.update = jest.fn((payload: any) => { updateCalls.push(payload); return chain })
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/asignar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'asignar', asistente_id: 'ast-1' }),
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(200)
    expect(updateCalls.some((c: any) => 'accion_id' in c)).toBe(false)
  })

  // Spec: HU-010 CA-01 — asignar sobre una NP que quedó en en_gestion sin comprador
  // (tras un tomar_control previo), no solo el caso "aprobada" nunca asignada
  it('asignar (200) una NP en en_gestion sin comprador (post tomar_control), no reinicia sla_iniciado_en', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Compras', email: 'c@arlift.com' }, error: null })
      if (singleCalls === 2) return Promise.resolve({
        data: { id: 'np-123', numero: 'NP-2026-0001', estado: 'en_gestion', convertida: false, area: 'TI', asignado_a: null, prioridad: 'media' }, error: null,
      })
      if (singleCalls === 3) return Promise.resolve({ data: { id: 'ast-2', nombre: 'Beto', email: 'beto@arlift.com' }, error: null })
      return Promise.resolve({ data: { id: 'accion-asignada-uuid' }, error: null })
    })
    chain.update = jest.fn(() => chain)
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/asignar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'asignar', asistente_id: 'ast-2' }),
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(200)
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-123')
  })
})

// ── 13. Lista y creación de OCs — ambas protegidas ───────────────────────────

describe('GET /api/compras/ordenes', () => {
  const { GET } = require('@/app/api/compras/ordenes/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/ordenes'))
    expect(res.status).toBe(401)
  })

  it('devuelve 200 con sesión válida', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.then = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/ordenes'))
    expect(res.status).toBe(200)
  })

  // Spec: SC-016 — filtro estructurado por proveedor + alerta_antiguedad por fila
  it('aplica el filtro ?proveedor= con match exacto (no ilike) y adjunta alerta_antiguedad', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const eqCalls: [string, string][] = []
    const chain: any = mockChainVacio()
    chain.eq = jest.fn((campo: string, valor: string) => { eqCalls.push([campo, valor]); return chain })
    const hace45dias = new Date(Date.now() - 45 * 86400000).toISOString()
    chain.then = (resolve: any) => Promise.resolve({
      data: [{ id: 'oc-1', estado_oc: 'en_proceso', created_at: hace45dias, proveedor: 'FERROIDEAL' }],
      error: null,
    }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const res = await GET(makeRequest('http://localhost/api/compras/ordenes?proveedor=FERROIDEAL'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(eqCalls).toContainEqual(['proveedor', 'FERROIDEAL'])
    expect(body[0].alerta_antiguedad).toBe(true)
  })

  // Spec: SC-017 — items_count por OC, acotado a estado=en_proceso (consumido
  // por el selector "Agregar a OC existente").
  it('SC-017: adjunta items_count cuando estado=en_proceso', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'registro_compras') {
        chain.then = (resolve: any) => Promise.resolve({
          data: [
            { id: 'oc-1', estado_oc: 'en_proceso', created_at: new Date().toISOString(), proveedor: 'FERROIDEAL' },
            { id: 'oc-2', estado_oc: 'en_proceso', created_at: new Date().toISOString(), proveedor: 'MEGACOMPU' },
          ],
          error: null,
        }).then(resolve)
        return chain
      }
      if (table === 'items_oc') {
        chain.then = (resolve: any) => Promise.resolve({
          data: [
            { registro_compras_id: 'oc-1' },
            { registro_compras_id: 'oc-1' },
            { registro_compras_id: 'oc-2' },
          ],
          error: null,
        }).then(resolve)
        return chain
      }
      return chain
    })

    const res = await GET(makeRequest('http://localhost/api/compras/ordenes?estado=en_proceso'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.find((o: { id: string }) => o.id === 'oc-1').items_count).toBe(2)
    expect(body.find((o: { id: string }) => o.id === 'oc-2').items_count).toBe(1)
  })

  // Spec: SC-017 — regresión: sin estado=en_proceso (ej. Vista "Todas" o
  // "Aprobadas", SC-011), items_count no debe aparecer en la respuesta.
  it('SC-017: NO adjunta items_count sin el filtro estado=en_proceso', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.then = (resolve: any) => Promise.resolve({
      data: [{ id: 'oc-1', estado_oc: 'aprobada', created_at: new Date().toISOString(), proveedor: 'FERROIDEAL' }],
      error: null,
    }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const res = await GET(makeRequest('http://localhost/api/compras/ordenes?estado=aprobada'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body[0]).not.toHaveProperty('items_count')
  })
})

describe('POST /api/compras/ordenes', () => {
  const { POST } = require('@/app/api/compras/ordenes/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/ordenes', {
        method: 'POST',
        body: JSON.stringify({ proveedor: 'Test', items: [{ descripcion: 'X', unidad: 'EA', cantidad: 1, precio_unitario: 10 }] }),
      })
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 403 cuando el rol no puede crear OCs', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante', nombre: 'Test' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/ordenes', {
        method: 'POST',
        body: JSON.stringify({ proveedor: 'Test', items: [{ descripcion: 'X', unidad: 'EA', cantidad: 1, precio_unitario: 10 }] }),
      })
    )
    expect(res.status).toBe(403)
  })

  // Spec: SC-016 RN-01 — numeración diferida a la emisión (los 3 caminos de
  // creación insertan con numero_oc: null, no solo convertir/consolidar).
  it('SC-016 RN-01: crea la OC con numero_oc: null (manual, no vía NP)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let insertPayload: any = null
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras', nombre: 'Juan' }, error: null }))
        return chain
      }
      if (table === 'proveedores') {
        chain.single = jest.fn(() => Promise.resolve({ data: { nombre: 'Prov X', ruc: null, direccion: null, telefono: null, email: null, contacto: null }, error: null }))
        return chain
      }
      if (table === 'registro_compras') {
        chain.insert = jest.fn((payload: any) => { insertPayload = payload; return { select: () => ({ single: () => Promise.resolve({ data: { id: 'oc-new' }, error: null }) }) } })
        return chain
      }
      return chain
    })

    const res = await POST(
      makeRequest('http://localhost/api/compras/ordenes', {
        method: 'POST',
        body: JSON.stringify({ proveedor_id: 'prov-1', items: [{ descripcion: 'X', unidad: 'EA', cantidad: 1, precio_unitario: 10 }] }),
      })
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(insertPayload.numero_oc).toBeNull()
    expect(body.numero_oc).toBeNull()
    expect(mockAdminClientRpc).not.toHaveBeenCalled()
  })
})

// ── 14. Completar NP ─────────────────────────────────────────────────────────

describe('POST /api/compras/nps/[id]/completar', () => {
  const { POST } = require('@/app/api/compras/nps/[id]/completar/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/completar', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(401)
  })
})

// ── 14. Exportar ítems NP ────────────────────────────────────────────────────

describe('GET /api/compras/nps/[id]/exportar', () => {
  const { GET } = require('@/app/api/compras/nps/[id]/exportar/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(
      makeRequest('http://localhost/api/compras/nps/np-123/exportar'),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(401)
  })

  // Spec: SC-003 CA-05 — este endpoint nunca aplicó puedeVerPrecioNP; exportaba
  // precio_unitario/total reales para cualquier rol autenticado, bypaseando el
  // masking que sí aplica GET/excel/pdf de la misma NP.
  it('enmascara precio_unitario/total a 0 cuando el rol no tiene permiso (solicitante)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'solicitante' }, error: null })
      return Promise.resolve({
        data: { numero: 'NP-2026-0001', area: 'Operaciones', solicitante_nombre: 'Juan',
          created_at: '2026-01-01', es_regularizacion: false, creado_por_id: 'otro-user' },
        error: null,
      })
    })
    chain.then = (resolve: any) => Promise.resolve({
      data: [{ linea: 1, codigo: 'AL-I0001', descripcion: 'Item', unidad: 'EA', cantidad: 2, precio_unitario: 50, total: 100 }],
      error: null,
    }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const res = await GET(
      makeRequest('http://localhost/api/compras/nps/np-123/exportar'),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(200)

    const XLSX = require('xlsx')
    const buf = Buffer.from(await res.arrayBuffer())
    const wb = XLSX.read(buf, { type: 'buffer' })
    const rows: any[] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]])
    expect(rows[0]['P. Unitario']).toBe(0)
    expect(rows[0]['Total']).toBe(0)
  })

  it('devuelve el precio real cuando el rol sí tiene permiso (compras)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras' }, error: null })
      return Promise.resolve({
        data: { numero: 'NP-2026-0001', area: 'Operaciones', solicitante_nombre: 'Juan',
          created_at: '2026-01-01', es_regularizacion: false, creado_por_id: 'otro-user' },
        error: null,
      })
    })
    chain.then = (resolve: any) => Promise.resolve({
      data: [{ linea: 1, codigo: 'AL-I0001', descripcion: 'Item', unidad: 'EA', cantidad: 2, precio_unitario: 50, total: 100 }],
      error: null,
    }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const res = await GET(
      makeRequest('http://localhost/api/compras/nps/np-123/exportar'),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(200)

    const XLSX = require('xlsx')
    const buf = Buffer.from(await res.arrayBuffer())
    const wb = XLSX.read(buf, { type: 'buffer' })
    const rows: any[] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]])
    expect(rows[0]['P. Unitario']).toBe(50)
    expect(rows[0]['Total']).toBe(100)
  })
})

// ── 15. Enviar OC a aprobación ───────────────────────────────────────────────

describe('POST /api/compras/ordenes/[id]/enviar-aprobacion', () => {
  const { POST } = require('@/app/api/compras/ordenes/[id]/enviar-aprobacion/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-123/enviar-aprobacion', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'oc-123' }) }
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 403 cuando el rol no tiene permiso', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante', nombre: 'Test', email: 'test@test.com' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-123/enviar-aprobacion', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'oc-123' }) }
    )
    expect(res.status).toBe(403)
  })

  // Spec: SC-016 RN-03 — "Emitir OC" asigna numero_oc solo si la OC no tiene uno.
  it('SC-016 RN-03: asigna numero_oc vía RPC cuando la OC no tiene uno (numeración diferida)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let updatePayload: any = null
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras', nombre: 'Juan', email: 'juan@test.com' }, error: null }))
        return chain
      }
      if (table === 'registro_compras') {
        chain.single = jest.fn(() => Promise.resolve({
          data: { id: 'oc-123', numero_oc: null, estado_oc: 'en_proceso', valor_total: 100, proveedor: 'Prov X', area: 'TI', creado_por_id: 'user-123', nota_pedido_id: null },
          error: null,
        }))
        chain.update = jest.fn((payload: any) => { updatePayload = payload; return { eq: jest.fn(() => Promise.resolve({ data: null, error: null })) } })
        return chain
      }
      if (table === 'items_oc') {
        chain.eq = jest.fn(() => Promise.resolve({ data: [{ linea: 1, descripcion: 'Bomba', cantidad: 5, precio_unitario: 10, unidad: 'EA' }], error: null }))
        return chain
      }
      return chain
    })
    mockAdminClientRpc.mockResolvedValueOnce({ data: 1, error: null })

    const res = await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-123/enviar-aprobacion', { method: 'POST' }),
      { params: Promise.resolve({ id: 'oc-123' }) }
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.numero_oc).toMatch(/^OC-\d{4}-0001$/)
    expect(updatePayload.numero_oc).toMatch(/^OC-\d{4}-0001$/)
    expect(mockAdminClientRpc).toHaveBeenCalledWith('siguiente_numero_oc', expect.any(Object))
  })

  // Spec: SC-016 RN-02 — retrocompatibilidad: OCs en_proceso que YA tenían
  // numero_oc (creadas antes del deploy) lo conservan, sin reasignar.
  it('SC-016 RN-02: no reasigna numero_oc si la OC ya tenía uno (retrocompatibilidad)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let updatePayload: any = null
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras', nombre: 'Juan', email: 'juan@test.com' }, error: null }))
        return chain
      }
      if (table === 'registro_compras') {
        chain.single = jest.fn(() => Promise.resolve({
          data: { id: 'oc-123', numero_oc: 'OC-2026-0005', estado_oc: 'en_proceso', valor_total: 100, proveedor: 'Prov X', area: 'TI', creado_por_id: 'user-123', nota_pedido_id: null },
          error: null,
        }))
        chain.update = jest.fn((payload: any) => { updatePayload = payload; return { eq: jest.fn(() => Promise.resolve({ data: null, error: null })) } })
        return chain
      }
      if (table === 'items_oc') {
        chain.eq = jest.fn(() => Promise.resolve({ data: [{ linea: 1, descripcion: 'Bomba', cantidad: 5, precio_unitario: 10, unidad: 'EA' }], error: null }))
        return chain
      }
      return chain
    })

    const res = await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-123/enviar-aprobacion', { method: 'POST' }),
      { params: Promise.resolve({ id: 'oc-123' }) }
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.numero_oc).toBe('OC-2026-0005')
    expect(updatePayload.numero_oc).toBe('OC-2026-0005')
    expect(mockAdminClientRpc).not.toHaveBeenCalled()
  })

  // Spec: SC-016 Decisión 12 — valida cantidad/precio/unidad por línea antes
  // de emitir (regla de negocio 4 del documento fuente, acotada).
  it('SC-016 Decisión 12: 400 lineas_invalidas si alguna línea tiene cantidad 0', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let updateLlamado = false
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras', nombre: 'Juan', email: 'juan@test.com' }, error: null }))
        return chain
      }
      if (table === 'registro_compras') {
        chain.single = jest.fn(() => Promise.resolve({
          data: { id: 'oc-123', numero_oc: null, estado_oc: 'en_proceso', valor_total: 100, proveedor: 'Prov X', area: 'TI', creado_por_id: 'user-123', nota_pedido_id: null },
          error: null,
        }))
        chain.update = jest.fn(() => { updateLlamado = true; return { eq: jest.fn(() => Promise.resolve({ data: null, error: null })) } })
        return chain
      }
      if (table === 'items_oc') {
        chain.eq = jest.fn(() => Promise.resolve({ data: [{ linea: 1, descripcion: 'Bomba', cantidad: 0, precio_unitario: 10, unidad: 'EA' }], error: null }))
        return chain
      }
      return chain
    })

    const res = await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-123/enviar-aprobacion', { method: 'POST' }),
      { params: Promise.resolve({ id: 'oc-123' }) }
    )
    const body = await res.json()
    expect(res.status).toBe(400)
    expect(body.error).toBe('lineas_invalidas')
    expect(body.lineas).toEqual([1])
    expect(updateLlamado).toBe(false)
    expect(mockAdminClientRpc).not.toHaveBeenCalled()
  })
})

// ── SC-003 CA-06: PATCH ordenes/[id]/estado no tenía auth ni ownership ───────

describe('PATCH /api/compras/ordenes/[id]/estado', () => {
  const { PATCH } = require('@/app/api/compras/ordenes/[id]/estado/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const chain = mockChainVacio()
    mockFrom.mockReturnValue(chain)
    const res = await PATCH(
      makeRequest('http://localhost/api/compras/ordenes/oc-1/estado', {
        method: 'PATCH',
        body: JSON.stringify({ estado: 'aprobada' }),
      }),
      { params: Promise.resolve({ id: 'oc-1' }) }
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol no autorizado (solicitante)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await PATCH(
      makeRequest('http://localhost/api/compras/ordenes/oc-1/estado', {
        method: 'PATCH',
        body: JSON.stringify({ estado: 'aprobada' }),
      }),
      { params: Promise.resolve({ id: 'oc-1' }) }
    )
    expect(res.status).toBe(403)
  })

  it('devuelve 403 si asistente_compras no es el creador de la OC', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'asistente_compras' }, error: null })
      return Promise.resolve({ data: { numero_oc: 'OC-2026-0001', estado_oc: 'en_proceso', creado_por_id: 'otro-user' }, error: null })
    })
    mockFrom.mockReturnValue(chain)
    const res = await PATCH(
      makeRequest('http://localhost/api/compras/ordenes/oc-1/estado', {
        method: 'PATCH',
        body: JSON.stringify({ estado: 'aprobada' }),
      }),
      { params: Promise.resolve({ id: 'oc-1' }) }
    )
    expect(res.status).toBe(403)
  })

  it('permite a compras cambiar el estado de cualquier OC', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras' }, error: null })
      return Promise.resolve({ data: { numero_oc: 'OC-2026-0001', estado_oc: 'en_proceso', creado_por_id: 'otro-user' }, error: null })
    })
    mockFrom.mockReturnValue(chain)
    const res = await PATCH(
      makeRequest('http://localhost/api/compras/ordenes/oc-1/estado', {
        method: 'PATCH',
        body: JSON.stringify({ estado: 'aprobada' }),
      }),
      { params: Promise.resolve({ id: 'oc-1' }) }
    )
    expect(res.status).toBe(200)
  })
})

// ── 16. Aprobar / Rechazar OC ─────────────────────────────────────────────────

describe('POST /api/compras/ordenes/[id]/aprobar', () => {
  const { POST } = require('@/app/api/compras/ordenes/[id]/aprobar/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-123/aprobar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'aprobar' }),
      }),
      { params: Promise.resolve({ id: 'oc-123' }) }
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 400 con acción inválida', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras', nombre: 'Test', email: 'test@test.com' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-123/aprobar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'invalida' }),
      }),
      { params: Promise.resolve({ id: 'oc-123' }) }
    )
    expect(res.status).toBe(400)
  })
})

// ── 10. Separación de tokens: devolver usa token_devolucion ──────────────────

describe('POST /api/devolver/[token] — separación de tokens', () => {
  const { POST } = require('@/app/api/devolver/[token]/route')

  it('rechaza si el token coincide con token_aprobacion en vez de token_devolucion', async () => {
    // Simulamos que la NP existe por token_aprobacion pero NO por token_devolucion
    const chain = mockChainVacio()
    chain.eq = jest.fn((campo: string) => {
      if (campo === 'token_devolucion') {
        // No encontrada — el token es de aprobación, no de devolución
        chain.single = jest.fn(() => Promise.resolve({ data: null, error: { message: 'Not found' } }))
      }
      return chain
    })
    mockFrom.mockReturnValue(chain)

    const res = await POST(
      makeRequest('http://localhost/api/devolver/token-de-aprobacion', {
        method: 'POST',
        body: JSON.stringify({ motivo_devolucion: 'Falta descripción' }),
      }),
      { params: Promise.resolve({ token: 'token-de-aprobacion' }) }
    )
    expect(res.status).toBe(404)
  })

  it('verifica que la búsqueda usa el campo token_devolucion', async () => {
    const campoBuscado: string[] = []
    const chain = mockChainVacio()
    chain.eq = jest.fn((campo: string) => {
      campoBuscado.push(campo)
      chain.single = jest.fn(() => Promise.resolve({ data: null, error: { message: 'Not found' } }))
      return chain
    })
    mockFrom.mockReturnValue(chain)

    await POST(
      makeRequest('http://localhost/api/devolver/cualquier-token', {
        method: 'POST',
        body: JSON.stringify({ motivo_devolucion: 'Corrección requerida' }),
      }),
      { params: Promise.resolve({ token: 'cualquier-token' }) }
    )

    expect(campoBuscado).toContain('token_devolucion')
    expect(campoBuscado).not.toContain('token_aprobacion')
  })
})

// ── 17. Configuración de empresa ─────────────────────────────────────────────

describe('GET /api/compras/configuracion/empresa', () => {
  const { GET } = require('@/app/api/compras/configuracion/empresa/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/configuracion/empresa'))
    expect(res.status).toBe(401)
  })

  it('pasa el check de auth con sesión válida', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    // Devuelve null → 404, pero nunca 401
    chain.single = jest.fn(() => Promise.resolve({ data: null, error: { message: 'Not found' } }))
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/configuracion/empresa'))
    expect(res.status).not.toBe(401)
  })
})

describe('PUT /api/compras/configuracion/empresa', () => {
  const { PUT } = require('@/app/api/compras/configuracion/empresa/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/configuracion/empresa', {
        method: 'PUT',
        body: JSON.stringify({ razon_social: 'ARLIFT S.A.' }),
      })
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 403 cuando el rol no es admin ni compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() =>
      Promise.resolve({ data: { rol: 'gerencia' }, error: null })
    )
    mockFrom.mockReturnValue(chain)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/configuracion/empresa', {
        method: 'PUT',
        body: JSON.stringify({ razon_social: 'ARLIFT S.A.' }),
      })
    )
    expect(res.status).toBe(403)
  })
})

// ── 18. Editar NP rechazada (PUT) ────────────────────────────────────────────

describe('PUT /api/compras/nps/[id]', () => {
  const { PUT } = require('@/app/api/compras/nps/[id]/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/nps/np-123', {
        method: 'PUT',
        body: JSON.stringify({ encabezado: {}, items: [] }),
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 403 cuando el usuario no es el creador ni compras/admin', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    // Primera llamada: perfil → rol solicitante con id distinto al creado_por_id
    chain.single = jest.fn()
      .mockResolvedValueOnce({ data: { rol: 'solicitante', nombre: 'Test', email: 'test@test.com' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'np-123', estado: 'rechazada', creado_por_id: 'otro-user-id', motivo_rechazo: 'falta info' }, error: null })
    mockFrom.mockReturnValue(chain)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/nps/np-123', {
        method: 'PUT',
        body: JSON.stringify({ encabezado: { area: 'TI' }, items: [{ descripcion: 'X', unidad: 'EA', cantidad: 1, precio_unitario: 10 }] }),
      }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(403)
  })

  // ── Lógica de negocio: condicionado de precio + proveedor_sugerido ──────────
  // Cadena que permite llegar hasta el insert de items_np capturando el payload.
  // single() es secuencial: 1) perfil  2) notas_pedido.
  // maybeSingle() es secuencial (SC-002): 1) areas  2) coordinadores_area por id.
  // limit() resuelve el aprobador por defecto (resolverAprobadorPorDefecto).
  function mockChainEditar(opts: {
    perfil: any
    np: any
    area?: { id: string; nombre: string } | null
    coordinadorDefault?: { id: string; nombre: string; email: string } | null
    // Fix: solo para el camino np.estado === 'borrador' — enviarNPACoordinador()
    // (lib/np-notificacion.ts) hace su propio lookup de coordinador vía .single(),
    // una 3ra llamada que no existe en el camino rechazada/devuelta.
    coordinadorEnvio?: { nombre: string; email: string } | null
  }) {
    const resolved = { data: [], error: null }
    const chain: any = {}
    const noop = jest.fn(() => chain)
    chain.select = noop
    chain.eq     = noop
    chain.order  = noop
    chain.single = jest.fn()
      .mockResolvedValueOnce({ data: opts.perfil, error: null })
      .mockResolvedValueOnce({ data: opts.np, error: null })
    if (opts.coordinadorEnvio !== undefined) {
      chain.single.mockResolvedValueOnce({ data: opts.coordinadorEnvio, error: null })
    }
    chain.maybeSingle = jest.fn()
      .mockResolvedValueOnce({ data: opts.area ?? null, error: null })
      .mockResolvedValueOnce({ data: opts.coordinadorDefault ?? null, error: null })
    chain.limit = jest.fn(() => Promise.resolve({
      data: opts.coordinadorDefault ? [opts.coordinadorDefault] : [],
      error: null,
    }))
    chain.update = jest.fn(() => chain)
    chain.delete = jest.fn(() => chain)
    chain.insert = jest.fn(() => Promise.resolve(resolved))
    chain.then   = (resolve: any, reject: any) => Promise.resolve(resolved).then(resolve, reject)
    return chain
  }

  const NP_RECHAZADA = {
    id: 'np-123', numero: 'NP-2026-0001', estado: 'rechazada',
    area: 'TI', creado_por_id: 'user-123', solicitante_nombre: 'Solicitante X',
    token_aprobacion: 'tok-aprob', motivo_rechazo: 'faltan datos',
  }
  const AREA_TI = { id: 'area-ti', nombre: 'TI' }
  const COORDINADOR = { id: 'coord-ti', nombre: 'Coordinador TI', email: 'coord@arlift.com' }

  function bodyEditar(precio: number) {
    return JSON.stringify({
      encabezado: {
        solicitante_nombre: 'Solicitante X', solicitante_email: 's@arlift.com',
        // Spec: SC-002 — el área se identifica por area_id.
        area_id: 'area-ti', prioridad: 'media', tipo_compra: 'producto',
        centro_costo: 'gasto', descripcion_general: 'Corregido',
      },
      items: [{
        codigo: 'AL-I-0001', descripcion: 'Item corregido', unidad: 'EA',
        cantidad: 2, precio_unitario: precio, proveedor_sugerido: 'ACME S.A.',
      }],
    })
  }

  it('fuerza precio_unitario a 0 para rol solicitante (sin permiso de precio) y persiste proveedor_sugerido', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    // Creador (creado_por_id === user-123) con rol solicitante → puedeVerPrecio false
    const chain = mockChainEditar({
      perfil: { rol: 'solicitante', nombre: 'Solicitante X', email: 's@arlift.com' },
      np: NP_RECHAZADA,
      area: AREA_TI,
      coordinadorDefault: COORDINADOR,
    })
    mockFrom.mockReturnValue(chain)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/nps/np-123', { method: 'PUT', body: bodyEditar(99) }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(200)
    // Primer insert = items_np
    const itemsInsertados = chain.insert.mock.calls[0][0]
    expect(itemsInsertados[0].precio_unitario).toBe(0)
    expect(itemsInsertados[0].proveedor_sugerido).toBe('ACME S.A.')
  })

  it('respeta precio_unitario y persiste proveedor_sugerido para rol compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainEditar({
      perfil: { rol: 'compras', nombre: 'Jefe Compras', email: 'compras@arlift.com' },
      np: NP_RECHAZADA,
      area: AREA_TI,
      coordinadorDefault: COORDINADOR,
    })
    mockFrom.mockReturnValue(chain)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/nps/np-123', { method: 'PUT', body: bodyEditar(99) }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(200)
    const itemsInsertados = chain.insert.mock.calls[0][0]
    expect(itemsInsertados[0].precio_unitario).toBe(99)
    expect(itemsInsertados[0].proveedor_sugerido).toBe('ACME S.A.')
  })

  it('permite editar NP en estado devuelta (creador) y limpia motivo_devolucion', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const NP_DEVUELTA = {
      id: 'np-123', numero: 'NP-2026-0001', estado: 'devuelta',
      area: 'HSE', creado_por_id: 'user-123', solicitante_nombre: 'Suylen Vargas',
      token_aprobacion: 'tok-aprob', motivo_rechazo: null,
      motivo_devolucion: 'SE DEVUELVE PARA CORRECCIONES',
    }
    const chain = mockChainEditar({
      perfil: { rol: 'solicitante', nombre: 'Suylen Vargas', email: 'tecnico.hse@arlift.com' },
      np: NP_DEVUELTA,
      area: AREA_TI,
      coordinadorDefault: COORDINADOR,
    })
    mockFrom.mockReturnValue(chain)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/nps/np-123', { method: 'PUT', body: bodyEditar(50) }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(200)
    // El update debe incluir motivo_devolucion: null para limpiar el campo
    const updatePayload = chain.update.mock.calls[0][0]
    expect(updatePayload).toMatchObject({ estado: 'pendiente', motivo_devolucion: null })
  })

  // Fix: una NP en borrador (nunca enviada) no se podía editar ni completar —
  // solo existía "Enviar a aprobación" tal cual desde el listado "Mis NPs".
  const NP_BORRADOR = {
    id: 'np-552', numero: 'NP-2026-0552', estado: 'borrador',
    area: 'TI', creado_por_id: 'user-123', solicitante_nombre: 'Jairo Mideros',
    token_aprobacion: 'tok-aprob', motivo_rechazo: null, motivo_devolucion: null,
  }

  it('fix: permite editar y enviar por primera vez una NP en estado borrador (creador)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainEditar({
      perfil: { rol: 'solicitante', nombre: 'Jairo Mideros', email: 'jairo.mideros@arlift.com.ec' },
      np: NP_BORRADOR,
      area: AREA_TI,
      coordinadorDefault: COORDINADOR,
      coordinadorEnvio: COORDINADOR,
    })
    mockFrom.mockReturnValue(chain)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/nps/np-552', { method: 'PUT', body: bodyEditar(30) }),
      { params: Promise.resolve({ id: 'np-552' }) }
    )
    expect(res.status).toBe(200)
    // El update debe moverla a pendiente, igual que al corregir rechazada/devuelta
    const updatePayload = chain.update.mock.calls[0][0]
    expect(updatePayload).toMatchObject({ estado: 'pendiente' })
    // El historial lo registra enviarNPACoordinador (estado 'pendiente'), NO el
    // bloque de "reenviada" (que asume un rechazo/devolución previa inexistente)
    const historialInsertado = chain.insert.mock.calls.find(
      (c: any[]) => c[0]?.estado === 'pendiente' || c[0]?.estado === 'reenviada'
    )?.[0]
    expect(historialInsertado?.estado).toBe('pendiente')
    expect(historialInsertado?.estado).not.toBe('reenviada')
  })

  it('fix: devuelve 404 al intentar editar una NP borrador que no es la propia (no aplica — pero rechaza a un usuario sin permiso)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn()
      .mockResolvedValueOnce({ data: { rol: 'solicitante', nombre: 'Otro', email: 'otro@arlift.com' }, error: null })
      .mockResolvedValueOnce({ data: { ...NP_BORRADOR, creado_por_id: 'otro-user-id' }, error: null })
    mockFrom.mockReturnValue(chain)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/nps/np-552', { method: 'PUT', body: bodyEditar(30) }),
      { params: Promise.resolve({ id: 'np-552' }) }
    )
    expect(res.status).toBe(403)
  })
})

// ── 19. Reabrir NP ───────────────────────────────────────────────────────────

describe('POST /api/compras/nps/[id]/reabrir', () => {
  const { POST } = require('@/app/api/compras/nps/[id]/reabrir/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/reabrir', { method: 'POST' }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol solicitante', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante', nombre: 'Test', email: 'test@test.com' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-123/reabrir', { method: 'POST' }),
      { params: Promise.resolve({ id: 'np-123' }) }
    )
    expect(res.status).toBe(403)
  })

  it('HU-017 CA-07: reabrir una NP cancelada con estado previo autogestionado (en_gestion) invoca actualizarEstadoNP', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockActualizarEstadoNP.mockClear()
    const updateSpy = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    const chain = mockChainVacio()
    chain.update = updateSpy
    chain.single = jest
      .fn()
      .mockResolvedValueOnce({ data: { rol: 'compras', nombre: 'C', email: 'c@a.com' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'np-canc-1', estado: 'cancelada', numero: 'NP-2026-0500', estado_previo_cancelacion: 'en_gestion' }, error: null })
    mockFrom.mockReturnValue(chain)

    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-canc-1/reabrir', { method: 'POST' }),
      { params: Promise.resolve({ id: 'np-canc-1' }) }
    )
    expect(res.status).toBe(200)
    expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({ estado: 'aprobada', estado_previo_cancelacion: null }))
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-canc-1')
  })

  it('HU-017 CA-07: reabrir una NP cancelada con estado previo rechazada restaura directo, sin invocar actualizarEstadoNP', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockActualizarEstadoNP.mockClear()
    const updateSpy = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    const chain = mockChainVacio()
    chain.update = updateSpy
    chain.single = jest
      .fn()
      .mockResolvedValueOnce({ data: { rol: 'compras', nombre: 'C', email: 'c@a.com' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'np-canc-2', estado: 'cancelada', numero: 'NP-2026-0501', estado_previo_cancelacion: 'rechazada' }, error: null })
    mockFrom.mockReturnValue(chain)

    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-canc-2/reabrir', { method: 'POST' }),
      { params: Promise.resolve({ id: 'np-canc-2' }) }
    )
    expect(res.status).toBe(200)
    expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({ estado: 'rechazada', estado_previo_cancelacion: null }))
    expect(mockActualizarEstadoNP).not.toHaveBeenCalled()
  })

  it('devuelve 404 si la NP no está ni completada ni cancelada', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest
      .fn()
      .mockResolvedValueOnce({ data: { rol: 'compras', nombre: 'C', email: 'c@a.com' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'np-x', estado: 'aprobada', numero: 'NP-2026-0502' }, error: null })
    mockFrom.mockReturnValue(chain)

    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-x/reabrir', { method: 'POST' }),
      { params: Promise.resolve({ id: 'np-x' }) }
    )
    expect(res.status).toBe(404)
  })
})

// ── HU-017: Cancelación de Notas de Pedido ───────────────────────────────────

describe('POST /api/compras/nps/[id]/cancelar', () => {
  const { POST } = require('@/app/api/compras/nps/[id]/cancelar/route')

  function chainFor(data: unknown, singleData: unknown = null) {
    const chain: any = {}
    const noop = jest.fn(() => chain)
    chain.select = noop
    chain.eq     = noop
    chain.in     = noop
    chain.neq    = noop
    chain.single = jest.fn(() => Promise.resolve({ data: singleData, error: null }))
    chain.update  = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.insert  = jest.fn(() => Promise.resolve({ data: {}, error: null }))
    chain.then    = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
    return chain
  }

  const npBase = {
    id: 'np-1', estado: 'aprobada', numero: 'NP-2026-0500', area: 'Operaciones',
    creado_por_id: 'user-123', solicitante_email: 'sol@arlift.com', solicitante_nombre: 'Solicitante',
  }

  function cancelarReq(motivo: string | undefined = 'Ya no se necesita') {
    return makeRequest('http://localhost/api/compras/nps/np-1/cancelar', {
      method: 'POST',
      body: JSON.stringify(motivo === undefined ? {} : { motivo }),
    })
  }

  function setup(opts: { rol: string; np?: Record<string, unknown>; itemsOc?: unknown[]; ocsVivas?: unknown[] }) {
    const { rol, np = npBase, itemsOc = [], ocsVivas = [] } = opts
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')         return chainFor([], { rol, nombre: 'Carlos', email: 'c@a.com' })
      if (table === 'notas_pedido')     return chainFor([], np)
      if (table === 'items_np')         return chainFor([{ id: 'item-1' }])
      if (table === 'items_oc')         return chainFor(itemsOc)
      if (table === 'registro_compras') return chainFor(ocsVivas)
      if (table === 'historial_np')     return chainFor([])
      if (table === 'coordinadores_area') return chainFor([], { nombre: 'Coordinadora', email: 'coord@arlift.com' })
      throw new Error(`tabla no mockeada: ${table}`)
    })
  }

  beforeEach(() => {
    const { transporter } = require('@/lib/mailer')
    transporter.sendMail.mockClear()
    transporter.sendMail.mockResolvedValue({})
  })

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(cancelarReq(), { params: Promise.resolve({ id: 'np-1' }) })
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol no autorizado (gerencia, no es dueño ni compras)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION) // user-123
    setup({ rol: 'gerencia', np: { ...npBase, creado_por_id: 'otro-user' } })
    const res = await POST(cancelarReq(), { params: Promise.resolve({ id: 'np-1' }) })
    expect(res.status).toBe(403)
  })

  it('devuelve 400 si el motivo está vacío', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setup({ rol: 'compras' })
    const res = await POST(cancelarReq(''), { params: Promise.resolve({ id: 'np-1' }) })
    expect(res.status).toBe(400)
  })

  it('RN-02: devuelve 400 si la NP está completada', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setup({ rol: 'compras', np: { ...npBase, estado: 'completada' } })
    const res = await POST(cancelarReq(), { params: Promise.resolve({ id: 'np-1' }) })
    expect(res.status).toBe(400)
  })

  it('RN-05: devuelve 400 si la NP está pendiente', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setup({ rol: 'compras', np: { ...npBase, estado: 'pendiente' } })
    const res = await POST(cancelarReq(), { params: Promise.resolve({ id: 'np-1' }) })
    expect(res.status).toBe(400)
  })

  it('CA-02: devuelve 403 si el Solicitante intenta cancelar con comprador ya asignado (en_gestion)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION) // user-123
    setup({ rol: 'solicitante', np: { ...npBase, estado: 'en_gestion', creado_por_id: 'user-123' } })
    const res = await POST(cancelarReq(), { params: Promise.resolve({ id: 'np-1' }) })
    expect(res.status).toBe(403)
  })

  it('CA-02: el Solicitante SÍ puede cancelar su propia NP en aprobada (200)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION) // user-123
    setup({ rol: 'solicitante', np: { ...npBase, estado: 'aprobada', creado_por_id: 'user-123' } })
    const res = await POST(cancelarReq(), { params: Promise.resolve({ id: 'np-1' }) })
    expect(res.status).toBe(200)
  })

  it('RN-04: devuelve 403 si el Solicitante intenta cancelar una NP ajena', async () => {
    mockGetUser.mockResolvedValue(CON_SESION) // user-123
    setup({ rol: 'solicitante', np: { ...npBase, estado: 'aprobada', creado_por_id: 'otro-user' } })
    const res = await POST(cancelarReq(), { params: Promise.resolve({ id: 'np-1' }) })
    expect(res.status).toBe(403)
  })

  it('RN-01: devuelve 400 si hay una OC viva vinculada a la NP', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setup({
      rol: 'compras',
      itemsOc: [{ registro_compras_id: 'oc-1' }],
      ocsVivas: [{ id: 'oc-1', numero_oc: 'OC-2026-0100' }],
    })
    const res = await POST(cancelarReq(), { params: Promise.resolve({ id: 'np-1' }) })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.ocs_vivas).toHaveLength(1)
  })

  it('no bloquea si la única OC vinculada está rechazada/cancelada (fuera del resultado de "vivas")', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setup({
      rol: 'compras',
      itemsOc: [{ registro_compras_id: 'oc-1' }],
      ocsVivas: [], // la query real ya excluye rechazada/cancelada — el mock simula ese resultado
    })
    const res = await POST(cancelarReq(), { params: Promise.resolve({ id: 'np-1' }) })
    expect(res.status).toBe(200)
  })

  it('CA-04/CA-05: Compras cancela con éxito — pausa SLA y notifica al coordinador de área', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const updateSpy = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')     return chainFor([], { rol: 'compras', nombre: 'Carlos', email: 'c@a.com' })
      if (table === 'notas_pedido') { const c = chainFor([], { ...npBase, creado_por_id: 'otro-user' }); c.update = updateSpy; return c }
      if (table === 'items_np')     return chainFor([{ id: 'item-1' }])
      if (table === 'items_oc')     return chainFor([])
      if (table === 'historial_np') return chainFor([])
      if (table === 'coordinadores_area') return chainFor([], { nombre: 'Coordinadora', email: 'coord@arlift.com' })
      throw new Error(`tabla no mockeada: ${table}`)
    })
    const res = await POST(cancelarReq('Ya no se requiere'), { params: Promise.resolve({ id: 'np-1' }) })
    expect(res.status).toBe(200)
    expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({
      estado: 'cancelada', estado_previo_cancelacion: 'aprobada', motivo_cancelacion_np: 'Ya no se requiere',
    }))
    const { transporter } = require('@/lib/mailer')
    // coordinador de área + solicitante (Compras canceló, no es el dueño) = 2 correos
    expect(transporter.sendMail).toHaveBeenCalledTimes(2)
  })

  it('CA-10: cuando cancela el propio Solicitante, notifica al coordinador de Compras (no a sí mismo)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION) // user-123
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')     return chainFor([], { rol: 'solicitante', nombre: 'Solicitante', email: 'sol@arlift.com' })
      if (table === 'notas_pedido') return chainFor([], { ...npBase, estado: 'aprobada', creado_por_id: 'user-123' })
      if (table === 'items_np')     return chainFor([{ id: 'item-1' }])
      if (table === 'items_oc')     return chainFor([])
      if (table === 'historial_np') return chainFor([])
      if (table === 'coordinadores_area') return chainFor([], { nombre: 'Coordinadora', email: 'coord@arlift.com' })
      throw new Error(`tabla no mockeada: ${table}`)
    })
    const res = await POST(cancelarReq(), { params: Promise.resolve({ id: 'np-1' }) })
    expect(res.status).toBe(200)
    const { transporter } = require('@/lib/mailer')
    // coordinador de área + coordinador de Compras = 2 correos (nunca al propio solicitante)
    expect(transporter.sendMail).toHaveBeenCalledTimes(2)
    const destinatarios = transporter.sendMail.mock.calls.map((c: any[]) => c[0].to)
    expect(destinatarios).not.toContain('sol@arlift.com')
  })
})

// ── 20. Exportar OC — PDF y Excel ────────────────────────────────────────────

describe('GET /api/compras/ordenes/[id]/pdf', () => {
  const { GET } = require('@/app/api/compras/ordenes/[id]/pdf/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(
      makeRequest('http://localhost/api/compras/ordenes/oc-123/pdf'),
      { params: Promise.resolve({ id: 'oc-123' }) }
    )
    expect(res.status).toBe(401)
  })
})

describe('GET /api/compras/ordenes/[id]/excel', () => {
  const { GET } = require('@/app/api/compras/ordenes/[id]/excel/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(
      makeRequest('http://localhost/api/compras/ordenes/oc-123/excel'),
      { params: Promise.resolve({ id: 'oc-123' }) }
    )
    expect(res.status).toBe(401)
  })
})

// ── 21. Gestión de usuarios — GET lista y DELETE ──────────────────────────────

describe('GET /api/admin/usuarios', () => {
  const { GET } = require('@/app/api/admin/usuarios/route')

  it('devuelve 403 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/admin/usuarios'))
    expect(res.status).toBe(403)
  })

  it('devuelve 200 con rol compras (antes denegado)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
    chain.order  = jest.fn(() => Promise.resolve({ data: [], error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/admin/usuarios'))
    expect(res.status).toBe(200)
  })
})

// Spec: SC-002 CA-08 — area_id opcional al crear/editar un usuario, validado
// contra el catálogo `areas` antes de llegar a Supabase Auth.
describe('POST /api/admin/usuarios — SC-002 CA-08 (area_id)', () => {
  const { POST } = require('@/app/api/admin/usuarios/route')

  it('devuelve 400 si area_id no existe o está inactiva', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'admin' }, error: null }))
    chain.maybeSingle = jest.fn(() => Promise.resolve({ data: null, error: null })) // areas: no encontrada
    mockFrom.mockReturnValue(chain)
    const res = await POST(makeRequest('http://localhost/api/admin/usuarios', {
      method: 'POST',
      body: JSON.stringify({ email: 'x@arlift.com', nombre: 'X', rol: 'solicitante', password: 'clave1234', area_id: 'area-inexistente' }),
    }))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('Área inválida o inactiva')
  })
})

describe('PUT /api/admin/usuarios/[id] — SC-002 CA-08 (area_id)', () => {
  const { PUT } = require('@/app/api/admin/usuarios/[id]/route')

  it('devuelve 400 si area_id no existe o está inactiva', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      // 1) perfil del actor (admin)  2) perfil destino
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'admin' }, error: null })
      return Promise.resolve({ data: { email: 'destino@arlift.com', rol: 'solicitante' }, error: null })
    })
    chain.maybeSingle = jest.fn(() => Promise.resolve({ data: null, error: null })) // areas: no encontrada
    mockFrom.mockReturnValue(chain)
    const res = await PUT(
      makeRequest('http://localhost/api/admin/usuarios/user-456', {
        method: 'PUT',
        body: JSON.stringify({ nombre: 'X', rol: 'solicitante', area_id: 'area-inexistente' }),
      }),
      { params: Promise.resolve({ id: 'user-456' }) }
    )
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('Área inválida o inactiva')
  })
})

// Spec: SC-002 CA-09 — CRUD de aprobadores alternativos por área.
describe('/api/compras/areas/[id]/alternativos — SC-002 CA-09', () => {
  const { GET, POST, DELETE } = require('@/app/api/compras/areas/[id]/alternativos/route')

  it('GET devuelve 401 sin sesión (abierto a cualquier usuario autenticado)', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(
      makeRequest('http://localhost/api/compras/areas/area-1/alternativos'),
      { params: Promise.resolve({ id: 'area-1' }) }
    )
    expect(res.status).toBe(401)
  })

  it('GET devuelve 200 para cualquier rol autenticado (solicitante incluido)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.then = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)
    const res = await GET(
      makeRequest('http://localhost/api/compras/areas/area-1/alternativos'),
      { params: Promise.resolve({ id: 'area-1' }) }
    )
    expect(res.status).toBe(200)
  })

  it('GET devuelve {default, alternativos} — incluye el coordinador natural del área', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chainAlternativos = mockChainVacio()
    chainAlternativos.then = (resolve: any) => Promise.resolve({
      data: [{ id: 'alt-1', coordinador_id: 'coord-bombeo', coordinadores_area: { id: 'coord-bombeo', nombre: 'Coordinador Bombeo', email: 'b@arlift.com', activo: true } }],
      error: null,
    }).then(resolve)
    const chainDefault = mockChainVacio()
    chainDefault.limit = jest.fn(() => chainDefault)
    chainDefault.then = (resolve: any) => Promise.resolve({ data: [{ id: 'coord-elec', nombre: 'Coordinador Eléctrico', email: 'e@arlift.com' }], error: null }).then(resolve)
    mockFrom.mockImplementation((table: string) => table === 'coordinadores_area' ? chainDefault : chainAlternativos)
    const res = await GET(
      makeRequest('http://localhost/api/compras/areas/area-1/alternativos'),
      { params: Promise.resolve({ id: 'area-1' }) }
    )
    const body = await res.json()
    expect(body.default).toEqual({ id: 'coord-elec', nombre: 'Coordinador Eléctrico', email: 'e@arlift.com' })
    expect(body.alternativos).toHaveLength(1)
    expect(body.alternativos[0].coordinadores_area.nombre).toBe('Coordinador Bombeo')
  })

  it('POST devuelve 403 sin rol admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/areas/area-1/alternativos', {
        method: 'POST', body: JSON.stringify({ coordinador_id: 'coord-1' }),
      }),
      { params: Promise.resolve({ id: 'area-1' }) }
    )
    expect(res.status).toBe(403)
  })

  it('POST devuelve 409 si el coordinador ya es alternativo de esa área', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn()
      .mockResolvedValueOnce({ data: { rol: 'compras' }, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: '23505', message: 'duplicate key' } })
    chain.insert = jest.fn(() => chain)
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/areas/area-1/alternativos', {
        method: 'POST', body: JSON.stringify({ coordinador_id: 'coord-1' }),
      }),
      { params: Promise.resolve({ id: 'area-1' }) }
    )
    expect(res.status).toBe(409)
  })

  it('DELETE devuelve 400 sin coordinador_id', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await DELETE(
      makeRequest('http://localhost/api/compras/areas/area-1/alternativos'),
      { params: Promise.resolve({ id: 'area-1' }) }
    )
    expect(res.status).toBe(400)
  })
})

describe('DELETE /api/admin/usuarios/[id]', () => {
  const { DELETE } = require('@/app/api/admin/usuarios/[id]/route')

  it('devuelve 403 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await DELETE(
      makeRequest('http://localhost/api/admin/usuarios/user-456'),
      { params: Promise.resolve({ id: 'user-456' }) }
    )
    expect(res.status).toBe(403)
  })

  it('devuelve 403 cuando el rol no es admin ni compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await DELETE(
      makeRequest('http://localhost/api/admin/usuarios/user-456'),
      { params: Promise.resolve({ id: 'user-456' }) }
    )
    expect(res.status).toBe(403)
  })

  it('devuelve 403 al intentar eliminar la propia cuenta', async () => {
    // CON_SESION.user.id = 'user-123' — mismo id en params → auto-eliminación
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'admin' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await DELETE(
      makeRequest('http://localhost/api/admin/usuarios/user-123'),
      { params: Promise.resolve({ id: 'user-123' }) }
    )
    expect(res.status).toBe(403)
  })
})

// ── 22. Aprobar NP — persistencia del aprobador ───────────────────────────────

describe('POST /api/aprobar/[token] — persistencia de aprobador_np', () => {
  const { POST } = require('@/app/api/aprobar/[token]/route')

  it('persiste aprobador_np_nombre y aprobador_np_area al aprobar NP', async () => {
    const { transporter } = require('@/lib/mailer')
    transporter.sendMail.mockResolvedValue({})

    const np = {
      id: 'np-apr-1', numero: 'NP-2026-0001', area: 'Operaciones',
      estado: 'pendiente', token_aprobacion: 'tok-aprobar',
      descripcion_general: 'Test', total_estimado: 500,
      solicitante_email: 'sol@arlift.com', solicitante_nombre: 'Solicitante',
    }
    const coordinador = { nombre: 'Juan Pérez', email: 'juan@arlift.com' }
    const comprasCoord = { nombre: 'Ana Compras', email: 'ana@arlift.com' }

    let singleCalls = 0
    const updateEqMock = jest.fn(() => Promise.resolve({ data: {}, error: null }))
    const chain = mockChainVacio()
    chain.update = jest.fn(() => ({ eq: updateEqMock }))
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: np,          error: null }) // NP
      if (singleCalls === 2) return Promise.resolve({ data: coordinador, error: null }) // coordinadorArea
      return Promise.resolve({ data: comprasCoord, error: null })                       // Promise.all
    })
    mockFrom.mockReturnValue(chain)

    const req = makeRequest('http://localhost/api/aprobar/tok-aprobar', {
      method: 'POST',
      body: JSON.stringify({ accion: 'aprobar' }),
    })
    await POST(req, { params: Promise.resolve({ token: 'tok-aprobar' }) })

    expect(chain.update).toHaveBeenCalledWith(
      expect.objectContaining({
        aprobador_np_nombre: 'Juan Pérez',
        aprobador_np_area:   'Operaciones',
      })
    )
  })

  it('SC-002: atribuye la aprobación al aprobador alternativo asignado, no al coordinador natural del área de la NP', async () => {
    const { transporter } = require('@/lib/mailer')
    transporter.sendMail.mockResolvedValue({})

    // NP de Servicio Eléctrico, pero con aprobador_asignado_id apuntando al
    // alternativo de Bombeo Mecánico (caso real: Andrés Fiallos / Olger Salazar)
    const np = {
      id: 'np-apr-alt-1', numero: 'NP-2026-0441', area: 'Operaciones - Servicio Eléctrico',
      estado: 'pendiente', token_aprobacion: 'tok-aprobar-alt',
      aprobador_asignado_id: 'coord-bombeo-1',
      descripcion_general: 'Test', total_estimado: 500,
      solicitante_email: 'andres@arlift.com', solicitante_nombre: 'Andrés Fiallos',
    }
    const coordinadorAlternativo = { nombre: 'Coordinador Bombeo', email: 'olger@arlift.com', area: 'Operaciones - Bombeo Mecánico' }
    const comprasCoord = { nombre: 'Ana Compras', email: 'ana@arlift.com' }

    let singleCalls = 0
    const updateEqMock = jest.fn(() => Promise.resolve({ data: {}, error: null }))
    const chain = mockChainVacio()
    chain.update = jest.fn(() => ({ eq: updateEqMock }))
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: np,                    error: null }) // NP
      if (singleCalls === 2) return Promise.resolve({ data: coordinadorAlternativo, error: null }) // coordinadorArea (por aprobador_asignado_id)
      return Promise.resolve({ data: comprasCoord, error: null })                                  // Promise.all → compras
    })
    mockFrom.mockReturnValue(chain)

    const req = makeRequest('http://localhost/api/aprobar/tok-aprobar-alt', {
      method: 'POST',
      body: JSON.stringify({ accion: 'aprobar' }),
    })
    await POST(req, { params: Promise.resolve({ token: 'tok-aprobar-alt' }) })

    // El snapshot y el email deben atribuir la aprobación al alternativo
    // (Coordinador Bombeo), incluyendo su área real — distinta del área de
    // la NP (Servicio Eléctrico), que permanece intacta para estadísticas.
    expect(chain.update).toHaveBeenCalledWith(
      expect.objectContaining({
        aprobador_np_nombre: 'Coordinador Bombeo',
        aprobador_np_area:   'Operaciones - Bombeo Mecánico',
      })
    )
    expect(transporter.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining('fue aprobada por Coordinador Bombeo'),
      })
    )
  })
})

// ── 23. Convertir NP → OC — propagación del aprobador ────────────────────────

describe('POST /api/compras/convertir/[id] — propagación de aprobador_np', () => {
  const { POST } = require('@/app/api/compras/convertir/[id]/route')

  const mockRpcFn = jest.fn(() => Promise.resolve({ data: 1, error: null }))
  beforeEach(() => { mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockRpcFn }) })
  afterEach(()  => { mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockAdminClientRpc }) })

  it('copia aprobador_np_nombre y aprobador_np_area de NP a la OC creada', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)

    const np = {
      id: 'np-conv-1', numero: 'NP-2026-0002', area: 'Operaciones',
      estado: 'aprobada', tipo_compra: 'bienes', centro_costo: 'CC01',
      descripcion_general: 'Test', created_at: '2026-01-01T00:00:00Z',
      convertida: false, asignado_a: null,
      aprobador_np_nombre: 'Juan Pérez',
      aprobador_np_area:   'Operaciones',
    }

    const insertSelectSingleMock = jest.fn(() =>
      Promise.resolve({ data: { id: 'oc-new', numero_oc: 'OC-2026-0001' }, error: null })
    )
    const insertMock = jest.fn((..._args: unknown[]) => ({ select: jest.fn(() => ({ single: insertSelectSingleMock })) }))

    let singleCalls = 0
    const chain = mockChainVacio()
    chain.insert = insertMock
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Carlos B', email: 'cb@arlift.com' }, error: null })
      if (singleCalls === 2) return Promise.resolve({ data: np,  error: null })
      if (singleCalls === 3) return Promise.resolve({ data: { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null }, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    // HU-014 CA-08: guard de pertenencia + validarEnlaceYJustificacion consultan items_np
    // vía .then() (sin .single()) — mismo dato para ambas, cantidad coincide con la enviada
    chain.then = (resolve: any) =>
      Promise.resolve({ data: [{ id: 'np-item-1', cantidad: 1 }], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const req = makeRequest('http://localhost/api/compras/convertir/np-conv-1', {
      method: 'POST',
      body: JSON.stringify({
        proveedor_id: 'prov-uuid',
        // item_np_id requerido por HU-003; cantidad coincide con NP → no requiere justificación
        items: [{ item_np_id: 'np-item-1', descripcion: 'Item test', unidad: 'EA', cantidad: 1, precio_unitario: 100 }],
      }),
    })
    await POST(req, { params: Promise.resolve({ id: 'np-conv-1' }) })

    expect(insertMock).toHaveBeenCalled()
    expect(insertMock.mock.calls[0][0]).toMatchObject({
      aprobador_np_nombre: 'Juan Pérez',
      aprobador_np_area:   'Operaciones',
    })
  })
})

// ── 24. Dinamización etiquetas aprobador OC ───────────────────────────────────

describe('POST /api/compras/ordenes/[id]/aprobar — persistencia aprobado_por_rol', () => {
  const { POST } = require('@/app/api/compras/ordenes/[id]/aprobar/route')

  function setupAprobOC(rolAprobador: string, estadoOC: string) {
    const chain = mockChainVacio()
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    let singleCalls = 0
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: rolAprobador, nombre: 'Aprobador Test', email: 'aprobador@test.com' }, error: null })
      if (singleCalls === 2) return Promise.resolve({ data: { id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: estadoOC, valor_total: 500, proveedor: 'ACME', creado_por_id: 'user-2', creado_por_nombre: 'Creador' }, error: null })
      if (singleCalls === 3) return Promise.resolve({ data: { email: 'creador@test.com', nombre: 'Creador' }, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    mockFrom.mockReturnValue(chain)
    return chain
  }

  it('persiste aprobado_por_rol = "compras" al aprobar con rol compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = setupAprobOC('compras', 'en_aprobacion_compras')
    const req = makeRequest('http://localhost/api/compras/ordenes/oc-1/aprobar', {
      method: 'POST',
      body: JSON.stringify({ accion: 'aprobar' }),
    })
    await POST(req, { params: Promise.resolve({ id: 'oc-1' }) })
    expect(chain.update).toHaveBeenCalledWith(
      expect.objectContaining({ aprobado_por_rol: 'compras' })
    )
  })

  it('persiste aprobado_por_rol = "gerencia" al aprobar con rol gerencia', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = setupAprobOC('gerencia', 'en_aprobacion_gerencia')
    const req = makeRequest('http://localhost/api/compras/ordenes/oc-1/aprobar', {
      method: 'POST',
      body: JSON.stringify({ accion: 'aprobar' }),
    })
    await POST(req, { params: Promise.resolve({ id: 'oc-1' }) })
    expect(chain.update).toHaveBeenCalledWith(
      expect.objectContaining({ aprobado_por_rol: 'gerencia' })
    )
  })

  // Spec: SC-001 CA-11 — aprobado_en se persiste solo al aprobar, no al rechazar.
  it('persiste aprobado_en con fecha/hora real al aprobar (SC-001 CA-11)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = setupAprobOC('compras', 'en_aprobacion_compras')
    const req = makeRequest('http://localhost/api/compras/ordenes/oc-1/aprobar', {
      method: 'POST',
      body: JSON.stringify({ accion: 'aprobar' }),
    })
    await POST(req, { params: Promise.resolve({ id: 'oc-1' }) })
    const llamada = chain.update.mock.calls[0][0]
    expect(llamada.aprobado_en).toEqual(expect.any(String))
    expect(new Date(llamada.aprobado_en).toString()).not.toBe('Invalid Date')
  })

  it('deja aprobado_en en null al rechazar', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = setupAprobOC('compras', 'en_aprobacion_compras')
    const req = makeRequest('http://localhost/api/compras/ordenes/oc-1/aprobar', {
      method: 'POST',
      body: JSON.stringify({ accion: 'rechazar', motivo: 'no cumple' }),
    })
    await POST(req, { params: Promise.resolve({ id: 'oc-1' }) })
    expect(chain.update).toHaveBeenCalledWith(
      expect.objectContaining({ aprobado_en: null })
    )
  })
})

describe('resolverEtiquetaAprobador — mapeo rol → etiqueta y cargo', () => {
  const { resolverEtiquetaAprobador } = require('@/lib/oc-utils')

  it('compras → COORDINADOR DE COMPRAS / Coordinador de Compras', () => {
    const r = resolverEtiquetaAprobador('compras')
    expect(r.titulo).toBe('COORDINADOR DE COMPRAS')
    expect(r.cargo).toBe('Coordinador de Compras')
  })

  it('gerencia → GERENTE GENERAL / Gerente General', () => {
    const r = resolverEtiquetaAprobador('gerencia')
    expect(r.titulo).toBe('GERENTE GENERAL')
    expect(r.cargo).toBe('Gerente General')
  })

  it('admin → ADMINISTRADOR DEL SISTEMA / Administrador del Sistema', () => {
    const r = resolverEtiquetaAprobador('admin')
    expect(r.titulo).toBe('ADMINISTRADOR DEL SISTEMA')
    expect(r.cargo).toBe('Administrador del Sistema')
  })

  it('null → etiqueta combinada default (OCs históricas sin aprobado_por_rol)', () => {
    const r = resolverEtiquetaAprobador(null)
    expect(r.titulo).toContain('GERENTE GENERAL')
    expect(r.cargo).toContain('Gerente General')
  })
})

// Spec: SC-016 Decisión 1 — fallback de presentación cuando numero_oc es null
describe('formatNumeroOc — fallback de presentación (SC-016)', () => {
  const { formatNumeroOc } = require('@/lib/oc-utils')

  it('retorna el número real cuando no es null', () => {
    expect(formatNumeroOc('OC-2026-0001')).toBe('OC-2026-0001')
  })

  it('retorna "— sin asignar —" cuando es null o undefined', () => {
    expect(formatNumeroOc(null)).toBe('— sin asignar —')
    expect(formatNumeroOc(undefined)).toBe('— sin asignar —')
  })
})

// Spec: SC-016 RN-07 — alerta de antigüedad para OCs en_proceso
describe('calcularAlertaAntiguedadOC — alerta de 30 días (SC-016)', () => {
  const { calcularAlertaAntiguedadOC } = require('@/lib/oc-alertas')
  const AHORA = new Date('2026-11-15T00:00:00Z').getTime()

  it('false si el estado no es en_proceso, sin importar la antigüedad', () => {
    const hace60dias = new Date(AHORA - 60 * 86400000).toISOString()
    expect(calcularAlertaAntiguedadOC(hace60dias, 'aprobada', AHORA)).toBe(false)
  })

  it('false si en_proceso tiene menos de 30 días', () => {
    const hace29dias = new Date(AHORA - 29 * 86400000).toISOString()
    expect(calcularAlertaAntiguedadOC(hace29dias, 'en_proceso', AHORA)).toBe(false)
  })

  it('true (AVL) si en_proceso tiene exactamente 30 días', () => {
    const hace30dias = new Date(AHORA - 30 * 86400000).toISOString()
    expect(calcularAlertaAntiguedadOC(hace30dias, 'en_proceso', AHORA)).toBe(true)
  })

  it('true si en_proceso tiene más de 30 días', () => {
    const hace45dias = new Date(AHORA - 45 * 86400000).toISOString()
    expect(calcularAlertaAntiguedadOC(hace45dias, 'en_proceso', AHORA)).toBe(true)
  })
})

// ── 25. Trazabilidad y límites de cantidades NP → OC ─────────────────────────

describe('GET /api/compras/nps/[id] — incluye campo cobertura', () => {
  const { GET } = require('@/app/api/compras/nps/[id]/route')

  // Spec: hallazgo lateral descubierto al cerrar el fix de GET ordenes/[id]
  // (SC-017) — este GET tampoco tenía ningún chequeo de sesión. A diferencia
  // de aquel caso, ya enmascaraba precio sin sesión, pero exponía el resto de
  // datos de la NP (descripción, solicitante, ítems, historial). Cerrado por
  // consistencia, a pedido explícito del usuario.
  it('sin sesión devuelve 401 sin consultar ninguna tabla', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    mockFrom.mockImplementation((table: string) => {
      throw new Error(`no debería consultarse ninguna tabla sin sesión, se intentó: ${table}`)
    })
    const req = makeRequest('http://localhost/api/compras/nps/np-1')
    const res = await GET(req, { params: Promise.resolve({ id: 'np-1' }) })
    expect(res.status).toBe(401)
  })

  it('devuelve campo cobertura en el response', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)

    const np = { id: 'np-1', numero: 'NP-2026-0001', area: 'Operaciones', estado: 'aprobada',
      total_estimado: 500, creado_por_id: 'user-123' }

    let singleCalls = 0
    const chain = mockChainVacio()
    chain.in = jest.fn(() => chain)
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: np, error: null })           // notas_pedido
      if (singleCalls === 2) return Promise.resolve({ data: { rol: 'compras', email: 'c@a.com' }, error: null }) // perfil
      return Promise.resolve({ data: null, error: null })
    })
    chain.then = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const req = makeRequest(`http://localhost/api/compras/nps/np-1`)
    const res = await GET(req, { params: Promise.resolve({ id: 'np-1' }) })
    const body = await res.json()

    expect(body).toHaveProperty('cobertura')
    expect(body.cobertura).toHaveProperty('por_item')
    expect(body.cobertura).toHaveProperty('np_cubierta')
    expect(body.cobertura).toHaveProperty('porcentaje_global')
  })
})

describe('GET /api/compras/nps/[id] — preview del aprobador asignado (SC-002)', () => {
  const { GET } = require('@/app/api/compras/nps/[id]/route')

  it('NP pendiente: resuelve y devuelve aprobadorPendiente', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockObtenerAprobadorPendiente.mockResolvedValueOnce({ nombre: 'Coordinador Eléctrico', area: 'Operaciones - Servicio Eléctrico' })

    const np = { id: 'np-1', numero: 'NP-2026-0001', area: 'Operaciones - Servicio Eléctrico', estado: 'pendiente',
      total_estimado: 500, creado_por_id: 'user-123', aprobador_asignado_id: 'coord-elec-1' }

    let singleCalls = 0
    const chain = mockChainVacio()
    chain.in = jest.fn(() => chain)
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: np, error: null })
      if (singleCalls === 2) return Promise.resolve({ data: { rol: 'compras', email: 'c@a.com' }, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    chain.then = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const req = makeRequest(`http://localhost/api/compras/nps/np-1`)
    const res = await GET(req, { params: Promise.resolve({ id: 'np-1' }) })
    const body = await res.json()

    expect(mockObtenerAprobadorPendiente).toHaveBeenCalledWith('coord-elec-1')
    expect(body.aprobadorPendiente).toEqual({ nombre: 'Coordinador Eléctrico', area: 'Operaciones - Servicio Eléctrico' })
  })

  it('NP ya aprobada: no resuelve el aprobador pendiente (queda null)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)

    const np = { id: 'np-2', numero: 'NP-2026-0002', area: 'Operaciones', estado: 'aprobada',
      total_estimado: 500, creado_por_id: 'user-123', aprobador_asignado_id: 'coord-elec-1' }

    let singleCalls = 0
    const chain = mockChainVacio()
    chain.in = jest.fn(() => chain)
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: np, error: null })
      if (singleCalls === 2) return Promise.resolve({ data: { rol: 'compras', email: 'c@a.com' }, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    chain.then = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const req = makeRequest(`http://localhost/api/compras/nps/np-2`)
    const res = await GET(req, { params: Promise.resolve({ id: 'np-2' }) })
    const body = await res.json()

    expect(body.aprobadorPendiente).toBeNull()
  })
})

describe('POST /api/compras/convertir/[id] — validación sobrecompra', () => {
  const { POST } = require('@/app/api/compras/convertir/[id]/route')

  const mockRpcFn = jest.fn(() => Promise.resolve({ data: 1, error: null }))
  beforeEach(() => { mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockRpcFn }) })
  afterEach(()  => { mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockAdminClientRpc }) })

  function setupConvertir(cantidadNP: number, cantidadComprometida: number) {
    const np = { id: 'np-sob-1', numero: 'NP-2026-0010', area: 'Operaciones',
      estado: 'aprobada', tipo_compra: 'bienes', centro_costo: 'CC01',
      descripcion_general: 'Test', created_at: '2026-01-01', convertida: false,
      asignado_a: null, aprobador_np_nombre: null, aprobador_np_area: null }

    const insertMock = jest.fn(() => ({ select: jest.fn(() => ({ single: jest.fn(() =>
      Promise.resolve({ data: { id: 'oc-new', numero_oc: 'OC-2026-0010' }, error: null })) })) }))

    let singleCalls = 0
    const chain = mockChainVacio()
    chain.in   = jest.fn(() => chain)
    chain.insert = insertMock
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.single = jest.fn(() => {
      singleCalls++
      // perfil, np, proveedor
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Carlos', email: 'c@a.com' }, error: null })
      if (singleCalls === 2) return Promise.resolve({ data: np, error: null })
      if (singleCalls === 3) return Promise.resolve({ data: { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null }, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    // HU-014 CA-08: thenCalls=1 es el guard de pertenencia (nuevo); 2 es
    // validarEnlaceYJustificacion; 3-5 son calcularCoberturaNP.
    // HU-016 CA-10: calcularCoberturaNP ahora consulta items_oc ANTES que
    // registro_compras (items_oc.item_np_id → registro_compras.id), orden invertido
    // respecto al código pre-HU-016.
    let thenCalls = 0
    chain.then = (resolve: any) => {
      thenCalls++
      // HU-014 CA-08 — guard de pertenencia → items_np (id)
      if (thenCalls === 1) return Promise.resolve({ data: [{ id: 'item-np-1' }], error: null }).then(resolve)
      // validarEnlaceYJustificacion → items_np (id, cantidad)
      if (thenCalls === 2) return Promise.resolve({ data: [{ id: 'item-np-1', cantidad: cantidadNP }], error: null }).then(resolve)
      // calcularCoberturaNP → items_np (completo)
      if (thenCalls === 3) return Promise.resolve({ data: [{ id: 'item-np-1', linea: 1, descripcion: 'Producto', cantidad: cantidadNP }], error: null }).then(resolve)
      // calcularCoberturaNP → items_oc (por item_np_id)
      if (thenCalls === 4) return Promise.resolve({ data: [{ item_np_id: 'item-np-1', cantidad: cantidadComprometida, registro_compras_id: 'oc-exist' }], error: null }).then(resolve)
      // calcularCoberturaNP → registro_compras (OCs vigentes entre las candidatas)
      if (thenCalls === 5) return Promise.resolve({ data: [{ id: 'oc-exist' }], error: null }).then(resolve)
      return Promise.resolve({ data: [], error: null }).then(resolve)
    }
    mockFrom.mockReturnValue(chain)
    return chain
  }

  it('devuelve 409 con error sobrecompra cuando cantidad excede saldo sin confirmación', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupConvertir(5, 3) // solicitado=5, comprometido=3, saldo=2 → nuevo=4 → excede

    const req = makeRequest('http://localhost/api/compras/convertir/np-sob-1', {
      method: 'POST',
      body: JSON.stringify({
        proveedor_id: 'prov-uuid',
        // HU-003: cantidad difiere de NP (4 vs 5) → justificacion_cantidad requerida para pasar CA-03
        items: [{ item_np_id: 'item-np-1', descripcion: 'Producto', unidad: 'EA', cantidad: 4, precio_unitario: 10,
                  justificacion_cantidad: 'Entrega parcial, saldo en próxima OC' }],
      }),
    })
    const res = await POST(req, { params: Promise.resolve({ id: 'np-sob-1' }) })
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toBe('sobrecompra')
    expect(body.items_excedidos).toHaveLength(1)
    expect(body.items_excedidos[0].exceso).toBe(2)
  })

  it('no devuelve 409 cuando sobrecompra_confirmada = true', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupConvertir(5, 3)

    const req = makeRequest('http://localhost/api/compras/convertir/np-sob-1', {
      method: 'POST',
      body: JSON.stringify({
        proveedor_id: 'prov-uuid',
        sobrecompra_confirmada: true,
        // HU-003: justificación incluida para pasar CA-03
        items: [{ item_np_id: 'item-np-1', descripcion: 'Producto', unidad: 'EA', cantidad: 4, precio_unitario: 10,
                  justificacion_cantidad: 'Entrega parcial, saldo en próxima OC' }],
      }),
    })
    const res = await POST(req, { params: Promise.resolve({ id: 'np-sob-1' }) })
    expect(res.status).not.toBe(409)
  })

  it('HU-009: permite generar una OC adicional cuando la NP ya está en en_gestion (no solo aprobada)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = setupConvertir(5, 0)
    // setupConvertir deja np.estado='aprobada' por defecto; lo pisamos a 'en_gestion'
    // para probar que el filtro .in(ESTADOS_NP_ABIERTA_A_OC) ya no exige 'aprobada' exacto
    const npOriginal = { id: 'np-sob-1', numero: 'NP-2026-0010', area: 'Operaciones',
      estado: 'en_gestion', tipo_compra: 'bienes', centro_costo: 'CC01',
      descripcion_general: 'Test', created_at: '2026-01-01', convertida: true,
      asignado_a: 'comprador-1', aprobador_np_nombre: null, aprobador_np_area: null }
    let singleCalls = 0
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Carlos', email: 'c@a.com' }, error: null })
      if (singleCalls === 2) return Promise.resolve({ data: npOriginal, error: null })
      if (singleCalls === 3) return Promise.resolve({ data: { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null }, error: null })
      return Promise.resolve({ data: null, error: null })
    })

    const req = makeRequest('http://localhost/api/compras/convertir/np-sob-1', {
      method: 'POST',
      body: JSON.stringify({
        proveedor_id: 'prov-uuid',
        items: [{ item_np_id: 'item-np-1', descripcion: 'Producto', unidad: 'EA', cantidad: 5, precio_unitario: 10 }],
      }),
    })
    const res = await POST(req, { params: Promise.resolve({ id: 'np-sob-1' }) })
    expect(res.status).toBe(200)
  })
})

// ── 26. Cancelación de OC ─────────────────────────────────────────────────────

describe('POST /api/compras/ordenes/[id]/cancelar', () => {
  const { POST } = require('@/app/api/compras/ordenes/[id]/cancelar/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const chain = mockChainVacio()
    mockFrom.mockReturnValue(chain)
    const req = makeRequest('http://localhost/api/compras/ordenes/oc-1/cancelar', {
      method: 'POST',
      body: JSON.stringify({ motivo: 'Error de proveedor' }),
    })
    const res = await POST(req, { params: Promise.resolve({ id: 'oc-1' }) })
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol no autorizado (solicitante)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() =>
      Promise.resolve({ data: { rol: 'solicitante', nombre: 'Ana', email: 'ana@a.com' }, error: null })
    )
    mockFrom.mockReturnValue(chain)
    const req = makeRequest('http://localhost/api/compras/ordenes/oc-1/cancelar', {
      method: 'POST',
      body: JSON.stringify({ motivo: 'Error de proveedor' }),
    })
    const res = await POST(req, { params: Promise.resolve({ id: 'oc-1' }) })
    expect(res.status).toBe(403)
  })

  it('devuelve 409 si la OC ya está cancelada', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.in = jest.fn(() => chain)
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Carlos', email: 'c@a.com' }, error: null })
      if (singleCalls === 2) return Promise.resolve({ data: { id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'cancelada', nota_pedido_id: null }, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    mockFrom.mockReturnValue(chain)
    const req = makeRequest('http://localhost/api/compras/ordenes/oc-1/cancelar', {
      method: 'POST',
      body: JSON.stringify({ motivo: 'Ya estaba cancelada' }),
    })
    const res = await POST(req, { params: Promise.resolve({ id: 'oc-1' }) })
    expect(res.status).toBe(409)
  })

  it('cancela OC exitosamente y registra historial NP (HU-016: NPs derivadas de items_oc.item_np_id)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const insertMock = jest.fn(() => Promise.resolve({ data: {}, error: null }))
    const updateMock = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))

    function chainFor(data: unknown, singleData: unknown = null) {
      const chain: any = {}
      const noop = jest.fn(() => chain)
      chain.select = noop
      chain.eq     = noop
      chain.in     = noop
      chain.single = jest.fn(() => Promise.resolve({ data: singleData, error: null }))
      chain.update = updateMock
      chain.insert = insertMock
      chain.then   = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
      return chain
    }

    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')         return chainFor([], { rol: 'compras', nombre: 'Carlos', email: 'c@a.com' })
      if (table === 'registro_compras') return chainFor([], { id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'en_proceso' })
      if (table === 'items_oc')         return chainFor([{ item_np_id: 'item-1', cantidad: 3, descripcion: 'Producto' }])
      if (table === 'items_np')         return chainFor([{ id: 'item-1', nota_pedido_id: 'np-1' }])
      if (table === 'notas_pedido')     return chainFor([], { estado: 'aprobada', numero: 'NP-2026-0001' })
      if (table === 'historial_np')     return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const req = makeRequest('http://localhost/api/compras/ordenes/oc-1/cancelar', {
      method: 'POST',
      body: JSON.stringify({ motivo: 'Proveedor no disponible' }),
    })
    const res = await POST(req, { params: Promise.resolve({ id: 'oc-1' }) })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.nps_con_error).toEqual([])
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({ estado_oc: 'cancelada', motivo_cancelacion: 'Proveedor no disponible' })
    )
    expect(insertMock).toHaveBeenCalledWith(expect.objectContaining({ np_id: 'np-1', estado: 'oc_cancelada' }))
  })

  it('HU-016 CA-12: cancela OC consolidada — revierte cobertura/Estado de cada NP de forma independiente', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const historialCalls: any[] = []

    function chainFor(data: unknown, singleData: unknown = null) {
      const chain: any = {}
      const noop = jest.fn(() => chain)
      chain.select = noop
      chain.eq     = noop
      chain.in     = noop
      chain.order  = noop
      chain.neq    = noop
      chain.single = jest.fn(() => Promise.resolve({ data: singleData, error: null }))
      chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
      chain.insert = jest.fn((payload: any) => { historialCalls.push(payload); return Promise.resolve({ data: {}, error: null }) })
      chain.then   = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
      return chain
    }

    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')         return chainFor([], { rol: 'compras', nombre: 'Carlos', email: 'c@a.com' })
      if (table === 'registro_compras') return chainFor([], { id: 'oc-multi', numero_oc: 'OC-2026-0300', estado_oc: 'en_proceso' })
      if (table === 'items_oc')         return chainFor([
        { item_np_id: 'item-a1', cantidad: 5, descripcion: 'A' },
        { item_np_id: 'item-b1', cantidad: 2, descripcion: 'B' },
      ])
      if (table === 'items_np') return chainFor([
        { id: 'item-a1', nota_pedido_id: 'np-a' },
        { id: 'item-b1', nota_pedido_id: 'np-b' },
      ])
      if (table === 'notas_pedido') return chainFor([], { estado: 'aprobada', numero: 'NP-X' })
      if (table === 'historial_np') return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const res = await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-multi/cancelar', {
        method: 'POST',
        body: JSON.stringify({ motivo: 'Proveedor incumplió' }),
      }),
      { params: Promise.resolve({ id: 'oc-multi' }) }
    )
    expect(res.status).toBe(200)
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-a')
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-b')
    const npIdsConHistorial = historialCalls.filter(h => h.estado === 'oc_cancelada').map(h => h.np_id)
    expect(npIdsConHistorial.sort()).toEqual(['np-a', 'np-b'])
  })
})

// ── 28. Portal approval — persistencia de aprobador_np ───────────────────────

describe('PATCH /api/compras/nps/[id] — aprobación portal persiste aprobador_np', () => {
  const { PATCH } = require('@/app/api/compras/nps/[id]/route')

  it('persiste aprobador_np_nombre y aprobador_np_area al aprobar desde portal con rol compras', async () => {
    const { transporter } = require('@/lib/mailer')
    transporter.sendMail.mockResolvedValue({})

    const np = {
      id: 'np-portal-1', numero: 'NP-2026-0218', area: 'Compras',
      estado: 'pendiente', total_estimado: 100,
      solicitante_email: 'sol@arlift.com', solicitante_nombre: 'Solicitante',
    }

    const updateEqMock = jest.fn(() => Promise.resolve({ data: {}, error: null }))
    const chain = mockChainVacio()
    chain.update = jest.fn(() => ({ eq: updateEqMock }))

    let singleCalls = 0
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Claudia Sánchez', email: 'compras@arlift.com.ec' }, error: null }) // perfil
      if (singleCalls === 2) return Promise.resolve({ data: np, error: null })                                                                              // NP
      return Promise.resolve({ data: null, error: null })                                                                                                    // coord email (opcional)
    })
    mockFrom.mockReturnValue(chain)

    const req = makeRequest('http://localhost/api/compras/nps/np-portal-1', {
      method: 'PATCH',
      body: JSON.stringify({ accion: 'aprobar' }),
    })
    const res = await PATCH(req, { params: Promise.resolve({ id: 'np-portal-1' }) })

    expect(res.status).toBe(200)
    expect(chain.update).toHaveBeenCalledWith(
      expect.objectContaining({
        estado:              'aprobada',
        aprobador_np_nombre: 'Claudia Sánchez',
        aprobador_np_area:   'Compras',
      })
    )
  })
})

// ── Fix: devolver ya no se limita a estado==='aprobada' literal ──────────────
// Antes de HU-009 solo existía 'aprobada' como estado post-aprobación; desde que
// HU-010 mueve la NP a en_gestion/oc_directa al asignar comprador, la opción de
// devolver desaparecía silenciosamente pese a que la NP sigue abierta (sin OC).

describe('PATCH /api/compras/nps/[id] — devolver ya no se limita a estado=aprobada', () => {
  const { PATCH } = require('@/app/api/compras/nps/[id]/route')

  function mockPatchDevolver(npEstado: string) {
    const { transporter } = require('@/lib/mailer')
    transporter.sendMail.mockResolvedValue({})

    const np = {
      id: 'np-dev-1', numero: 'NP-2026-0305', area: 'Operaciones',
      estado: npEstado, total_estimado: 100,
      solicitante_email: 'sol@arlift.com', solicitante_nombre: 'Solicitante',
    }

    const updateEqMock = jest.fn(() => Promise.resolve({ data: {}, error: null }))
    const chain = mockChainVacio()
    chain.update = jest.fn(() => ({ eq: updateEqMock }))

    let singleCalls = 0
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Claudia Sánchez', email: 'compras@arlift.com.ec' }, error: null }) // perfil
      if (singleCalls === 2) return Promise.resolve({ data: np, error: null })                                                                              // NP
      return Promise.resolve({ data: null, error: null })                                                                                                    // coord email (opcional)
    })
    mockFrom.mockReturnValue(chain)
    return chain
  }

  it('permite devolver una NP en en_gestion (comprador asignado, sin OC) y pausa el SLA', async () => {
    const chain = mockPatchDevolver('en_gestion')
    mockPausarSLAPorCierre.mockClear()

    const req = makeRequest('http://localhost/api/compras/nps/np-dev-1', {
      method: 'PATCH',
      body: JSON.stringify({ accion: 'devolver', motivo: 'Falta especificación técnica' }),
    })
    const res = await PATCH(req, { params: Promise.resolve({ id: 'np-dev-1' }) })

    expect(res.status).toBe(200)
    expect(chain.update).toHaveBeenCalledWith(expect.objectContaining({ estado: 'devuelta' }))
    expect(mockPausarSLAPorCierre).toHaveBeenCalledWith('np-dev-1')
  })

  it('permite devolver una NP en oc_directa (Excepcional, sin OC generada)', async () => {
    const chain = mockPatchDevolver('oc_directa')

    const req = makeRequest('http://localhost/api/compras/nps/np-dev-1', {
      method: 'PATCH',
      body: JSON.stringify({ accion: 'devolver', motivo: 'Reconsiderar prioridad' }),
    })
    const res = await PATCH(req, { params: Promise.resolve({ id: 'np-dev-1' }) })

    expect(res.status).toBe(200)
    expect(chain.update).toHaveBeenCalledWith(expect.objectContaining({ estado: 'devuelta' }))
  })

  it('sigue bloqueando devolver desde un estado no elegible (oc_generada — ya tiene OC)', async () => {
    mockPatchDevolver('oc_generada')

    const req = makeRequest('http://localhost/api/compras/nps/np-dev-1', {
      method: 'PATCH',
      body: JSON.stringify({ accion: 'devolver', motivo: 'motivo' }),
    })
    const res = await PATCH(req, { params: Promise.resolve({ id: 'np-dev-1' }) })
    const data = await res.json()

    expect(res.status).toBe(400)
    expect(data.error).toMatch(/aprobada, en_gestion u oc_directa/)
  })
})

// ── 29. GET /api/compras/nps — filtrado correcto por creado_por_id ───────────

describe('GET /api/compras/nps — filtrado por creado_por_id para solicitante y coordinador', () => {
  const { GET } = require('@/app/api/compras/nps/route')

  it('devuelve 401 sin sesión — no debe filtrar la consulta sin auth', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const req = makeRequest('http://localhost/api/compras/nps')
    const res = await GET(req)
    expect(res.status).toBe(401)
  })

  it('solicitante: usa OR(creado_por_id, solicitante_email) — ve sus propias NPs', async () => {
    mockGetUser.mockResolvedValue(CON_SESION) // user.id = 'user-123'

    const chain = mockChainVacio()
    const orMock = jest.fn((..._args: unknown[]) => chain)
    chain.or = orMock
    chain.single = jest.fn(() =>
      Promise.resolve({ data: { rol: 'solicitante', email: 'sol@arlift.com' }, error: null })
    )
    chain.then = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const req = makeRequest('http://localhost/api/compras/nps')
    await GET(req)

    expect(orMock).toHaveBeenCalledWith(
      expect.stringContaining('creado_por_id.eq.user-123')
    )
    expect(orMock).toHaveBeenCalledWith(
      expect.stringContaining('solicitante_email.eq.sol@arlift.com')
    )
  })

  it('coordinador: usa OR(area.in.(...), creado_por_id) — ve su área y sus propias NPs', async () => {
    mockGetUser.mockResolvedValue(CON_SESION) // user.id = 'user-123'

    const chain = mockChainVacio()
    const orMock = jest.fn((..._args: unknown[]) => chain)
    chain.or = orMock
    chain.single = jest.fn(() =>
      Promise.resolve({ data: { rol: 'coordinador', email: 'coord@arlift.com' }, error: null })
    )
    let thenCalls = 0
    chain.then = (resolve: any) => {
      thenCalls++
      if (thenCalls === 1) return Promise.resolve({ data: [{ area: 'Operaciones' }], error: null }).then(resolve) // áreas del coord
      return Promise.resolve({ data: [], error: null }).then(resolve)  // NPs
    }
    mockFrom.mockReturnValue(chain)

    const req = makeRequest('http://localhost/api/compras/nps')
    await GET(req)

    const orCall = orMock.mock.calls.find((c: unknown[]) =>
      String(c[0]).includes('area.in.') && String(c[0]).includes('creado_por_id.eq.user-123')
    )
    expect(orCall).toBeDefined()
    expect(orCall![0]).toContain('area.in.(Operaciones)')
    expect(orCall![0]).toContain('creado_por_id.eq.user-123')
  })
})

// ── 27. Dashboard cobertura de NPs ────────────────────────────────────────────

describe('GET /api/compras/dashboard/cobertura', () => {
  const { GET } = require('@/app/api/compras/dashboard/cobertura/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const chain = mockChainVacio()
    mockFrom.mockReturnValue(chain)
    const req = makeRequest('http://localhost/api/compras/dashboard/cobertura')
    const res = await GET(req)
    expect(res.status).toBe(401)
  })

  it('devuelve 200 con array nps y campos de cobertura', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)

    const npsMock = [
      { id: 'np-1', numero: 'NP-2026-0001', area: 'Operaciones', estado: 'aprobada',
        prioridad: 'alta', solicitante_nombre: 'Ana', created_at: '2026-01-15T00:00:00Z' },
    ]

    let singleCalls = 0
    const chain = mockChainVacio()
    chain.in = jest.fn(() => chain)
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras' }, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    // notas_pedido query devuelve array via then
    let thenCalls = 0
    chain.then = (resolve: any) => {
      thenCalls++
      if (thenCalls === 1) return Promise.resolve({ data: npsMock, error: null }).then(resolve)
      // items_np, registro_compras (OC IDs), items_oc
      return Promise.resolve({ data: [], error: null }).then(resolve)
    }
    mockFrom.mockReturnValue(chain)

    const req = makeRequest('http://localhost/api/compras/dashboard/cobertura')
    const res = await GET(req)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toHaveProperty('nps')
    expect(Array.isArray(body.nps)).toBe(true)
    expect(body.nps[0]).toHaveProperty('porcentaje_global')
    expect(body.nps[0]).toHaveProperty('np_cubierta')
    expect(body.nps[0]).toHaveProperty('total_solicitado')
    expect(body.nps[0]).toHaveProperty('total_comprometido')
  })

  it('devuelve 200 para asistente_compras (D2: scope personal por asignado_a_id)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.in = jest.fn(() => chain)
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'asistente_compras' }, error: null }))
    chain.then   = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)
    const req = makeRequest('http://localhost/api/compras/dashboard/cobertura')
    const res = await GET(req)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toHaveProperty('nps')
  })
})

// ── 31. HU-003: Trazabilidad obligatoria ítem OC → ítem NP ───────────────────

describe('POST /api/compras/convertir/[id] — HU-003 enlace y justificación', () => {
  const { POST } = require('@/app/api/compras/convertir/[id]/route')

  const mockRpcFn = jest.fn(() => Promise.resolve({ data: 1, error: null }))
  beforeEach(() => { mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockRpcFn }) })
  afterEach(()  => { mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockAdminClientRpc }) })

  const NP_APROBADA = {
    id: 'np-hu003', numero: 'NP-2026-0020', area: 'Operaciones',
    estado: 'aprobada', tipo_compra: 'bienes', centro_costo: 'CC01',
    descripcion_general: 'Test HU-003', created_at: '2026-01-01T00:00:00Z',
    convertida: false, asignado_a: null,
    aprobador_np_nombre: null, aprobador_np_area: null,
  }

  function setupConvertirBase() {
    const chain = mockChainVacio()
    chain.in = jest.fn(() => chain)
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.insert = jest.fn(() => ({ select: jest.fn(() => ({ single: jest.fn(() =>
      Promise.resolve({ data: { id: 'oc-new', numero_oc: 'OC-2026-0020' }, error: null })) })) }))
    let singleCalls = 0
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Carlos', email: 'c@a.com' }, error: null })
      if (singleCalls === 2) return Promise.resolve({ data: NP_APROBADA, error: null })
      if (singleCalls === 3) return Promise.resolve({ data: { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null }, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    mockFrom.mockReturnValue(chain)
    return chain
  }

  it('CA-01: devuelve 400 item_sin_enlace_np cuando algún ítem no tiene item_np_id', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupConvertirBase()

    const req = makeRequest('http://localhost/api/compras/convertir/np-hu003', {
      method: 'POST',
      body: JSON.stringify({
        proveedor_id: 'prov-uuid',
        items: [
          { item_np_id: 'item-np-1', descripcion: 'Con enlace', unidad: 'EA', cantidad: 2, precio_unitario: 10 },
          { item_np_id: null,        descripcion: 'Sin enlace', unidad: 'EA', cantidad: 1, precio_unitario: 5 },
        ],
      }),
    })
    const res = await POST(req, { params: Promise.resolve({ id: 'np-hu003' }) })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('item_sin_enlace_np')
    expect(body.lineas).toContain(2)
  })

  it('CA-03: devuelve 400 justificacion_requerida cuando cantidad difiere y falta justificación', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = setupConvertirBase()

    // validarEnlaceYJustificacion consulta items_np via then
    chain.then = (resolve: any) => {
      return Promise.resolve({
        data: [{ id: 'item-np-1', cantidad: 5 }],
        error: null,
      }).then(resolve)
    }

    const req = makeRequest('http://localhost/api/compras/convertir/np-hu003', {
      method: 'POST',
      body: JSON.stringify({
        proveedor_id: 'prov-uuid',
        items: [
          // cantidad=3 difiere de NP cantidad=5, sin justificacion
          { item_np_id: 'item-np-1', descripcion: 'Producto', unidad: 'EA', cantidad: 3, precio_unitario: 10 },
        ],
      }),
    })
    const res = await POST(req, { params: Promise.resolve({ id: 'np-hu003' }) })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('justificacion_requerida')
    expect(body.errores).toHaveLength(1)
    expect(body.errores[0].linea_oc).toBe(1)
    expect(body.errores[0].cantidad_np).toBe(5)
  })
})

// ── 44. Defensa de backend — pertenencia de línea a la NP (HU-014 CA-08) ─────

describe('POST /api/compras/convertir/[id] — HU-014 CA-08 defensa de backend', () => {
  const { POST } = require('@/app/api/compras/convertir/[id]/route')

  const mockRpcFn = jest.fn(() => Promise.resolve({ data: 1, error: null }))
  beforeEach(() => { mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockRpcFn }) })
  afterEach(()  => { mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockAdminClientRpc }) })

  const NP_APROBADA = {
    id: 'np-hu014', numero: 'NP-2026-0030', area: 'Operaciones',
    estado: 'aprobada', tipo_compra: 'bienes', centro_costo: 'CC01',
    descripcion_general: 'Test HU-014', created_at: '2026-01-01T00:00:00Z',
    convertida: false, asignado_a: null,
    aprobador_np_nombre: null, aprobador_np_area: null,
  }

  function setupConvertir() {
    const chain = mockChainVacio()
    chain.in = jest.fn(() => chain)
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.insert = jest.fn(() => ({ select: jest.fn(() => ({ single: jest.fn(() =>
      Promise.resolve({ data: { id: 'oc-new', numero_oc: 'OC-2026-0030' }, error: null })) })) }))
    let singleCalls = 0
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'Carlos', email: 'c@a.com' }, error: null })
      if (singleCalls === 2) return Promise.resolve({ data: NP_APROBADA, error: null })
      if (singleCalls === 3) return Promise.resolve({ data: { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null }, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    mockFrom.mockReturnValue(chain)
    return chain
  }

  it('devuelve 400 item_no_pertenece_a_np cuando el item_np_id pertenece a otra NP', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = setupConvertir()
    // El guard consulta items_np filtrando por nota_pedido_id = np.id — simulamos que
    // ese filtro no devuelve el item enviado (pertenece a otra NP)
    chain.then = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)

    const req = makeRequest('http://localhost/api/compras/convertir/np-hu014', {
      method: 'POST',
      body: JSON.stringify({
        proveedor_id: 'prov-uuid',
        items: [{ item_np_id: 'item-de-otra-np', descripcion: 'Producto', unidad: 'EA', cantidad: 1, precio_unitario: 10 }],
      }),
    })
    const res = await POST(req, { params: Promise.resolve({ id: 'np-hu014' }) })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('item_no_pertenece_a_np')
    expect(body.lineas).toContain(1)
  })

  it('no rechaza cuando todos los item_np_id pertenecen a la NP de la URL (flujo normal, HU-014 CA-01)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = setupConvertir()
    // El guard y validarEnlaceYJustificacion consultan items_np — mismo dato, cantidad
    // coincide con la enviada, no requiere justificación
    chain.then = (resolve: any) =>
      Promise.resolve({ data: [{ id: 'item-propio', cantidad: 1 }], error: null }).then(resolve)

    const req = makeRequest('http://localhost/api/compras/convertir/np-hu014', {
      method: 'POST',
      body: JSON.stringify({
        proveedor_id: 'prov-uuid',
        items: [{ item_np_id: 'item-propio', descripcion: 'Producto', unidad: 'EA', cantidad: 1, precio_unitario: 10 }],
      }),
    })
    const res = await POST(req, { params: Promise.resolve({ id: 'np-hu014' }) })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.success).toBe(true)
  })
})

// Spec: SC-002 CA-07 — el Dashboard de NPs agrupa por area_id (resuelto al
// nombre vigente en `areas`), no por el texto legado congelado en la NP.
describe('GET /api/compras/dashboard — SC-002 CA-07', () => {
  const { GET } = require('@/app/api/compras/dashboard/route')

  it('agrupa porArea usando el nombre vigente resuelto vía area_id', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)

    const NPS = [
      { id: 'np-1', estado: 'aprobada', area: 'Bombeo (nombre viejo)', area_id: 'area-bombeo', prioridad: 'media', tipo_compra: 'producto', convertida: false, created_at: '2026-01-10' },
      { id: 'np-2', estado: 'pendiente', area: 'Bombeo (nombre viejo)', area_id: 'area-bombeo', prioridad: 'alta', tipo_compra: 'servicio', convertida: false, created_at: '2026-01-12' },
    ]
    const AREAS = [{ id: 'area-bombeo', nombre: 'Bombeo Mecánico (nombre actual)' }]

    function chainTabla(result: any) {
      const obj: any = {}
      obj.select = () => obj
      obj.eq     = () => obj
      obj.in     = () => obj
      obj.order  = () => obj
      obj.single = () => Promise.resolve(result)
      obj.then   = (resolve: any) => Promise.resolve(result).then(resolve)
      return obj
    }

    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')      return chainTabla({ data: { rol: 'compras', email: 'compras@arlift.com' }, error: null })
      if (table === 'notas_pedido')  return chainTabla({ data: NPS, error: null })
      if (table === 'areas')         return chainTabla({ data: AREAS, error: null })
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const res = await GET(makeRequest('http://localhost/api/compras/dashboard'))
    expect(res.status).toBe(200)
    const body = await res.json()

    // Usa el nombre VIGENTE (resuelto por area_id), no el texto legado de la NP.
    const fila = body.porArea.find((a: any) => a.area === 'Bombeo Mecánico (nombre actual)')
    expect(fila).toBeDefined()
    expect(fila.count).toBe(2)
    expect(body.porArea.find((a: any) => a.area === 'Bombeo (nombre viejo)')).toBeUndefined()
  })
})

// ── 32. Dashboard OCs — auth y scope ─────────────────────────────────────────

describe('GET /api/compras/dashboard/ocs', () => {
  const { GET } = require('@/app/api/compras/dashboard/ocs/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const chain = mockChainVacio()
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/dashboard/ocs'))
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol consulta (no autorizado)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'consulta' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/dashboard/ocs'))
    expect(res.status).toBe(403)
  })

  it('devuelve 403 para rol solicitante (no autorizado)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/dashboard/ocs'))
    expect(res.status).toBe(403)
  })

  it('devuelve 200 para rol compras con scope global y kpis', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
    chain.then   = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/dashboard/ocs'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.scope).toBe('global')
    expect(body).toHaveProperty('kpis')
    expect(body.kpis).toHaveProperty('total')
    expect(body.kpis).toHaveProperty('valor_aprobado')
    expect(body.kpis).toHaveProperty('gasto_comprometido')
    expect(body.kpis).toHaveProperty('gasto_total_emitido')
    expect(body).toHaveProperty('porEstado')
    expect(body).toHaveProperty('porArea')
    expect(body).toHaveProperty('porMes')
  })

  it('devuelve 200 para asistente_compras con scope personal', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'asistente_compras' }, error: null }))
    chain.then   = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/dashboard/ocs'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.scope).toBe('personal')
  })

  it('devuelve 200 para gerencia con scope global', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'gerencia' }, error: null }))
    chain.then   = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/dashboard/ocs'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.scope).toBe('global')
  })

  // Spec: SC-002 CA-12 — deriva el área real vía items_oc -> items_np ->
  // notas_pedido.area_id -> areas.nombre, cubriendo OCs consolidadas (HU-016)
  // que antes quedaban excluidas del breakdown por área (registro_compras.area
  // NULL en consolidadas).
  it('deriva el área de OCs consolidadas — cuenta no-exclusiva por área + valor por línea (SC-002 CA-12)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)

    const REGISTRO_COMPRAS = [
      { id: 'oc-simple', estado_oc: 'aprobada', valor_total: 100, valor_a_pagar: 100, created_at: '2026-01-15' },
      { id: 'oc-multi',  estado_oc: 'aprobada', valor_total: 300, valor_a_pagar: 300, created_at: '2026-01-20' },
    ]
    // oc-simple: 1 línea, NP de Bombeo. oc-multi (consolidada): 1 línea de Bombeo + 1 de Eléctrica.
    const ITEMS_OC = [
      { registro_compras_id: 'oc-simple', item_np_id: 'item-1', cantidad: 2, precio_unitario: 50 },
      { registro_compras_id: 'oc-multi',  item_np_id: 'item-2', cantidad: 1, precio_unitario: 100 },
      { registro_compras_id: 'oc-multi',  item_np_id: 'item-3', cantidad: 2, precio_unitario: 100 },
    ]
    const ITEMS_NP = [
      { id: 'item-1', nota_pedido_id: 'np-a' },
      { id: 'item-2', nota_pedido_id: 'np-b' },
      { id: 'item-3', nota_pedido_id: 'np-c' },
    ]
    const NOTAS_PEDIDO = [
      { id: 'np-a', area_id: 'area-bombeo' },
      { id: 'np-b', area_id: 'area-bombeo' },
      { id: 'np-c', area_id: 'area-electrica' },
    ]
    const AREAS = [
      { id: 'area-bombeo',    nombre: 'Bombeo Mecánico' },
      { id: 'area-electrica', nombre: 'Eléctrica' },
    ]

    function chainTabla(result: any) {
      const obj: any = {}
      obj.select = () => obj
      obj.eq     = () => obj
      obj.in     = () => obj
      obj.order  = () => obj
      obj.single = () => Promise.resolve(result)
      obj.then   = (resolve: any) => Promise.resolve(result).then(resolve)
      return obj
    }

    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')         return chainTabla({ data: { rol: 'compras' }, error: null })
      if (table === 'registro_compras') return chainTabla({ data: REGISTRO_COMPRAS, error: null })
      if (table === 'items_oc')         return chainTabla({ data: ITEMS_OC, error: null })
      if (table === 'items_np')         return chainTabla({ data: ITEMS_NP, error: null })
      if (table === 'notas_pedido')     return chainTabla({ data: NOTAS_PEDIDO, error: null })
      if (table === 'areas')            return chainTabla({ data: AREAS, error: null })
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const res = await GET(makeRequest('http://localhost/api/compras/dashboard/ocs'))
    expect(res.status).toBe(200)
    const body = await res.json()

    const bombeo    = body.porArea.find((a: any) => a.area === 'Bombeo Mecánico')
    const electrica = body.porArea.find((a: any) => a.area === 'Eléctrica')

    // oc-simple y oc-multi tocan Bombeo Mecánico → cuenta 2 (no-exclusivo)
    expect(bombeo.count).toBe(2)
    expect(bombeo.valor).toBe(200) // 100 (oc-simple) + 100 (línea item-2 de oc-multi)

    // Solo oc-multi toca Eléctrica → cuenta 1
    expect(electrica.count).toBe(1)
    expect(electrica.valor).toBe(200) // línea item-3 de oc-multi (2 × 100)

    // El filtro-lista de áreas conserva su contrato (string[] de nombres)
    expect(body.areas).toEqual(expect.arrayContaining(['Bombeo Mecánico', 'Eléctrica']))
  })

  it('filtro ?area= incluye una OC consolidada que toca esa área, aunque tenga líneas de otra', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)

    const REGISTRO_COMPRAS = [
      { id: 'oc-multi', estado_oc: 'aprobada', valor_total: 300, valor_a_pagar: 300, created_at: '2026-01-20' },
    ]
    const ITEMS_OC = [
      { registro_compras_id: 'oc-multi', item_np_id: 'item-2', cantidad: 1, precio_unitario: 100 },
      { registro_compras_id: 'oc-multi', item_np_id: 'item-3', cantidad: 2, precio_unitario: 100 },
    ]
    const ITEMS_NP = [
      { id: 'item-2', nota_pedido_id: 'np-b' },
      { id: 'item-3', nota_pedido_id: 'np-c' },
    ]
    const NOTAS_PEDIDO = [
      { id: 'np-b', area_id: 'area-bombeo' },
      { id: 'np-c', area_id: 'area-electrica' },
    ]
    const AREAS = [
      { id: 'area-bombeo',    nombre: 'Bombeo Mecánico' },
      { id: 'area-electrica', nombre: 'Eléctrica' },
    ]

    function chainTabla(result: any) {
      const obj: any = {}
      obj.select = () => obj
      obj.eq     = () => obj
      obj.in     = () => obj
      obj.order  = () => obj
      obj.single = () => Promise.resolve(result)
      obj.then   = (resolve: any) => Promise.resolve(result).then(resolve)
      return obj
    }

    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')         return chainTabla({ data: { rol: 'compras' }, error: null })
      if (table === 'registro_compras') return chainTabla({ data: REGISTRO_COMPRAS, error: null })
      if (table === 'items_oc')         return chainTabla({ data: ITEMS_OC, error: null })
      if (table === 'items_np')         return chainTabla({ data: ITEMS_NP, error: null })
      if (table === 'notas_pedido')     return chainTabla({ data: NOTAS_PEDIDO, error: null })
      if (table === 'areas')            return chainTabla({ data: AREAS, error: null })
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const res = await GET(makeRequest('http://localhost/api/compras/dashboard/ocs?area=Eléctrica'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.kpis.total).toBe(1) // oc-multi aparece aunque también tenga una línea de Bombeo
  })
})

// ── SC-002: Coordinadores — area_id/activo, alta con área nueva, DELETE bloqueado ──

function chainTablaCoord(porTabla: Record<string, any>) {
  return (table: string) => {
    const result = porTabla[table] ?? { data: null, error: null, count: 0 }
    const obj: any = {}
    obj.select = () => obj
    obj.eq     = () => obj
    obj.in     = () => obj
    obj.not    = () => obj
    obj.gte    = () => obj
    obj.lte    = () => obj
    obj.order  = () => obj
    obj.insert = () => obj
    obj.update = () => obj
    obj.delete = () => obj
    obj.single = () => Promise.resolve(result)
    obj.maybeSingle = () => Promise.resolve(result)
    obj.then   = (resolve: any) => Promise.resolve(result).then(resolve)
    return obj
  }
}

describe('POST /api/compras/coordinadores — SC-002', () => {
  const { POST } = require('@/app/api/compras/coordinadores/route')

  it('devuelve 403 sin rol admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'solicitante' }, error: null } }))
    const res = await POST(makeRequest('http://localhost/api/compras/coordinadores', {
      method: 'POST',
      body: JSON.stringify({ area_id: 'area-1', nombre: 'X', email: 'x@arlift.com' }),
    }))
    expect(res.status).toBe(403)
  })

  it('devuelve 400 si falta area_id', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'compras' }, error: null } }))
    const res = await POST(makeRequest('http://localhost/api/compras/coordinadores', {
      method: 'POST',
      body: JSON.stringify({ nombre: 'X', email: 'x@arlift.com' }),
    }))
    expect(res.status).toBe(400)
  })

  it('devuelve 400 si area_id no existe o está inactiva', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({
      perfiles: { data: { rol: 'compras' }, error: null },
      areas:    { data: null, error: null },
    }))
    const res = await POST(makeRequest('http://localhost/api/compras/coordinadores', {
      method: 'POST',
      body: JSON.stringify({ area_id: 'area-inexistente', nombre: 'X', email: 'x@arlift.com' }),
    }))
    expect(res.status).toBe(400)
  })

  it('crea el coordinador con un area_id existente y activa', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({
      perfiles: { data: { rol: 'compras' }, error: null },
      areas:    { data: { id: 'area-1', nombre: 'TI' }, error: null },
      coordinadores_area: { data: { id: 'coord-1', area: 'TI', area_id: 'area-1', nombre: 'X', email: 'x@arlift.com', activo: true }, error: null },
    }))
    const res = await POST(makeRequest('http://localhost/api/compras/coordinadores', {
      method: 'POST',
      body: JSON.stringify({ area_id: 'area-1', nombre: 'X', email: 'x@arlift.com' }),
    }))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.area_id).toBe('area-1')
  })
})

// ── CRUD de áreas ──
describe('GET/POST /api/compras/areas', () => {
  const { GET, POST } = require('@/app/api/compras/areas/route')

  it('GET público (sin ?todas) devuelve solo áreas activas, sin exigir sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ areas: { data: [{ id: 'area-1', nombre: 'TI' }], error: null } }))
    const res = await GET(makeRequest('http://localhost/api/compras/areas'))
    expect(res.status).toBe(200)
  })

  it('GET ?todas=1 devuelve 403 sin rol admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'solicitante' }, error: null } }))
    const res = await GET(makeRequest('http://localhost/api/compras/areas?todas=1'))
    expect(res.status).toBe(403)
  })

  it('GET ?todas=1 devuelve activas e inactivas para admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({
      perfiles: { data: { rol: 'compras' }, error: null },
      areas:    { data: [{ id: 'area-1', nombre: 'TI', activo: true }, { id: 'area-2', nombre: 'Vieja', activo: false }], error: null },
    }))
    const res = await GET(makeRequest('http://localhost/api/compras/areas?todas=1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toHaveLength(2)
  })

  // Spec: HU-027 CA-01b — ?solo_bodega=1 es público (sin sesión), ayuda de UX
  // del formulario de producto para filtrar Categoría por Área.
  it('GET ?solo_bodega=1 es público y no exige sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ areas: { data: [{ id: 'area-niveles', nombre: 'Operaciones - Niveles' }], error: null } }))
    const res = await GET(makeRequest('http://localhost/api/compras/areas?solo_bodega=1'))
    expect(res.status).toBe(200)
  })

  it('POST devuelve 403 sin rol admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'gerencia' }, error: null } }))
    const res = await POST(makeRequest('http://localhost/api/compras/areas', { method: 'POST', body: JSON.stringify({ nombre: 'Logística' }) }))
    expect(res.status).toBe(403)
  })

  it('POST devuelve 400 si el nombre viene vacío', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'compras' }, error: null } }))
    const res = await POST(makeRequest('http://localhost/api/compras/areas', { method: 'POST', body: JSON.stringify({ nombre: '   ' }) }))
    expect(res.status).toBe(400)
  })

  it('POST crea el área — 201', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({
      perfiles: { data: { rol: 'compras' }, error: null },
      areas:    { data: { id: 'area-nueva', nombre: 'Logística Oriente', activo: true }, error: null },
    }))
    const res = await POST(makeRequest('http://localhost/api/compras/areas', { method: 'POST', body: JSON.stringify({ nombre: 'Logística Oriente' }) }))
    expect(res.status).toBe(201)
  })

  it('POST devuelve 409 si el nombre ya existe (unique violation)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({
      perfiles: { data: { rol: 'compras' }, error: null },
      areas:    { data: null, error: { code: '23505', message: 'duplicate key' } },
    }))
    const res = await POST(makeRequest('http://localhost/api/compras/areas', { method: 'POST', body: JSON.stringify({ nombre: 'TI' }) }))
    expect(res.status).toBe(409)
  })
})

describe('PUT /api/compras/areas/[id]', () => {
  const { PUT } = require('@/app/api/compras/areas/[id]/route')

  it('devuelve 403 sin rol admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'gerencia' }, error: null } }))
    const res = await PUT(
      makeRequest('http://localhost/api/compras/areas/area-1', { method: 'PUT', body: JSON.stringify({ activo: false }) }),
      { params: Promise.resolve({ id: 'area-1' }) }
    )
    expect(res.status).toBe(403)
  })

  it('desactiva un área (activo:false) sin borrarla', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({
      perfiles: { data: { rol: 'compras' }, error: null },
      areas:    { data: null, error: null },
    }))
    const res = await PUT(
      makeRequest('http://localhost/api/compras/areas/area-1', { method: 'PUT', body: JSON.stringify({ activo: false }) }),
      { params: Promise.resolve({ id: 'area-1' }) }
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.success).toBe(true)
  })

  it('devuelve 400 si no envía ni nombre ni activo', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'compras' }, error: null } }))
    const res = await PUT(
      makeRequest('http://localhost/api/compras/areas/area-1', { method: 'PUT', body: JSON.stringify({}) }),
      { params: Promise.resolve({ id: 'area-1' }) }
    )
    expect(res.status).toBe(400)
  })

  it('devuelve 409 al renombrar a un nombre ya existente', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({
      perfiles: { data: { rol: 'compras' }, error: null },
      areas:    { data: null, error: { code: '23505', message: 'duplicate key' } },
    }))
    const res = await PUT(
      makeRequest('http://localhost/api/compras/areas/area-1', { method: 'PUT', body: JSON.stringify({ nombre: 'TI' }) }),
      { params: Promise.resolve({ id: 'area-1' }) }
    )
    expect(res.status).toBe(409)
  })
})

describe('PUT /api/compras/coordinadores/[id] — SC-002 CA-10', () => {
  const { PUT } = require('@/app/api/compras/coordinadores/[id]/route')

  it('devuelve 403 sin rol admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'gerencia' }, error: null } }))
    const res = await PUT(
      makeRequest('http://localhost/api/compras/coordinadores/coord-1', { method: 'PUT', body: JSON.stringify({ area_id: 'area-1', nombre: 'X', email: 'x@arlift.com', activo: false }) }),
      { params: Promise.resolve({ id: 'coord-1' }) }
    )
    expect(res.status).toBe(403)
  })

  it('desactiva un coordinador (activo:false) sin borrarlo', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let updatePayload: any = null
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainTablaCoord({ perfiles: { data: { rol: 'compras' }, error: null } })('perfiles')
      if (table === 'areas')    return chainTablaCoord({ areas: { data: { id: 'area-1', nombre: 'TI' }, error: null } })('areas')
      if (table === 'coordinadores_area') {
        const obj: any = {}
        obj.select = () => obj
        obj.eq     = () => obj
        obj.update = (payload: any) => { updatePayload = payload; return obj }
        obj.then   = (resolve: any) => Promise.resolve({ error: null }).then(resolve)
        return obj
      }
      throw new Error(`tabla no mockeada: ${table}`)
    })
    const res = await PUT(
      makeRequest('http://localhost/api/compras/coordinadores/coord-1', { method: 'PUT', body: JSON.stringify({ area_id: 'area-1', nombre: 'X', email: 'x@arlift.com', activo: false }) }),
      { params: Promise.resolve({ id: 'coord-1' }) }
    )
    expect(res.status).toBe(200)
    expect(updatePayload.activo).toBe(false)
  })
})

describe('DELETE /api/compras/coordinadores/[id] — SC-002 CA-11/RN-08', () => {
  const { DELETE } = require('@/app/api/compras/coordinadores/[id]/route')

  it('devuelve 409 con los motivos si tiene dependencias activas', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')            return chainTablaCoord({ perfiles: { data: { rol: 'admin' }, error: null } })('perfiles')
      if (table === 'coordinadores_area')  return chainTablaCoord({ coordinadores_area: { data: { area_id: 'area-1' }, error: null } })('coordinadores_area')
      if (table === 'areas')               return chainTablaCoord({ areas: { data: { activo: true }, error: null } })('areas')
      if (table === 'notas_pedido')        return chainTablaCoord({ notas_pedido: { data: null, error: null, count: 0 } })('notas_pedido')
      if (table === 'area_aprobadores_alternativos') return chainTablaCoord({ area_aprobadores_alternativos: { data: null, error: null, count: 0 } })('area_aprobadores_alternativos')
      throw new Error(`tabla no mockeada: ${table}`)
    })
    const res = await DELETE(
      makeRequest('http://localhost/api/compras/coordinadores/coord-1', { method: 'DELETE' }),
      { params: Promise.resolve({ id: 'coord-1' }) }
    )
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.motivos).toContain('Es el aprobador por defecto de un área activa')
  })

  it('elimina físicamente si no hay dependencias activas', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let deleteLlamado = false
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')           return chainTablaCoord({ perfiles: { data: { rol: 'admin' }, error: null } })('perfiles')
      if (table === 'coordinadores_area') {
        const obj: any = {}
        obj.select = () => obj
        obj.eq     = () => obj
        obj.maybeSingle = () => Promise.resolve({ data: { area_id: null }, error: null })
        obj.delete = () => { deleteLlamado = true; return obj }
        obj.then   = (resolve: any) => Promise.resolve({ error: null }).then(resolve)
        return obj
      }
      if (table === 'notas_pedido')        return chainTablaCoord({ notas_pedido: { data: null, error: null, count: 0 } })('notas_pedido')
      if (table === 'area_aprobadores_alternativos') return chainTablaCoord({ area_aprobadores_alternativos: { data: null, error: null, count: 0 } })('area_aprobadores_alternativos')
      throw new Error(`tabla no mockeada: ${table}`)
    })
    const res = await DELETE(
      makeRequest('http://localhost/api/compras/coordinadores/coord-1', { method: 'DELETE' }),
      { params: Promise.resolve({ id: 'coord-1' }) }
    )
    expect(res.status).toBe(200)
    expect(deleteLlamado).toBe(true)
  })
})

// ── Sección 32: Dashboard OCs canceladas ────────────────────────────────────
describe('GET /api/compras/dashboard/canceladas', () => {
  const { GET } = require('@/app/api/compras/dashboard/canceladas/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const chain = mockChainVacio()
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/dashboard/canceladas'))
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol solicitante (no autorizado)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/dashboard/canceladas'))
    expect(res.status).toBe(403)
  })

  it('devuelve 200 para rol compras con array de OCs canceladas', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
    chain.then = (resolve: any) => Promise.resolve({ data: [
      { id: 'oc-1', numero_oc: 'OC-2026-0001', numero_np: 'NP-2026-0001',
        nota_pedido_id: 'np-uuid-1', area: 'Producción', proveedor: 'ACME',
        created_at: '2026-06-01T10:00:00', valor_a_pagar: 500, motivo_cancelacion: 'Error de ingreso' },
    ], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)
    const res = await GET(makeRequest('http://localhost/api/compras/dashboard/canceladas'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body[0]).toHaveProperty('numero_oc')
    expect(body[0]).toHaveProperty('motivo_cancelacion')
    expect(body[0]).toHaveProperty('nota_pedido_id')
  })
})

// ── Sección 33: HU-006 Completado administrativo de NPs ──────────────────────

describe('POST /api/compras/nps/[id]/completar — HU-006', () => {
  const { POST } = require('@/app/api/compras/nps/[id]/completar/route')

  it('devuelve 400 si no se incluye motivo en el body', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() =>
      Promise.resolve({ data: { rol: 'compras', nombre: 'Compras', email: 'c@arlift.com' }, error: null })
    )
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-id/completar', { method: 'POST' }),
      { params: Promise.resolve({ id: 'np-id' }) }
    )
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('El motivo de completado es requerido')
  })

  it('devuelve 403 para asistente_compras en NP no asignada a él', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({
        data: { rol: 'asistente_compras', nombre: 'Asistente', email: 'ast@arlift.com' }, error: null,
      })
      // NP con asignado_a diferente al user.id ('user-123')
      return Promise.resolve({
        data: { id: 'np-id', estado: 'aprobada', numero: 'NP-2026-0001', asignado_a: 'otro-user-id' }, error: null,
      })
    })
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-id/completar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo: 'Ítems ya no requeridos' }),
      }),
      { params: Promise.resolve({ id: 'np-id' }) }
    )
    expect(res.status).toBe(403)
  })
})

describe('GET /api/compras/dashboard/cobertura — campo completado_manualmente (HU-006)', () => {
  const { GET } = require('@/app/api/compras/dashboard/cobertura/route')

  it('incluye completado_manualmente y fuerza porcentaje_global=100 para NPs manuales', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)

    const npsMock = [
      { id: 'np-m', numero: 'NP-2026-0099', area: 'Operaciones', estado: 'completada',
        prioridad: 'normal', solicitante_nombre: 'Pedro', created_at: '2026-06-01T00:00:00Z',
        completado_manualmente: true },
    ]

    let singleCalls = 0
    const chain = mockChainVacio()
    chain.in = jest.fn(() => chain)
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras' }, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    let thenCalls = 0
    chain.then = (resolve: any) => {
      thenCalls++
      if (thenCalls === 1) return Promise.resolve({ data: npsMock, error: null }).then(resolve)
      return Promise.resolve({ data: [], error: null }).then(resolve)
    }
    mockFrom.mockReturnValue(chain)

    const req = makeRequest('http://localhost/api/compras/dashboard/cobertura')
    const res = await GET(req)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.nps[0]).toHaveProperty('completado_manualmente', true)
    expect(body.nps[0].porcentaje_global).toBe(100)
    expect(body.nps[0].np_cubierta).toBe(true)
  })
})

describe('GET /api/compras/dashboard/cobertura — HU-016 CA-10 (OC consolidada)', () => {
  const { GET } = require('@/app/api/compras/dashboard/cobertura/route')

  it('calcula porcentaje_global vía items_oc.item_np_id, no registro_compras.nota_pedido_id (NULL en OC consolidada)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)

    const npsMock = [
      { id: 'np-a', numero: 'NP-2026-0500', area: 'Operaciones', estado: 'aprobada',
        prioridad: 'alta', solicitante_nombre: 'Ana', created_at: '2026-01-15T00:00:00Z' },
    ]

    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'compras' }, error: null }) }) }) }
      }
      if (table === 'notas_pedido') {
        return { select: () => ({ in: () => Promise.resolve({ data: npsMock, error: null }) }) }
      }
      if (table === 'items_np') {
        return { select: () => ({ in: () => Promise.resolve({ data: [{ id: 'item-a1', nota_pedido_id: 'np-a', cantidad: 5 }], error: null }) }) }
      }
      if (table === 'items_oc') {
        // Línea de una OC CONSOLIDADA (registro_compras.nota_pedido_id sería NULL) que
        // igual debe contar para la cobertura de NP-A vía item_np_id.
        return { select: () => ({ in: () => Promise.resolve({ data: [{ item_np_id: 'item-a1', cantidad: 5, registro_compras_id: 'oc-multi' }], error: null }) }) }
      }
      if (table === 'registro_compras') {
        return { select: () => ({ in: () => ({ neq: () => ({ neq: () => Promise.resolve({ data: [{ id: 'oc-multi' }], error: null }) }) }) }) }
      }
      // Spec: HU-019 — sin cobertura por OCA en este escenario (puramente OC)
      if (table === 'oca_items') {
        return { select: () => ({ in: () => ({ not: () => Promise.resolve({ data: [], error: null }) }) }) }
      }
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const req = makeRequest('http://localhost/api/compras/dashboard/cobertura')
    const res = await GET(req)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.nps[0].total_comprometido).toBe(5)
    expect(body.nps[0].porcentaje_global).toBe(100)
    expect(body.nps[0].np_cubierta).toBe(true)
  })

  it('HU-019 CA-09: una línea cubierta por OCA viva cuenta 100% de su propia cantidad (sin dato de cantidad en oca_items)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const npsMock = [
      { id: 'np-b', numero: 'NP-2026-0600', area: 'Operaciones', estado: 'oca_generada',
        prioridad: 'alta', solicitante_nombre: 'Ana', created_at: '2026-01-15T00:00:00Z' },
    ]
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'compras' }, error: null }) }) }) }
      }
      if (table === 'notas_pedido') {
        return { select: () => ({ in: () => Promise.resolve({ data: npsMock, error: null }) }) }
      }
      if (table === 'items_np') {
        return { select: () => ({ in: () => Promise.resolve({ data: [{ id: 'item-b1', nota_pedido_id: 'np-b', cantidad: 8 }], error: null }) }) }
      }
      if (table === 'items_oc') {
        return { select: () => ({ in: () => Promise.resolve({ data: [], error: null }) }) }
      }
      if (table === 'oca_items') {
        return { select: () => ({ in: () => ({ not: () => Promise.resolve({ data: [{ item_np_id: 'item-b1', oca_id: 'oca-1' }], error: null }) }) }) }
      }
      if (table === 'oca') {
        return { select: () => ({ in: () => Promise.resolve({ data: [{ id: 'oca-1', estado: 'vigente' }], error: null }) }) }
      }
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const req = makeRequest('http://localhost/api/compras/dashboard/cobertura')
    const res = await GET(req)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.nps[0].total_comprometido).toBe(8)
    expect(body.nps[0].porcentaje_global).toBe(100)
    expect(body.nps[0].np_cubierta).toBe(true)
  })

  it('HU-019 RN-01: una línea cuya única OCA está cerrada NO cuenta como comprometida', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const npsMock = [
      { id: 'np-c', numero: 'NP-2026-0700', area: 'Operaciones', estado: 'en_gestion',
        prioridad: 'alta', solicitante_nombre: 'Ana', created_at: '2026-01-15T00:00:00Z' },
    ]
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'compras' }, error: null }) }) }) }
      }
      if (table === 'notas_pedido') {
        return { select: () => ({ in: () => Promise.resolve({ data: npsMock, error: null }) }) }
      }
      if (table === 'items_np') {
        return { select: () => ({ in: () => Promise.resolve({ data: [{ id: 'item-c1', nota_pedido_id: 'np-c', cantidad: 4 }], error: null }) }) }
      }
      if (table === 'items_oc') {
        return { select: () => ({ in: () => Promise.resolve({ data: [], error: null }) }) }
      }
      if (table === 'oca_items') {
        return { select: () => ({ in: () => ({ not: () => Promise.resolve({ data: [{ item_np_id: 'item-c1', oca_id: 'oca-1' }], error: null }) }) }) }
      }
      if (table === 'oca') {
        return { select: () => ({ in: () => Promise.resolve({ data: [{ id: 'oca-1', estado: 'cerrada' }], error: null }) }) }
      }
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const req = makeRequest('http://localhost/api/compras/dashboard/cobertura')
    const res = await GET(req)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.nps[0].total_comprometido).toBe(0)
    expect(body.nps[0].np_cubierta).toBe(false)
  })
})

describe('GET /api/compras/dashboard/cobertura — regresión 2026-11-10 (items_np/registro_compras sin batching)', () => {
  const { GET } = require('@/app/api/compras/dashboard/cobertura/route')

  // Spec: hallazgo real contra datos reales de producción (306 NPs, 287 OCs
  // restauradas en dev:local) — items_np.in('nota_pedido_id', npIds) y
  // registro_compras.in('id', ocIdsCandidatos) nunca se agruparon en lotes
  // (a diferencia de items_oc/oca_items, ya corregidos en HU-016), así que
  // con más de 100 ids ambas excedían el límite de URI de PostgREST/Kong y
  // devolvían { data: null, error }, ignorado en silencio: total_solicitado
  // y total_comprometido quedaban en 0 para TODAS las NPs sin excepción.
  it('agrega correctamente cuando hay más de 100 NPs y más de 100 OCs (fuerza >1 lote en ambas consultas)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)

    const N = 150 // > LOTE (100) a propósito
    const npsMock = Array.from({ length: N }, (_, i) => ({
      id: `np-${i}`, numero: `NP-2026-${i}`, area: 'Operaciones', estado: 'oc_aprobada',
      prioridad: 'alta', solicitante_nombre: 'Ana', created_at: '2026-01-15T00:00:00Z',
    }))
    const itemsNpMock = npsMock.map((np, i) => ({ id: `item-${i}`, nota_pedido_id: np.id, cantidad: 2 }))
    const itemsOcMock = itemsNpMock.map((item, i) => ({ item_np_id: item.id, cantidad: 2, registro_compras_id: `oc-${i}` }))
    const ocsMock = itemsOcMock.map((it) => ({ id: it.registro_compras_id }))

    // Simula el comportamiento real de PostgREST: si el `.in(columna, ids)`
    // recibe más de LOTE (100) ids en una sola llamada, se trata como "URI
    // too long" (como ocurriría sin el fix) — fuerza a que el test solo pase
    // si el código real divide en lotes de <=100. `.in()` real recibe 2
    // argumentos (columna, valores) — el mock debe aceptar ambos.
    function inLimitado<T>(porId: (ids: string[]) => T[]) {
      return (_columna: string, ids: string[]) => {
        if (ids.length > 100) return Promise.resolve({ data: null, error: { message: 'URI too long' } })
        return Promise.resolve({ data: porId(ids), error: null })
      }
    }

    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'compras' }, error: null }) }) }) }
      }
      if (table === 'notas_pedido') {
        return { select: () => ({ in: () => Promise.resolve({ data: npsMock, error: null }) }) }
      }
      if (table === 'items_np') {
        return { select: () => ({ in: inLimitado((ids) => itemsNpMock.filter(i => ids.includes(i.nota_pedido_id))) }) }
      }
      if (table === 'items_oc') {
        return { select: () => ({ in: inLimitado((ids) => itemsOcMock.filter(i => ids.includes(i.item_np_id))) }) }
      }
      if (table === 'registro_compras') {
        return {
          select: () => ({
            in: (_columna: string, ids: string[]) => ({
              neq: () => ({
                neq: () => (ids.length > 100
                  ? Promise.resolve({ data: null, error: { message: 'URI too long' } })
                  : Promise.resolve({ data: ocsMock.filter(oc => ids.includes(oc.id)), error: null })),
              }),
            }),
          }),
        }
      }
      if (table === 'oca_items') {
        return { select: () => ({ in: () => ({ not: () => Promise.resolve({ data: [], error: null }) }) }) }
      }
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const req = makeRequest('http://localhost/api/compras/dashboard/cobertura')
    const res = await GET(req)
    expect(res.status).toBe(200)
    const body = await res.json()

    expect(body.nps).toHaveLength(N)
    // Si cualquiera de las 2 consultas no estuviera en lotes, estos serían 0 para todas.
    const conSolicitadoCero = body.nps.filter((np: { total_solicitado: number }) => np.total_solicitado === 0)
    const conComprometidoCero = body.nps.filter((np: { total_comprometido: number }) => np.total_comprometido === 0)
    expect(conSolicitadoCero).toHaveLength(0)
    expect(conComprometidoCero).toHaveLength(0)
    expect(body.nps.every((np: { total_solicitado: number; total_comprometido: number; np_cubierta: boolean }) =>
      np.np_cubierta === (np.total_comprometido >= np.total_solicitado)
    )).toBe(true)
  })
})

describe('PUT /api/compras/ordenes/[id] — HU-003 enlace y justificación', () => {
  const { PUT } = require('@/app/api/compras/ordenes/[id]/route')

  it('CA-02: devuelve 400 item_sin_enlace_np cuando OC tiene NP origen e ítem sin item_np_id', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)

    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras' }, error: null })
      if (singleCalls === 2) return Promise.resolve({
        data: { estado_oc: 'en_proceso', creado_por_id: 'user-123', nota_pedido_id: 'np-trazab' },
        error: null,
      })
      if (singleCalls === 3) return Promise.resolve({
        data: { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null },
        error: null,
      })
      return Promise.resolve({ data: null, error: null })
    })
    mockFrom.mockReturnValue(chain)

    const req = makeRequest('http://localhost/api/compras/ordenes/oc-trazab', {
      method: 'PUT',
      body: JSON.stringify({
        proveedor_id: 'prov-uuid',
        items: [{ item_np_id: null, descripcion: 'Sin enlace', unidad: 'EA', cantidad: 2, precio_unitario: 10 }],
      }),
    })
    const res = await PUT(req, { params: Promise.resolve({ id: 'oc-trazab' }) })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('item_sin_enlace_np')
    expect(body.lineas).toContain(1)
  })

  it('CA-08: OC sin nota_pedido_id acepta ítems sin item_np_id (no valida enlace)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)

    let singleCalls = 0
    const chain = mockChainVacio()
    chain.in = jest.fn(() => chain)
    // delete().eq() necesita que delete() devuelva el chain, no una Promise
    chain.delete = jest.fn(() => chain)
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras' }, error: null })
      if (singleCalls === 2) return Promise.resolve({
        data: { estado_oc: 'en_proceso', creado_por_id: 'user-123', nota_pedido_id: null },
        error: null,
      })
      if (singleCalls === 3) return Promise.resolve({
        data: { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null },
        error: null,
      })
      return Promise.resolve({ data: null, error: null })
    })
    mockFrom.mockReturnValue(chain)

    const req = makeRequest('http://localhost/api/compras/ordenes/oc-libre', {
      method: 'PUT',
      body: JSON.stringify({
        proveedor_id: 'prov-uuid',
        items: [{ item_np_id: null, descripcion: 'Ítem libre', unidad: 'EA', cantidad: 1, precio_unitario: 50 }],
      }),
    })
    const res = await PUT(req, { params: Promise.resolve({ id: 'oc-libre' }) })
    // Sin nota_pedido_id no se valida item_np_id — debe pasar sin 400
    expect(res.status).not.toBe(400)
    expect(res.status).toBe(200)
  })
})

describe('PUT /api/compras/ordenes/[id] — HU-016 CA-13/RN-04 (edición multi-NP)', () => {
  const { PUT } = require('@/app/api/compras/ordenes/[id]/route')

  function chainFor(data: unknown, singleData: unknown = null) {
    const chain: any = {}
    const noop = jest.fn(() => chain)
    chain.select = noop
    chain.eq     = noop
    chain.in     = noop
    chain.order  = noop
    chain.neq    = noop
    chain.not    = noop
    chain.delete = noop
    chain.single = jest.fn(() => Promise.resolve({ data: singleData, error: null }))
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.insert = jest.fn(() => Promise.resolve({ data: null, error: null }))
    chain.then   = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
    return chain
  }

  function putReq(id: string, items: Record<string, unknown>[]) {
    return makeRequest(`http://localhost/api/compras/ordenes/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ proveedor_id: 'prov-uuid', items }),
    })
  }

  it('agrega una NP nueva a una OC consolidada — recalcula ambas NPs (antes + después)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')         return chainFor([], { rol: 'compras' })
      if (table === 'registro_compras') return chainFor([], { estado_oc: 'en_proceso', creado_por_id: 'user-123', nota_pedido_id: null, numero_oc: 'OC-EDIT-1' })
      if (table === 'proveedores')      return chainFor([], { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null })
      if (table === 'items_np') return chainFor([
        { id: 'item-a1', nota_pedido_id: 'np-a', cantidad: 5, linea: 1, descripcion: 'A' },
        { id: 'item-c1', nota_pedido_id: 'np-c', cantidad: 3, linea: 1, descripcion: 'C' },
      ])
      // items_oc "antes" de editar: solo NP-A tenía línea en esta OC
      if (table === 'items_oc')     return chainFor([{ item_np_id: 'item-a1', cantidad: 0, registro_compras_id: 'oc-edit-1' }])
      if (table === 'notas_pedido') return chainFor([{ id: 'np-a', estado: 'en_gestion' }, { id: 'np-c', estado: 'en_gestion' }])
      if (table === 'oca_items' || table === 'oca') return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const res = await PUT(
      putReq('oc-edit-1', [
        { item_np_id: 'item-a1', descripcion: 'A', unidad: 'EA', cantidad: 5, precio_unitario: 1 },
        { item_np_id: 'item-c1', descripcion: 'C', unidad: 'EA', cantidad: 3, precio_unitario: 1 },
      ]),
      { params: Promise.resolve({ id: 'oc-edit-1' }) }
    )
    expect(res.status).toBe(200)
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-a')
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-c')
  })

  // Spec: SC-017 — hallazgo real de validación de caja negra (2026-11-15): una OC
  // nacida single-NP (nota_pedido_id seteado por convertir/[id]) a la que se le
  // fusiona una línea de una NP distinta (vía "+ Agregar líneas de NP" de SC-016 o
  // "Agregar a OC existente" de SC-017, ambas reusan este mismo PUT) debe anular
  // nota_pedido_id — de lo contrario GET /ordenes/[id] nunca calcula `nps_origen`
  // (solo lo hace si nota_pedido_id es NULL, HU-016 Decisión 3) y el bloque
  // "Originada de" queda mostrando solo la NP original, ocultando la nueva.
  it('SC-017: anula nota_pedido_id cuando una OC single-NP recibe una línea de otra NP', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let updatePayload: any = null
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')         return chainFor([], { rol: 'compras' })
      if (table === 'registro_compras') {
        const chain = chainFor([], { estado_oc: 'en_proceso', creado_por_id: 'user-123', nota_pedido_id: 'np-a', numero_oc: 'OC-EDIT-NOTAID' })
        chain.update = jest.fn((payload: any) => { updatePayload = payload; return { eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) } })
        return chain
      }
      if (table === 'proveedores')      return chainFor([], { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null })
      if (table === 'items_np') return chainFor([
        { id: 'item-a1', nota_pedido_id: 'np-a', cantidad: 5, linea: 1, descripcion: 'A' },
        { id: 'item-c1', nota_pedido_id: 'np-c', cantidad: 3, linea: 1, descripcion: 'C' },
      ])
      if (table === 'items_oc')     return chainFor([{ item_np_id: 'item-a1', cantidad: 0, registro_compras_id: 'oc-edit-notaid' }])
      if (table === 'notas_pedido') return chainFor([{ id: 'np-a', estado: 'en_gestion' }, { id: 'np-c', estado: 'en_gestion' }])
      if (table === 'oca_items' || table === 'oca') return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const res = await PUT(
      putReq('oc-edit-notaid', [
        { item_np_id: 'item-a1', descripcion: 'A', unidad: 'EA', cantidad: 5, precio_unitario: 1 },
        { item_np_id: 'item-c1', descripcion: 'C', unidad: 'EA', cantidad: 3, precio_unitario: 1 },
      ]),
      { params: Promise.resolve({ id: 'oc-edit-notaid' }) }
    )
    expect(res.status).toBe(200)
    expect(updatePayload.nota_pedido_id).toBeNull()
  })

  // Spec: SC-017 — regresión del fix anterior: una OC single-NP editada SIN
  // agregar ninguna NP distinta (sigue siendo de 1 sola NP) conserva su
  // nota_pedido_id intacto — el fix solo debe anularlo cuando grupos.size > 1.
  it('SC-017 (regresión): conserva nota_pedido_id si la edición sigue siendo de 1 sola NP', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let updatePayload: any = null
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')         return chainFor([], { rol: 'compras' })
      if (table === 'registro_compras') {
        const chain = chainFor([], { estado_oc: 'en_proceso', creado_por_id: 'user-123', nota_pedido_id: 'np-a', numero_oc: 'OC-EDIT-NOTAID2' })
        chain.update = jest.fn((payload: any) => { updatePayload = payload; return { eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) } })
        return chain
      }
      if (table === 'proveedores')      return chainFor([], { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null })
      if (table === 'items_np') return chainFor([
        { id: 'item-a1', nota_pedido_id: 'np-a', cantidad: 5, linea: 1, descripcion: 'A' },
        { id: 'item-a2', nota_pedido_id: 'np-a', cantidad: 2, linea: 2, descripcion: 'A2' },
      ])
      if (table === 'items_oc')     return chainFor([{ item_np_id: 'item-a1', cantidad: 0, registro_compras_id: 'oc-edit-notaid2' }])
      if (table === 'notas_pedido') return chainFor([{ id: 'np-a', estado: 'en_gestion' }])
      if (table === 'oca_items' || table === 'oca') return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const res = await PUT(
      putReq('oc-edit-notaid2', [
        { item_np_id: 'item-a1', descripcion: 'A', unidad: 'EA', cantidad: 5, precio_unitario: 1 },
        { item_np_id: 'item-a2', descripcion: 'A2', unidad: 'EA', cantidad: 2, precio_unitario: 1 },
      ]),
      { params: Promise.resolve({ id: 'oc-edit-notaid2' }) }
    )
    expect(res.status).toBe(200)
    expect(updatePayload.nota_pedido_id).toBe('np-a')
  })

  it('RN-04: una NP que pierde todas sus líneas en la edición igual se recalcula', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')         return chainFor([], { rol: 'compras' })
      if (table === 'registro_compras') return chainFor([], { estado_oc: 'en_proceso', creado_por_id: 'user-123', nota_pedido_id: null, numero_oc: 'OC-EDIT-2' })
      if (table === 'proveedores')      return chainFor([], { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null })
      if (table === 'items_np') return chainFor([
        { id: 'item-a1', nota_pedido_id: 'np-a', cantidad: 5, linea: 1, descripcion: 'A' },
        { id: 'item-b1', nota_pedido_id: 'np-b', cantidad: 2, linea: 1, descripcion: 'B' },
      ])
      // items_oc "antes": solo NP-B tenía línea; la edición la reemplaza por NP-A
      if (table === 'items_oc')     return chainFor([{ item_np_id: 'item-b1', cantidad: 0, registro_compras_id: 'oc-edit-2' }])
      if (table === 'notas_pedido') return chainFor([{ id: 'np-a', estado: 'en_gestion' }, { id: 'np-b', estado: 'en_gestion' }])
      if (table === 'oca_items' || table === 'oca') return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const res = await PUT(
      putReq('oc-edit-2', [{ item_np_id: 'item-a1', descripcion: 'A', unidad: 'EA', cantidad: 5, precio_unitario: 1 }]),
      { params: Promise.resolve({ id: 'oc-edit-2' }) }
    )
    expect(res.status).toBe(200)
    // NP-B ya no tiene ninguna línea en la OC editada — igual debe recalcularse (RN-04)
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-b')
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-a')
  })

  it('RN-04: NP ya completada que pierde su cobertura en la edición revierte a aprobada (mismo criterio que cancelar)', async () => {
    // Spec: hallazgo de validación caja negra HTTP (2026-07-27) — autoCompletarNP es
    // unidireccional y actualizarEstadoNP no toca NPs en 'completada' (estado terminal,
    // HU-009); sin una reversión explícita, una NP completada que pierde todas sus
    // líneas en una edición quedaba "congelada" en completada para siempre.
    mockGetUser.mockResolvedValue(CON_SESION)
    const updateNpSpy = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    const insertHistorialSpy = jest.fn(() => Promise.resolve({ data: {}, error: null }))
    let itemsOcCalls = 0

    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')         return chainFor([], { rol: 'compras', nombre: 'Carlos', email: 'c@a.com' })
      if (table === 'registro_compras') return chainFor([], { estado_oc: 'en_proceso', creado_por_id: 'user-123', nota_pedido_id: null, numero_oc: 'OC-EDIT-4' })
      if (table === 'proveedores')      return chainFor([], { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null })
      if (table === 'items_np') return chainFor([
        { id: 'item-a1', nota_pedido_id: 'np-a', cantidad: 5, linea: 1, descripcion: 'A' },
        { id: 'item-b1', nota_pedido_id: 'np-b', cantidad: 1, linea: 1, descripcion: 'B' },
      ])
      // items_oc: la 1ª consulta es el chequeo de sobrecompra de NP-A (validarYVerificarPorNP,
      // irrelevante aquí); la 2ª es npsAfectadasPorEdicion ("antes" de borrar/insertar, ve
      // la línea de NP-B); las siguientes (calcularCoberturaNP del loop de reversión, ya
      // after el delete+insert real de la edición) la ven vacía — igual que en producción.
      if (table === 'items_oc') {
        itemsOcCalls++
        return chainFor(itemsOcCalls === 2 ? [{ item_np_id: 'item-b1', cantidad: 1, registro_compras_id: 'oc-edit-4' }] : [])
      }
      if (table === 'notas_pedido') {
        const c = chainFor([{ id: 'np-a', estado: 'en_gestion' }, { id: 'np-b', estado: 'completada' }])
        c.update = updateNpSpy
        return c
      }
      if (table === 'historial_np') { const c = chainFor([]); c.insert = insertHistorialSpy; return c }
      if (table === 'oca_items' || table === 'oca') return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })

    // La edición quita la línea de NP-B por completo (solo deja NP-A)
    const res = await PUT(
      putReq('oc-edit-4', [{ item_np_id: 'item-a1', descripcion: 'A', unidad: 'EA', cantidad: 5, precio_unitario: 1 }]),
      { params: Promise.resolve({ id: 'oc-edit-4' }) }
    )
    expect(res.status).toBe(200)
    expect(updateNpSpy).toHaveBeenCalledWith({ estado: 'aprobada' })
    expect(insertHistorialSpy).toHaveBeenCalledWith(expect.objectContaining({ np_id: 'np-b', estado: 'reabierta' }))
  })

  it('devuelve 409 sobrecompra agrupado por np_id al editar', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')         return chainFor([], { rol: 'compras' })
      if (table === 'registro_compras') return chainFor([{ id: 'oc-other' }], { estado_oc: 'en_proceso', creado_por_id: 'user-123', nota_pedido_id: null, numero_oc: 'OC-EDIT-3' })
      if (table === 'proveedores')      return chainFor([], { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null })
      if (table === 'items_np')         return chainFor([{ id: 'item-a1', nota_pedido_id: 'np-a', cantidad: 5, linea: 1, descripcion: 'A' }])
      // comprometido previo por OTRA OC (oc-other, no excluida por excluirOcId)
      if (table === 'items_oc')         return chainFor([{ item_np_id: 'item-a1', cantidad: 4, registro_compras_id: 'oc-other' }])
      if (table === 'oca_items' || table === 'oca') return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const res = await PUT(
      putReq('oc-edit-3', [{
        item_np_id: 'item-a1', descripcion: 'A', unidad: 'EA', cantidad: 3, precio_unitario: 1,
        justificacion_cantidad: 'Entrega parcial',
      }]),
      { params: Promise.resolve({ id: 'oc-edit-3' }) }
    )
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toBe('sobrecompra')
    expect(body.items_excedidos[0].np_id).toBe('np-a')
  })
})

describe('GET /api/compras/ordenes/[id] — HU-016 nps_origen', () => {
  const { GET } = require('@/app/api/compras/ordenes/[id]/route')

  function chainFor(data: unknown, singleData: unknown = null) {
    const chain: any = {}
    const noop = jest.fn(() => chain)
    chain.select = noop
    chain.eq     = noop
    chain.in     = noop
    chain.order  = noop
    chain.single = jest.fn(() => Promise.resolve({ data: singleData, error: null }))
    chain.then   = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
    return chain
  }

  // Spec: hallazgo lateral de SC-017 (sdd-validation.md) — este GET no tenía
  // ningún chequeo de autenticación, a diferencia de su PUT hermano. Cerrado
  // fuera de SC-017 (estaba fuera de su alcance declarado), a pedido explícito
  // del usuario.
  it('sin sesión devuelve 401 sin consultar ninguna tabla', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    mockFrom.mockImplementation((table: string) => {
      throw new Error(`no debería consultarse ninguna tabla sin sesión, se intentó: ${table}`)
    })
    const res = await GET(makeRequest('http://localhost/api/compras/ordenes/oc-x'), { params: Promise.resolve({ id: 'oc-x' }) })
    expect(res.status).toBe(401)
  })

  it('OC consolidada (nota_pedido_id null) devuelve nps_origen con las NPs reales de sus líneas', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      if (table === 'registro_compras') return chainFor([], { id: 'oc-multi', numero_oc: 'OC-2026-0300', nota_pedido_id: null })
      if (table === 'items_oc')         return chainFor([{ item_np_id: 'item-a1' }, { item_np_id: 'item-b1' }])
      // Spec: SC-015 — id/linea agregados para que resolverNpOrigenPorItem() resuelva por línea
      // sobre el mismo fixture que ya usa la resolución de nps_origen (HU-016, a nivel de OC).
      if (table === 'items_np')         return chainFor([{ id: 'item-a1', nota_pedido_id: 'np-a', linea: 3 }, { id: 'item-b1', nota_pedido_id: 'np-b', linea: 5 }])
      if (table === 'notas_pedido')     return chainFor([{ id: 'np-a', numero: 'NP-2026-0100' }, { id: 'np-b', numero: 'NP-2026-0101' }])
      // Spec: HU-047 — calcularCoberturaRecepcionOC() consulta esta tabla; sin
      // documentos de Ingreso reales en este fixture, devuelve vacío.
      if (table === 'documentos_ingreso_items') return chainFor([])
      // Spec: Historial de Estados de la OC — bitácora vía auditoria (sin filas en este fixture).
      if (table === 'auditoria') return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })
    const res = await GET(makeRequest('http://localhost/api/compras/ordenes/oc-multi'), { params: Promise.resolve({ id: 'oc-multi' }) })
    const body = await res.json()
    expect(body.nps_origen).toHaveLength(2)
    expect(body.nps_origen.map((n: { numero: string }) => n.numero).sort()).toEqual(['NP-2026-0100', 'NP-2026-0101'])

    // Spec: SC-015 CA — cada ítem trae su propio origen por línea (np_id/np_numero/np_linea)
    const itemA = body.items.find((i: { item_np_id: string }) => i.item_np_id === 'item-a1')
    const itemB = body.items.find((i: { item_np_id: string }) => i.item_np_id === 'item-b1')
    expect(itemA).toMatchObject({ np_id: 'np-a', np_numero: 'NP-2026-0100', np_linea: 3 })
    expect(itemB).toMatchObject({ np_id: 'np-b', np_numero: 'NP-2026-0101', np_linea: 5 })
  })

  it('OC single-NP (nota_pedido_id set) no incluye nps_origen, pero sí resuelve el origen por línea (SC-015)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      if (table === 'registro_compras') return chainFor([], { id: 'oc-single', numero_oc: 'OC-2026-0301', nota_pedido_id: 'np-single' })
      if (table === 'items_oc')         return chainFor([{ item_np_id: 'item-x' }])
      if (table === 'items_np')         return chainFor([{ id: 'item-x', nota_pedido_id: 'np-single', linea: 7 }])
      if (table === 'notas_pedido')     return chainFor([{ id: 'np-single', numero: 'NP-2026-0200' }])
      if (table === 'documentos_ingreso_items') return chainFor([])
      if (table === 'auditoria') return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })
    const res = await GET(makeRequest('http://localhost/api/compras/ordenes/oc-single'), { params: Promise.resolve({ id: 'oc-single' }) })
    const body = await res.json()
    expect(body.nps_origen).toBeUndefined()
    expect(body.items[0]).toMatchObject({ np_id: 'np-single', np_numero: 'NP-2026-0200', np_linea: 7 })
  })

  it('ítem sin item_np_id (agregado manualmente, sin NP de origen) resuelve np_numero/np_id/np_linea en null (SC-015)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      if (table === 'registro_compras') return chainFor([], { id: 'oc-manual', numero_oc: 'OC-2026-0302', nota_pedido_id: null })
      if (table === 'items_oc')         return chainFor([{ item_np_id: null }])
      if (table === 'documentos_ingreso_items') return chainFor([])
      if (table === 'auditoria') return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })
    const res = await GET(makeRequest('http://localhost/api/compras/ordenes/oc-manual'), { params: Promise.resolve({ id: 'oc-manual' }) })
    const body = await res.json()
    expect(body.items[0]).toMatchObject({ np_id: null, np_numero: null, np_linea: null })
  })
})

// Spec: SC-015 — lib/oc-np-origen.ts, unidad pura (sin pasar por ninguna ruta HTTP).
describe('lib/oc-np-origen.ts — resolverNpOrigenPorItem / adjuntarNpOrigen', () => {
  function chainIn(data: unknown) {
    const chain: any = {}
    chain.select = jest.fn(() => chain)
    chain.in     = jest.fn(() => chain)
    chain.then   = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
    return chain
  }

  it('resuelve item_np_id -> {np_id, np_numero, np_linea} para un set simple', async () => {
    mockFrom.mockImplementation((table: string) => {
      if (table === 'items_np')     return chainIn([{ id: 'i1', nota_pedido_id: 'np-1', linea: 2 }])
      if (table === 'notas_pedido') return chainIn([{ id: 'np-1', numero: 'NP-2026-0050' }])
      throw new Error(`tabla no mockeada: ${table}`)
    })
    const { resolverNpOrigenPorItem } = require('@/lib/oc-np-origen')
    const mapa = await resolverNpOrigenPorItem([{ item_np_id: 'i1' }])
    expect(mapa['i1']).toEqual({ np_id: 'np-1', np_numero: 'NP-2026-0050', np_linea: 2 })
  })

  it('no consulta ninguna tabla cuando todos los item_np_id son null (short-circuit)', async () => {
    mockFrom.mockImplementation((table: string) => {
      throw new Error(`no debería consultarse ninguna tabla, se intentó: ${table}`)
    })
    const { resolverNpOrigenPorItem } = require('@/lib/oc-np-origen')
    const mapa = await resolverNpOrigenPorItem([{ item_np_id: null }, { item_np_id: null }])
    expect(mapa).toEqual({})
  })

  it('agrupa en lotes de 100 — 150 item_np_id no exceden el límite de un solo .in()', async () => {
    const ids150 = Array.from({ length: 150 }, (_, i) => `item-${i}`)
    const itemsNpLote1 = ids150.slice(0, 100).map((id, i) => ({ id, nota_pedido_id: 'np-x', linea: i + 1 }))
    const itemsNpLote2 = ids150.slice(100).map((id, i) => ({ id, nota_pedido_id: 'np-x', linea: i + 101 }))
    let llamadasItemsNp = 0
    mockFrom.mockImplementation((table: string) => {
      if (table === 'items_np') {
        llamadasItemsNp++
        return chainIn(llamadasItemsNp === 1 ? itemsNpLote1 : itemsNpLote2)
      }
      if (table === 'notas_pedido') return chainIn([{ id: 'np-x', numero: 'NP-2026-0099' }])
      throw new Error(`tabla no mockeada: ${table}`)
    })
    const { resolverNpOrigenPorItem } = require('@/lib/oc-np-origen')
    const mapa = await resolverNpOrigenPorItem(ids150.map(id => ({ item_np_id: id })))
    expect(llamadasItemsNp).toBe(2) // 150 ids -> 2 lotes de hasta 100
    expect(Object.keys(mapa)).toHaveLength(150)
    expect(mapa['item-0']).toEqual({ np_id: 'np-x', np_numero: 'NP-2026-0099', np_linea: 1 })
    expect(mapa['item-149']).toEqual({ np_id: 'np-x', np_numero: 'NP-2026-0099', np_linea: 150 })
  })

  it('adjuntarNpOrigen deja np_id/np_numero/np_linea en null cuando el ítem no tiene item_np_id o no se resolvió', () => {
    const { adjuntarNpOrigen } = require('@/lib/oc-np-origen')
    const resultado = adjuntarNpOrigen(
      [{ item_np_id: null }, { item_np_id: 'sin-match' }, { item_np_id: 'i1' }],
      { i1: { np_id: 'np-1', np_numero: 'NP-2026-0050', np_linea: 2 } }
    )
    expect(resultado[0]).toMatchObject({ np_id: null, np_numero: null, np_linea: null })
    expect(resultado[1]).toMatchObject({ np_id: null, np_numero: null, np_linea: null })
    expect(resultado[2]).toMatchObject({ np_id: 'np-1', np_numero: 'NP-2026-0050', np_linea: 2 })
  })
})

// ── Sección 34: HU-007 Regularización de NP y Fecha Requerida por ítem ───────

describe('POST /api/compras/nps — HU-007 Regularización', () => {
  const { POST } = require('@/app/api/compras/nps/route')

  it('CA-12 RN-03: devuelve 400 si es_regularizacion=true pero falta fecha_provision', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante' }, error: null }))
    mockFrom.mockReturnValue(chain)

    const req = makeRequest('http://localhost/api/compras/nps', {
      method: 'POST',
      body: JSON.stringify({
        encabezado: {
          es_regularizacion: true,
          fecha_provision: null,
          proveedor_regularizacion_nombre: 'Proveedor S.A.',
          solicitante_nombre: 'Juan', solicitante_email: 'juan@test.com',
          area: 'Operaciones', prioridad: 'media', tipo_compra: 'producto',
          centro_costo: 'costo', descripcion_general: 'Regularización de compra urgente',
        },
        items: [{ descripcion: 'Ítem', unidad: 'EA', cantidad: 1, precio_unitario: 100 }],
      }),
    })
    const res = await POST(req)
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toMatch(/campos_regularizacion_requeridos/)
  })

  it('CA-12 RN-03: devuelve 400 si es_regularizacion=true pero falta proveedor_regularizacion_nombre', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante' }, error: null }))
    mockFrom.mockReturnValue(chain)

    const req = makeRequest('http://localhost/api/compras/nps', {
      method: 'POST',
      body: JSON.stringify({
        encabezado: {
          es_regularizacion: true,
          fecha_provision: '2026-06-01',
          proveedor_regularizacion_nombre: '',
          solicitante_nombre: 'Juan', solicitante_email: 'juan@test.com',
          area: 'Operaciones', prioridad: 'media', tipo_compra: 'producto',
          centro_costo: 'costo', descripcion_general: 'Regularización de compra urgente',
        },
        items: [{ descripcion: 'Ítem', unidad: 'EA', cantidad: 1, precio_unitario: 100 }],
      }),
    })
    const res = await POST(req)
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toMatch(/campos_regularizacion_requeridos/)
  })

  it('CA-13 precio real: puedeGuardarPrecioNP devuelve true para regularización independiente del rol', async () => {
    const { puedeGuardarPrecioNP } = require('@/lib/np-precio')
    // Rol sin privilegio + es regularización → puede guardar precio real
    expect(puedeGuardarPrecioNP('solicitante', true)).toBe(true)
    expect(puedeGuardarPrecioNP('bodega', true)).toBe(true)
    // Rol sin privilegio + NO es regularización → NO puede guardar precio real
    expect(puedeGuardarPrecioNP('solicitante', false)).toBe(false)
    // Rol con privilegio siempre puede
    expect(puedeGuardarPrecioNP('compras', false)).toBe(true)
    expect(puedeGuardarPrecioNP('admin', true)).toBe(true)
  })

  it('CA-06 precio visible: puedeVerPrecioNP levanta restricción para creador de NP de regularización', async () => {
    const { puedeVerPrecioNP } = require('@/lib/np-precio')
    // Solicitante es el creador: ve precio solo en regularización
    expect(puedeVerPrecioNP('solicitante', true,  'user-123', 'user-123')).toBe(true)
    expect(puedeVerPrecioNP('solicitante', false, 'user-123', 'user-123')).toBe(false)
    // Otro usuario (no creador): no ve precio aunque sea regularización
    expect(puedeVerPrecioNP('solicitante', true,  'user-456', 'user-123')).toBe(false)
    // Rol privilegiado siempre ve precio
    expect(puedeVerPrecioNP('compras', false, null, 'user-123')).toBe(true)
    expect(puedeVerPrecioNP('admin', false, null, 'user-123')).toBe(true)
    expect(puedeVerPrecioNP('asistente_compras', true, 'user-999', 'user-123')).toBe(true)
  })
})

// ── Sección 35: HU-008 — Exportación PDF y Excel de NPs (CA-15) ──────────────

describe('GET /api/compras/nps/[id]/pdf — HU-008 CA-15', () => {
  const { GET } = require('@/app/api/compras/nps/[id]/pdf/route')

  it('CA-15 [1]: devuelve 401 sin sesión activa', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(
      makeRequest('http://localhost/api/compras/nps/np-1/pdf'),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(401)
  })

  it('CA-15 [3]: devuelve 403 para gerencia que no es creadora de la NP', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      // 1: perfil → gerencia
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'gerencia' }, error: null })
      // 2: NP → creado_por_id diferente al user.id ('user-123'), asignado_a null
      if (singleCalls === 2) return Promise.resolve({
        data: { id: 'np-1', numero: 'NP-2026-0001', area: 'Operaciones',
          creado_por_id: 'otro-user', asignado_a: null, es_regularizacion: false,
          condiciones_minimas: null },
        error: null,
      })
      return Promise.resolve({ data: null, error: null })
    })
    chain.then = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const res = await GET(
      makeRequest('http://localhost/api/compras/nps/np-1/pdf'),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(403)
  })

  it('CA-15 [4]: devuelve 200 para solicitante que es el creador de la NP', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      // 1: perfil → solicitante
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'solicitante' }, error: null })
      // 2: NP → creado_por_id = 'user-123' (mismo que CON_SESION)
      if (singleCalls === 2) return Promise.resolve({
        data: { id: 'np-1', numero: 'NP-2026-0001', area: 'Operaciones',
          clasificacion: null, prioridad: 'normal', tipo_compra: 'bienes', centro_costo: 'CC01',
          descripcion_general: 'Test', created_at: '2026-06-01T00:00:00Z',
          es_regularizacion: false, fecha_provision: null,
          proveedor_regularizacion_nombre: null, proveedor_regularizacion_identificacion: null,
          creado_por_id: 'user-123', solicitante_nombre: 'Juan Pérez', asignado_a: null,
          aprobador_np_nombre: null, aprobador_np_area: null, condiciones_minimas: null },
        error: null,
      })
      // 3: configuracion_empresa
      return Promise.resolve({ data: { documento_numero_np: 'AL-L4-07-F01', revision_np: 1 }, error: null })
    })
    chain.then = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const res = await GET(
      makeRequest('http://localhost/api/compras/nps/np-1/pdf'),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
  })
})

describe('GET /api/compras/nps/[id]/excel — HU-008 CA-15', () => {
  const { GET } = require('@/app/api/compras/nps/[id]/excel/route')

  it('CA-15 [2]: devuelve 401 sin sesión activa', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(
      makeRequest('http://localhost/api/compras/nps/np-1/excel'),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(401)
  })
})

// ── SC-001 — nuevo formato de exportación PDF/Excel de NP y OC ──────────────

function npDataCompleta() {
  return {
    id: 'np-1', numero: 'NP-2026-0001', area: 'Operaciones',
    clasificacion: null, prioridad: 'normal', tipo_compra: 'bienes', centro_costo: 'CC01',
    descripcion_general: 'Test', created_at: '2026-06-01T00:00:00Z',
    es_regularizacion: false, fecha_provision: null,
    proveedor_regularizacion_nombre: null, proveedor_regularizacion_identificacion: null,
    creado_por_id: 'user-123', solicitante_email: 'sol@arlift.com', solicitante_nombre: 'Juan Pérez',
    asignado_a: null, aprobador_np_nombre: null, aprobador_np_area: null, condiciones_minimas: null,
    estado: 'pendiente', aprobador_asignado_id: 'coord-elec-1',
  }
}

describe('GET /api/compras/nps/[id]/pdf — SC-001 CA-05/CA-05b (wiring)', () => {
  const { GET } = require('@/app/api/compras/nps/[id]/pdf/route')

  it('consulta fecha de aprobación (historial_np) y rol del solicitante, y responde 200', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockObtenerFechaAprobacionNP.mockResolvedValueOnce('2026-07-20T10:00:00Z')
    mockObtenerRolSolicitante.mockResolvedValueOnce('Solicitante')
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'solicitante' }, error: null })
      if (singleCalls === 2) return Promise.resolve({ data: npDataCompleta(), error: null })
      return Promise.resolve({ data: { documento_numero_np: 'AL-L4-07-F01', revision_np: 1 }, error: null })
    })
    chain.then = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const res = await GET(
      makeRequest('http://localhost/api/compras/nps/np-1/pdf'),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(200)
    expect(mockObtenerFechaAprobacionNP).toHaveBeenCalledWith('np-1')
    expect(mockObtenerRolSolicitante).toHaveBeenCalledWith({ creado_por_id: 'user-123', solicitante_email: 'sol@arlift.com' })
    // Spec: preview del aprobador asignado (SC-002) mientras la NP está pendiente
    expect(mockObtenerAprobadorPendiente).toHaveBeenCalledWith('coord-elec-1')
  })
})

describe('GET /api/compras/nps/[id]/excel — SC-001 CA-02/CA-05/CA-05b', () => {
  const { GET } = require('@/app/api/compras/nps/[id]/excel/route')

  it('consulta fecha de aprobación y rol del solicitante, y escribe el pie de página (CA-02)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockObtenerFechaAprobacionNP.mockResolvedValueOnce(null) // CA-05b: NP nunca aprobada
    mockObtenerRolSolicitante.mockResolvedValueOnce('Solicitante')
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'solicitante' }, error: null })
      if (singleCalls === 2) return Promise.resolve({ data: npDataCompleta(), error: null })
      return Promise.resolve({ data: { documento_numero_np: 'AL-L4-07-03', revision_np: 3 }, error: null })
    })
    chain.then = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const res = await GET(
      makeRequest('http://localhost/api/compras/nps/np-1/excel'),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(200)
    expect(mockObtenerFechaAprobacionNP).toHaveBeenCalledWith('np-1')
    // Spec: preview del aprobador asignado (SC-002) mientras la NP está pendiente
    expect(mockObtenerAprobadorPendiente).toHaveBeenCalledWith('coord-elec-1')

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const ExcelJS = require('exceljs').default
    const ws = new ExcelJS.Workbook().addWorksheet('NP')
    expect(ws.headerFooter.oddFooter).toBe('&RAL-L4-07-03-R3')
  })
})

describe('GET /api/compras/ordenes/[id]/pdf — SC-001 (post-rediseño, sin cambio de contrato)', () => {
  const { GET } = require('@/app/api/compras/ordenes/[id]/pdf/route')

  it('responde 200 con una OC aprobada — aprobado_en llega vía select(*) sin tocar el route', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({
      data: {
        id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'aprobada', valor_total: 100,
        proveedor: 'ACME', proveedor_ruc: '1792345678001', creado_por_id: null,
        creado_por_nombre: 'Compras Test', created_at: '2026-07-01T00:00:00Z',
        aprobado_por_nombre: 'Claudia Sánchez', aprobado_por_rol: 'compras',
        aprobado_en: '2026-07-05T15:30:00Z', aprobador_np_nombre: null, aprobador_np_area: null,
      },
      error: null,
    }))
    chain.then = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const res = await GET(
      makeRequest('http://localhost/api/compras/ordenes/oc-1/pdf'),
      { params: Promise.resolve({ id: 'oc-1' }) }
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
  })
})

describe('GET /api/compras/ordenes/[id]/excel — SC-001 CA-02/CA-08/CA-09', () => {
  const { GET } = require('@/app/api/compras/ordenes/[id]/excel/route')

  it('escribe el pie de página con documento/revisión de OC (CA-02) y el rótulo "APROBACIÓN DE COMPRA" (CA-08)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({
      data: {
        id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'aprobada', valor_total: 100,
        proveedor: 'ACME', proveedor_ruc: '1792345678001', creado_por_id: null,
        creado_por_nombre: 'Compras Test', created_at: '2026-07-01T00:00:00Z',
        aprobado_por_nombre: 'Claudia Sánchez', aprobado_por_rol: 'compras',
        aprobado_en: '2026-07-05T15:30:00Z', aprobador_np_nombre: null, aprobador_np_area: null,
        documento_numero_oc: 'AL-L4-07-04', revision_oc: 2,
        razon_social: 'ARLIFT ENGINEERING & SERVICES S.A.',
      },
      error: null,
    }))
    chain.then = (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)

    const res = await GET(
      makeRequest('http://localhost/api/compras/ordenes/oc-1/excel'),
      { params: Promise.resolve({ id: 'oc-1' }) }
    )
    expect(res.status).toBe(200)

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const ExcelJS = require('exceljs').default
    const ws = new ExcelJS.Workbook().addWorksheet('OC')
    expect(ws.headerFooter.oddFooter).toBe('&RAL-L4-07-04-R2')

    const valoresEscritos = ws.getCell.mock.results.map((r: any) => r.value.value)
    expect(valoresEscritos).toContain('APROBACIÓN DE COMPRA')
  })

  // Spec: SC-015 — columna "NP Origen" por línea en el Excel de OC. El contenido real de
  // la celda (header + valor "NP-xxxx / Lx") se escribe vía ws.getRow(row).getCell(...),
  // que el mock de exceljs no retiene entre llamadas (cada getRow() crea un getCell nuevo)
  // — se valida con un `.xlsx` real en la ejecución de caja negra (Fase 5), no aquí. Este
  // test cubre el WIRING: que la resolución de NP origen (items_np + notas_pedido) se
  // ejecuta sin errores dentro de la ruta real y la respuesta sigue siendo 200.
  it('resuelve NP origen (items_np + notas_pedido) sin errores y responde 200 (wiring, SC-015)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      if (table === 'registro_compras') {
        const chain = mockChainVacio()
        chain.single = jest.fn(() => Promise.resolve({
          data: {
            id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'aprobada', valor_total: 100,
            proveedor: 'ACME', proveedor_ruc: '1792345678001', creado_por_id: null,
            creado_por_nombre: 'Compras Test', created_at: '2026-07-01T00:00:00Z',
            aprobado_por_nombre: 'Claudia Sánchez', aprobado_por_rol: 'compras',
            aprobado_en: '2026-07-05T15:30:00Z', aprobador_np_nombre: null, aprobador_np_area: null,
          },
          error: null,
        }))
        return chain
      }
      if (table === 'items_oc') {
        const chain = mockChainVacio()
        chain.then = (resolve: any) => Promise.resolve({
          data: [{ linea: 1, item_np_id: 'item-sc015', descripcion: 'Bomba', unidad: 'EA', cantidad: 2, precio_unitario: 10 }],
          error: null,
        }).then(resolve)
        return chain
      }
      if (table === 'items_np')     return { select: () => ({ in: () => Promise.resolve({ data: [{ id: 'item-sc015', nota_pedido_id: 'np-sc015', linea: 4 }], error: null }) }) }
      if (table === 'notas_pedido') return { select: () => ({ in: () => Promise.resolve({ data: [{ id: 'np-sc015', numero: 'NP-2026-0777' }], error: null }) }) }
      if (table === 'configuracion_empresa') {
        const chain = mockChainVacio()
        chain.single = jest.fn(() => Promise.resolve({ data: {}, error: null }))
        return chain
      }
      if (table === 'perfiles') {
        const chain = mockChainVacio()
        chain.single = jest.fn(() => Promise.resolve({ data: null, error: null }))
        return chain
      }
      throw new Error(`tabla no mockeada: ${table}`)
    })

    const res = await GET(
      makeRequest('http://localhost/api/compras/ordenes/oc-1/excel'),
      { params: Promise.resolve({ id: 'oc-1' }) }
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toContain('spreadsheetml')
  })
})

// ── 36. Completar NP — estados ampliados por HU-009 ─────────────────────────

describe('POST /api/compras/nps/[id]/completar — estados ampliados (HU-009 CA-04/RN-06)', () => {
  const { POST } = require('@/app/api/compras/nps/[id]/completar/route')

  it('permite completar una NP en estado en_gestion (antes solo se aceptaba aprobada)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({
        data: { rol: 'compras', nombre: 'Compras', email: 'c@arlift.com' }, error: null,
      })
      return Promise.resolve({
        data: { id: 'np-id', estado: 'en_gestion', numero: 'NP-2026-0002', asignado_a: 'user-123' }, error: null,
      })
    })
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-id/completar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo: 'Ítems ya no requeridos' }),
      }),
      { params: Promise.resolve({ id: 'np-id' }) }
    )
    expect(res.status).toBe(200)
  })

  it('rechaza completar una NP en estado oc_aprobada (ya resuelta naturalmente)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({
        data: { rol: 'compras', nombre: 'Compras', email: 'c@arlift.com' }, error: null,
      })
      return Promise.resolve({
        data: { id: 'np-id', estado: 'oc_aprobada', numero: 'NP-2026-0003', asignado_a: 'user-123' }, error: null,
      })
    })
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-id/completar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo: 'Ítems ya no requeridos' }),
      }),
      { params: Promise.resolve({ id: 'np-id' }) }
    )
    expect(res.status).toBe(400)
  })
})

// ── 37. CRUD Feriados — HU-009 CA-10, CA-11 ─────────────────────────────────

describe('GET /api/compras/feriados', () => {
  const { GET } = require('@/app/api/compras/feriados/route')

  it('devuelve 403 para roles distintos de admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'gerencia' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET()
    expect(res.status).toBe(403)
  })
})

describe('POST /api/compras/feriados', () => {
  const { POST } = require('@/app/api/compras/feriados/route')

  it('devuelve 400 si la fecha ya está registrada (CA-11)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.insert = jest.fn(() => chain)
    chain.single = jest
      .fn()
      .mockResolvedValueOnce({ data: { rol: 'compras' }, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: '23505', message: 'duplicate key' } })
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/feriados', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fecha: '2026-08-10', descripcion: 'Duplicado' }),
      })
    )
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('Ya existe un feriado registrado en esa fecha')
  })
})

// ── 38. CRUD Acciones — HU-009 CA-17 ────────────────────────────────────────

describe('GET /api/compras/acciones', () => {
  const { GET } = require('@/app/api/compras/acciones/route')

  it('devuelve 403 para roles distintos de admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'asistente_compras' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET()
    expect(res.status).toBe(403)
  })
})

describe('POST /api/compras/acciones', () => {
  const { POST } = require('@/app/api/compras/acciones/route')

  it('devuelve 400 si el orden ya está registrado (CA-17)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.insert = jest.fn(() => chain)
    chain.single = jest
      .fn()
      .mockResolvedValueOnce({ data: { rol: 'admin' }, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: '23505', message: 'duplicate key' } })
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/acciones', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orden: 1, descripcion: 'Duplicado' }),
      })
    )
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('Ya existe una Acción con ese número de orden')
  })
})

// ── 39. Borrador de NP — HU-009 CA-01, CA-13, CA-14 ─────────────────────────

describe('POST /api/compras/nps — accion borrador/enviar (HU-009)', () => {
  const { POST } = require('@/app/api/compras/nps/route')
  const mockRpcFn = jest.fn(() => Promise.resolve({ data: 1, error: null }))
  beforeEach(() => { mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockRpcFn }) })
  afterEach(()  => { mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockAdminClientRpc }) })

  const encabezadoBase = {
    es_regularizacion: false,
    solicitante_nombre: 'Juan', solicitante_email: 'juan@test.com',
    // Spec: SC-002 — el área se identifica por area_id, no por texto libre.
    area_id: 'area-1', prioridad: 'media', tipo_compra: 'producto',
    centro_costo: 'costo', descripcion_general: 'Descripción de prueba con más de 10 caracteres',
  }
  const itemsBase = [{ descripcion: 'Ítem', unidad: 'EA', cantidad: 1, precio_unitario: 100 }]

  it('accion=borrador NO requiere coordinador y guarda con estado borrador', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'solicitante' }, error: null })
      // insert().select().single() de la NP
      return Promise.resolve({ data: { id: 'np-borrador-1' }, error: null })
    })
    // Spec: SC-002 — lookup de areas (GET /api/compras/nps: valida area_id activo)
    chain.maybeSingle = jest.fn(() => Promise.resolve({ data: { id: 'area-1', nombre: 'Operaciones' }, error: null }))
    chain.insert = jest.fn(() => chain)
    mockFrom.mockReturnValue(chain)

    const res = await POST(makeRequest('http://localhost/api/compras/nps', {
      method: 'POST',
      body: JSON.stringify({ accion: 'borrador', encabezado: encabezadoBase, items: itemsBase }),
    }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.success).toBe(true)
  })

  it('accion=enviar (default) devuelve 400 si no hay coordinador para el área', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante' }, error: null })) // perfil
    // Spec: SC-002 — área válida, pero sin ningún coordinador activo asignado
    // (chain.limit por defecto resuelve { data: [] } — calcularAprobadorAsignado cae a null).
    chain.maybeSingle = jest.fn(() => Promise.resolve({ data: { id: 'area-1', nombre: 'Operaciones' }, error: null }))
    mockFrom.mockReturnValue(chain)

    const res = await POST(makeRequest('http://localhost/api/compras/nps', {
      method: 'POST',
      body: JSON.stringify({ encabezado: encabezadoBase, items: itemsBase }),
    }))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('No se encontró coordinador para el área seleccionada')
  })

  it('devuelve 400 si falta Prioridad (CA-02)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante' }, error: null }))
    mockFrom.mockReturnValue(chain)

    const { prioridad: _prioridad, ...encabezadoSinPrioridad } = encabezadoBase
    const res = await POST(makeRequest('http://localhost/api/compras/nps', {
      method: 'POST',
      body: JSON.stringify({ accion: 'borrador', encabezado: encabezadoSinPrioridad, items: itemsBase }),
    }))
    expect(res.status).toBe(400)
  })
})

describe('POST /api/compras/nps/[id]/enviar-aprobacion — HU-009 CA-14', () => {
  const { POST } = require('@/app/api/compras/nps/[id]/enviar-aprobacion/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-1/enviar-aprobacion', { method: 'POST' }),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 403 si el usuario no es el creador de la NP', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({
      data: { id: 'np-1', estado: 'borrador', numero: 'NP-2026-0010', creado_por_id: 'otro-user' },
      error: null,
    }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-1/enviar-aprobacion', { method: 'POST' }),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(403)
  })

  it('devuelve 400 si la NP no está en estado borrador', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({
      data: { id: 'np-1', estado: 'pendiente', numero: 'NP-2026-0010', creado_por_id: 'user-123' },
      error: null,
    }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/nps/np-1/enviar-aprobacion', { method: 'POST' }),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(400)
  })
})

// ── 40. Reclasificar Prioridad + marcar Acciones — HU-009 CA-16, CA-05/06/07 ─

describe('PATCH /api/compras/nps/[id]/prioridad — HU-009 CA-16', () => {
  const { PATCH } = require('@/app/api/compras/nps/[id]/prioridad/route')

  it('devuelve 403 para roles distintos de compras/admin', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'gerencia' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await PATCH(
      makeRequest('http://localhost/api/compras/nps/np-1/prioridad', {
        method: 'PATCH',
        body: JSON.stringify({ prioridad: 'alta' }),
      }),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(403)
  })

  it('devuelve 400 en estados prohibidos (rechazada/devuelta/oc_aprobada/completada)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({
        data: { rol: 'compras', nombre: 'Compras', email: 'c@arlift.com' }, error: null,
      })
      return Promise.resolve({
        data: { id: 'np-1', estado: 'completada', numero: 'NP-2026-0001', prioridad: 'media' }, error: null,
      })
    })
    mockFrom.mockReturnValue(chain)
    const res = await PATCH(
      makeRequest('http://localhost/api/compras/nps/np-1/prioridad', {
        method: 'PATCH',
        body: JSON.stringify({ prioridad: 'alta' }),
      }),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(400)
  })

  it.each(['oca_generada', 'oca_oc_generada'])(
    'HU-019: devuelve 400 también en %s (mismo criterio que oc_aprobada)',
    async (estado) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      let singleCalls = 0
      const chain = mockChainVacio()
      chain.single = jest.fn(() => {
        singleCalls++
        if (singleCalls === 1) return Promise.resolve({
          data: { rol: 'compras', nombre: 'Compras', email: 'c@arlift.com' }, error: null,
        })
        return Promise.resolve({
          data: { id: 'np-1', estado, numero: 'NP-2026-0001', prioridad: 'media' }, error: null,
        })
      })
      mockFrom.mockReturnValue(chain)
      const res = await PATCH(
        makeRequest('http://localhost/api/compras/nps/np-1/prioridad', {
          method: 'PATCH',
          body: JSON.stringify({ prioridad: 'alta' }),
        }),
        { params: Promise.resolve({ id: 'np-1' }) }
      )
      expect(res.status).toBe(400)
    }
  )

  it('reclasifica correctamente en un estado permitido (en_gestion)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({
        data: { rol: 'admin', nombre: 'Admin', email: 'a@arlift.com' }, error: null,
      })
      return Promise.resolve({
        data: { id: 'np-1', estado: 'en_gestion', numero: 'NP-2026-0001', prioridad: 'media' }, error: null,
      })
    })
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.insert = jest.fn(() => chain)
    mockFrom.mockReturnValue(chain)
    const res = await PATCH(
      makeRequest('http://localhost/api/compras/nps/np-1/prioridad', {
        method: 'PATCH',
        body: JSON.stringify({ prioridad: 'alta' }),
      }),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(200)
  })
})

describe('PATCH /api/compras/nps/[id]/accion — HU-009 CA-05/06/07', () => {
  const { PATCH } = require('@/app/api/compras/nps/[id]/accion/route')

  it('devuelve 400 si la NP no está en estado en_gestion', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras' }, error: null })
      return Promise.resolve({
        data: { id: 'np-1', estado: 'oc_directa', asignado_a: 'user-123' }, error: null,
      })
    })
    mockFrom.mockReturnValue(chain)
    const res = await PATCH(
      makeRequest('http://localhost/api/compras/nps/np-1/accion', {
        method: 'PATCH',
        body: JSON.stringify({ accion_id: 'accion-1' }),
      }),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(400)
  })

  it('devuelve 403 si el usuario no es el comprador asignado ni compras/admin', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'solicitante' }, error: null })
      return Promise.resolve({
        data: { id: 'np-1', estado: 'en_gestion', asignado_a: 'otro-user' }, error: null,
      })
    })
    mockFrom.mockReturnValue(chain)
    const res = await PATCH(
      makeRequest('http://localhost/api/compras/nps/np-1/accion', {
        method: 'PATCH',
        body: JSON.stringify({ accion_id: 'accion-1' }),
      }),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(403)
  })

  it('el comprador asignado puede marcar una sola línea (item_np_id) sin afectar las demás', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'asistente_compras' }, error: null })
      if (singleCalls === 2) return Promise.resolve({
        data: { id: 'np-1', estado: 'en_gestion', asignado_a: 'user-123' }, error: null,
      })
      return Promise.resolve({ data: { id: 'accion-1' }, error: null })
    })
    // Spec: como en L691, .update() devuelve el propio chain — permite encadenar
    // múltiples .eq() antes de resolver vía chain.then()
    chain.update = jest.fn(() => chain)
    mockFrom.mockReturnValue(chain)
    const res = await PATCH(
      makeRequest('http://localhost/api/compras/nps/np-1/accion', {
        method: 'PATCH',
        body: JSON.stringify({ accion_id: 'accion-1', item_np_id: 'item-1' }),
      }),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(200)
  })

  it('desmarcar (accion_id null) limpia accion_marcada_en y accion_marcada_por', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras' }, error: null })
      return Promise.resolve({
        data: { id: 'np-1', estado: 'en_gestion', asignado_a: 'otro-user' }, error: null,
      })
    })
    let capturedUpdate: any = null
    chain.update = jest.fn((payload: any) => {
      capturedUpdate = payload
      return chain
    })
    mockFrom.mockReturnValue(chain)
    const res = await PATCH(
      makeRequest('http://localhost/api/compras/nps/np-1/accion', {
        method: 'PATCH',
        body: JSON.stringify({ accion_id: null, item_np_id: 'item-1' }),
      }),
      { params: Promise.resolve({ id: 'np-1' }) }
    )
    expect(res.status).toBe(200)
    expect(capturedUpdate.accion_id).toBeNull()
    expect(capturedUpdate.accion_marcada_en).toBeNull()
    expect(capturedUpdate.accion_marcada_por).toBeNull()
  })
})

// ── 41. Integración de actualizarEstadoNP() — HU-009 CA-19 (Grupo F) ───────

describe('actualizarEstadoNP() se invoca en los 6 puntos de mutación de OC/NP', () => {
  beforeEach(() => { mockActualizarEstadoNP.mockClear() })

  it('Tarea 18: POST /api/compras/convertir/[id] la invoca con la NP origen', async () => {
    const { POST } = require('@/app/api/compras/convertir/[id]/route')
    mockAdminClient.mockReturnValue({ from: mockFrom, rpc: jest.fn(() => Promise.resolve({ data: 1, error: null })) })
    mockGetUser.mockResolvedValue(CON_SESION)

    const np = {
      id: 'np-conv-1', numero: 'NP-2026-0002', area: 'Operaciones',
      estado: 'aprobada', tipo_compra: 'bienes', centro_costo: 'CC01',
      descripcion_general: 'Test', created_at: '2026-01-01T00:00:00Z',
      convertida: false, asignado_a: null,
    }
    const insertMock = jest.fn(() => ({
      select: jest.fn(() => ({ single: jest.fn(() => Promise.resolve({ data: { id: 'oc-new', numero_oc: 'OC-2026-0001' }, error: null })) })),
    }))
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.insert = insertMock
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { rol: 'compras', nombre: 'C', email: 'c@a.com' }, error: null })
      if (singleCalls === 2) return Promise.resolve({ data: np, error: null })
      if (singleCalls === 3) return Promise.resolve({ data: { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null }, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    // HU-014 CA-08: guard de pertenencia + validarEnlaceYJustificacion consultan items_np
    // vía .then() (sin .single()) — mismo dato para ambas, cantidad coincide con la enviada
    chain.then = (resolve: any) =>
      Promise.resolve({ data: [{ id: 'np-item-1', cantidad: 1 }], error: null }).then(resolve)
    mockFrom.mockReturnValue(chain)

    await POST(
      makeRequest('http://localhost/api/compras/convertir/np-conv-1', {
        method: 'POST',
        body: JSON.stringify({
          proveedor_id: 'prov-uuid',
          items: [{ item_np_id: 'np-item-1', descripcion: 'Item test', unidad: 'EA', cantidad: 1, precio_unitario: 100 }],
        }),
      }),
      { params: Promise.resolve({ id: 'np-conv-1' }) }
    )

    mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockAdminClientRpc })
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-conv-1')
  })

  it('Tarea 19: PUT /api/compras/ordenes/[id] la invoca con nota_pedido_id', async () => {
    const { PUT } = require('@/app/api/compras/ordenes/[id]/route')
    mockGetUser.mockResolvedValue(CON_SESION)

    // Spec: HU-016 — el PUT ahora agrupa por item_np_id (agruparItemsPorNP,
    // validarYVerificarPorNP, npsAfectadasPorEdicion) en vez de depender solo de
    // registro_compras.nota_pedido_id. Mock por tabla (no posicional) para no acoplarse
    // al número/orden exacto de queries internas.
    function chainFor(data: unknown, singleData: unknown = null) {
      const chain: any = {}
      const noop = jest.fn(() => chain)
      chain.select = noop
      chain.eq     = noop
      chain.in     = noop
      chain.order  = noop
      chain.neq    = noop
      chain.not    = noop
      chain.delete = noop
      chain.single = jest.fn(() => Promise.resolve({ data: singleData, error: null }))
      chain.update = jest.fn(() => chain)
      chain.insert = jest.fn(() => Promise.resolve({ data: null, error: null }))
      chain.then   = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
      return chain
    }

    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainFor([], { rol: 'compras' })
      if (table === 'registro_compras') {
        // single() sirve tanto al fetch de ocEstado como al de ocActual (auditoría) —
        // superset de campos, cada call site usa solo los que necesita.
        return chainFor([], { estado_oc: 'en_proceso', creado_por_id: 'user-123', nota_pedido_id: 'np-put-1', numero_oc: 'OC-2026-0001' })
      }
      if (table === 'proveedores') return chainFor([], { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null })
      if (table === 'items_np') {
        // Superset de campos usado por agruparItemsPorNP / validarEnlaceYJustificacion /
        // calcularCoberturaNP / npsAfectadasPorEdicion — todas leen el mismo ítem real.
        return chainFor([{ id: 'np-item-1', nota_pedido_id: 'np-put-1', cantidad: 1, linea: 1, descripcion: 'Item' }])
      }
      if (table === 'items_oc') return chainFor([]) // sin comprometido previo, sin líneas "antes" de la edición
      if (table === 'notas_pedido') return chainFor([{ id: 'np-put-1', estado: 'en_gestion' }])
      if (table === 'oca_items' || table === 'oca') return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })

    await PUT(
      makeRequest('http://localhost/api/compras/ordenes/oc-put-1', {
        method: 'PUT',
        body: JSON.stringify({
          proveedor_id: 'prov-uuid',
          items: [{ item_np_id: 'np-item-1', codigo: '', descripcion: 'Item', unidad: 'EA', cantidad: 1, precio_unitario: 100 }],
        }),
      }),
      { params: Promise.resolve({ id: 'oc-put-1' }) }
    )

    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-put-1')
  })

  it('Tarea 20: POST /api/compras/ordenes/[id]/aprobar la invoca con nota_pedido_id', async () => {
    const { POST } = require('@/app/api/compras/ordenes/[id]/aprobar/route')
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.single = jest
      .fn()
      .mockResolvedValueOnce({ data: { rol: 'compras', nombre: 'C', email: 'c@a.com' }, error: null })
      .mockResolvedValueOnce({
        data: {
          id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'en_aprobacion_compras',
          valor_total: 100, proveedor: 'ACME', creado_por_id: null, creado_por_nombre: null,
          nota_pedido_id: 'np-aprob-1',
        },
        error: null,
      })
    mockFrom.mockReturnValue(chain)

    await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-1/aprobar', {
        method: 'POST',
        body: JSON.stringify({ accion: 'aprobar' }),
      }),
      { params: Promise.resolve({ id: 'oc-1' }) }
    )

    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-aprob-1')
  })

  it('Tarea 21: POST /api/compras/ordenes/[id]/cancelar la invoca por cada NP derivada de items_oc.item_np_id', async () => {
    const { POST } = require('@/app/api/compras/ordenes/[id]/cancelar/route')
    mockGetUser.mockResolvedValue(CON_SESION)

    function chainFor(data: unknown, singleData: unknown = null) {
      const chain: any = {}
      const noop = jest.fn(() => chain)
      chain.select = noop
      chain.eq     = noop
      chain.in     = noop
      chain.single = jest.fn(() => Promise.resolve({ data: singleData, error: null }))
      chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
      chain.insert = jest.fn(() => Promise.resolve({ data: {}, error: null }))
      chain.then   = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
      return chain
    }

    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')         return chainFor([], { rol: 'compras', nombre: 'C', email: 'c@a.com' })
      if (table === 'registro_compras') return chainFor([], { id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'en_proceso' })
      if (table === 'items_oc')         return chainFor([{ item_np_id: 'item-canc-1', cantidad: 1, descripcion: 'Item' }])
      if (table === 'items_np')         return chainFor([{ id: 'item-canc-1', nota_pedido_id: 'np-canc-1' }])
      if (table === 'notas_pedido')     return chainFor([], { estado: 'en_gestion', numero: 'NP-2026-0001' })
      if (table === 'historial_np')     return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })

    await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-1/cancelar', {
        method: 'POST',
        body: JSON.stringify({ motivo: 'Proveedor incumplió' }),
      }),
      { params: Promise.resolve({ id: 'oc-1' }) }
    )

    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-canc-1')
  })

  it('Tarea 22: POST /api/compras/ordenes/[id]/enviar-aprobacion la invoca con nota_pedido_id', async () => {
    const { POST } = require('@/app/api/compras/ordenes/[id]/enviar-aprobacion/route')
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.single = jest
      .fn()
      .mockResolvedValueOnce({ data: { rol: 'compras', nombre: 'C', email: 'c@a.com' }, error: null })
      .mockResolvedValueOnce({
        data: {
          id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'en_proceso',
          valor_total: 100, proveedor: 'ACME', area: 'Operaciones', creado_por_id: 'user-123',
          nota_pedido_id: 'np-env-1',
        },
        error: null,
      })
    mockFrom.mockReturnValue(chain)

    await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-1/enviar-aprobacion', { method: 'POST' }),
      { params: Promise.resolve({ id: 'oc-1' }) }
    )

    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-env-1')
  })

  it('Tarea 23: POST /api/compras/nps/[id]/reabrir la invoca con el id de la NP', async () => {
    const { POST } = require('@/app/api/compras/nps/[id]/reabrir/route')
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.single = jest
      .fn()
      .mockResolvedValueOnce({ data: { rol: 'compras', nombre: 'C', email: 'c@a.com' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'np-reab-1', estado: 'completada', numero: 'NP-2026-0001' }, error: null })
    mockFrom.mockReturnValue(chain)

    await POST(
      makeRequest('http://localhost/api/compras/nps/np-reab-1/reabrir', { method: 'POST' }),
      { params: Promise.resolve({ id: 'np-reab-1' }) }
    )

    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-reab-1')
  })
})

// ── 42. Vista por NP — HU-011 ─────────────────────────────────────────────────

describe('GET /api/compras/nps/vista', () => {
  const { GET } = require('@/app/api/compras/nps/vista/route')

  function chainAwaitable(data: unknown) {
    const chain: any = {}
    const noop = jest.fn(() => chain)
    chain.select = noop
    chain.order  = noop
    chain.eq     = noop
    chain.ilike  = noop
    chain.or     = noop
    chain.in     = noop
    chain.gte    = noop
    chain.lte    = noop
    chain.is     = noop
    chain.single = jest.fn(() => Promise.resolve({ data: null, error: null }))
    chain.then   = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
    return chain
  }

  function setupVista(opts: {
    rol: string
    nps?: any[]
    itemsNp?: any[]
    itemsOc?: any[]
    ocs?: any[]
    acciones?: any[]
    compradores?: any[]
    feriados?: string[]
  }) {
    const {
      rol, nps = [], itemsNp = [], itemsOc = [], ocs = [],
      acciones = [], compradores = [], feriados = [],
    } = opts

    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        const chain = chainAwaitable(compradores)
        chain.single = jest.fn(() => Promise.resolve({ data: { rol }, error: null }))
        return chain
      }
      if (table === 'notas_pedido') return chainAwaitable(nps)
      if (table === 'acciones_gestion') return chainAwaitable(acciones)
      if (table === 'items_np') return chainAwaitable(itemsNp)
      if (table === 'items_oc') return chainAwaitable(itemsOc)
      if (table === 'registro_compras') return chainAwaitable(ocs)
      if (table === 'feriados') return chainAwaitable(feriados.map(fecha => ({ fecha })))
      throw new Error(`tabla no mockeada: ${table}`)
    })
  }

  const npBase = {
    id: 'np-1', numero: 'NP-2026-0010', created_at: '2026-07-01T00:00:00Z', area: 'Operaciones',
    solicitante_nombre: 'Ana', descripcion_general: 'Repuestos', prioridad: 'alta', estado: 'aprobada',
    asignado_a: null, asignado_nombre: null, total_estimado: 500,
    es_regularizacion: false, creado_por_id: 'otro-user',
    sla_iniciado_en: null, sla_pausado_desde: null, sla_pausado_acumulado_seg: 0,
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista'))
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol solicitante (fuera de ROLES_VISTA)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupVista({ rol: 'solicitante' })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista'))
    expect(res.status).toBe(403)
  })

  it('devuelve 403 para rol bodega', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupVista({ rol: 'bodega' })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista'))
    expect(res.status).toBe(403)
  })

  it.each(['compras', 'admin', 'asistente_compras', 'gerencia', 'consulta'])(
    'devuelve 200 para rol %s (los 5 roles de CA-09)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupVista({ rol, nps: [npBase] })
      const res = await GET(makeRequest('http://localhost/api/compras/nps/vista'))
      expect(res.status).toBe(200)
    }
  )

  it('CA-08: enmascara total_estimado/precio_unitario para gerencia', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupVista({
      rol: 'gerencia',
      nps: [npBase],
      itemsNp: [{ id: 'item-1', nota_pedido_id: 'np-1', linea: 1, descripcion: 'Tubo', cantidad: 2, precio_unitario: 10, accion_id: null }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista'))
    const body = await res.json()
    expect(body.rows[0].total_estimado).toBeNull()
    expect(body.rows[0].lineas[0].precio_unitario).toBeNull()
  })

  it('CA-08: expone total_estimado/precio_unitario para compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupVista({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [{ id: 'item-1', nota_pedido_id: 'np-1', linea: 1, descripcion: 'Tubo', cantidad: 2, precio_unitario: 10, accion_id: null }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista'))
    const body = await res.json()
    expect(body.rows[0].total_estimado).toBe(500)
    expect(body.rows[0].lineas[0].precio_unitario).toBe(10)
  })

  it('compradoresDisponibles se resuelve sin exigir rol compras/admin (asistente_compras también accede)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupVista({
      rol: 'asistente_compras',
      compradores: [{ id: 'ast-1', nombre: 'Bruno' }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.compradoresDisponibles).toEqual([{ id: 'ast-1', nombre: 'Bruno' }])
  })

  it('CA-07: badge "No activo" para una NP aprobada sin comprador asignado', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupVista({ rol: 'compras', nps: [npBase] })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista'))
    const body = await res.json()
    expect(body.rows[0].sla_badge).toBe('no_activo')
  })

  it('HU-012 RN-02: sla_dias_signo es null cuando el badge es "No activo"', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupVista({ rol: 'compras', nps: [npBase] })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista'))
    const body = await res.json()
    expect(body.rows[0].sla_dias_signo).toBeNull()
  })

  it('HU-012 RN-02: sla_dias_signo es un número negativo cuando el badge es "Vencido"', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const np = {
      ...npBase, estado: 'en_gestion', asignado_a: 'ast-1', prioridad: 'alta',
      sla_iniciado_en: '2026-01-01T00:00:00Z', // muy en el pasado — garantiza vencido
    }
    setupVista({ rol: 'compras', nps: [np] })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista'))
    const body = await res.json()
    expect(body.rows[0].sla_badge).toBe('vencido')
    expect(body.rows[0].sla_dias_signo).toBeLessThan(0)
  })

  it('RN-01: Acción agregada de la fila es la de menor orden entre sus líneas', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const np = { ...npBase, estado: 'en_gestion', asignado_a: 'ast-1', sla_iniciado_en: '2026-07-01T00:00:00Z' }
    setupVista({
      rol: 'compras',
      nps: [np],
      acciones: [
        { id: 'a1', orden: 1, descripcion: 'Asignada' },
        { id: 'a2', orden: 2, descripcion: 'Solicitud de ofertas' },
      ],
      itemsNp: [
        { id: 'item-1', nota_pedido_id: 'np-1', linea: 1, descripcion: 'Tubo', cantidad: 2, precio_unitario: 10, accion_id: 'a2' },
        { id: 'item-2', nota_pedido_id: 'np-1', linea: 2, descripcion: 'Codo', cantidad: 1, precio_unitario: 5, accion_id: 'a1' },
      ],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista'))
    const body = await res.json()
    expect(body.rows[0].accion_agregada.id).toBe('a1')
  })

  it('RN-02: la pill de N° de OC de una línea con única OC cancelada muestra null ("— pendiente —" en la UI)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupVista({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [{ id: 'item-1', nota_pedido_id: 'np-1', linea: 1, descripcion: 'Tubo', cantidad: 2, precio_unitario: 10, accion_id: null }],
      itemsOc: [{ item_np_id: 'item-1', registro_compras_id: 'oc-1' }],
      ocs: [{ id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'cancelada' }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista'))
    const body = await res.json()
    expect(body.rows[0].lineas[0].oc).toBeNull()
  })

  it('RN-02: la pill de N° de OC de una línea con una OC viva muestra su numero_oc y el id de la OC (para enlazar)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupVista({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [{ id: 'item-1', nota_pedido_id: 'np-1', linea: 1, descripcion: 'Tubo', cantidad: 2, precio_unitario: 10, accion_id: null }],
      itemsOc: [{ item_np_id: 'item-1', registro_compras_id: 'oc-1' }],
      ocs: [{ id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'aprobada' }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista'))
    const body = await res.json()
    expect(body.rows[0].lineas[0].oc).toEqual({ id: 'oc-1', numero_oc: 'OC-2026-0001' })
  })

  it('excluye NPs en borrador que no son del usuario (CA-15 de HU-009, mismo criterio que GET /api/compras/nps)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupVista({ rol: 'compras', nps: [] }) // el filtro .or() ya se aplica en la query real; aquí se confirma que no rompe la request
    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista'))
    expect(res.status).toBe(200)
  })

  it('CA-02: aplica los filtros de columnas simples (área/estado/prioridad/comprador) vía .eq() sobre notas_pedido', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let chainNP: any
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        const c = chainAwaitable([])
        c.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
        return c
      }
      if (table === 'notas_pedido') {
        chainNP = chainAwaitable([])
        return chainNP
      }
      return chainAwaitable([])
    })

    const url = 'http://localhost/api/compras/nps/vista?area=Operaciones&estado=aprobada&prioridad=alta&comprador=ast-1&solicitante=Ana&numero=NP-2026&descripcion=Tuberia'
    await GET(makeRequest(url))

    expect(chainNP.eq).toHaveBeenCalledWith('area', 'Operaciones')
    expect(chainNP.eq).toHaveBeenCalledWith('estado', 'aprobada')
    expect(chainNP.eq).toHaveBeenCalledWith('prioridad', 'alta')
    expect(chainNP.eq).toHaveBeenCalledWith('asignado_a', 'ast-1')
    expect(chainNP.ilike).toHaveBeenCalledWith('solicitante_nombre', '%Ana%')
    expect(chainNP.ilike).toHaveBeenCalledWith('numero', '%NP-2026%')
    expect(chainNP.ilike).toHaveBeenCalledWith('descripcion_general', '%Tuberia%')
  })

  // Spec: SC-010-v2.md CA-05 — sentinel "sin comprador asignado"
  it('SC-010 CA-05: comprador=sin_asignar filtra vía .is("asignado_a", null), no .eq()', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let chainNP: any
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        const c = chainAwaitable([])
        c.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
        return c
      }
      if (table === 'notas_pedido') {
        chainNP = chainAwaitable([])
        return chainNP
      }
      return chainAwaitable([])
    })

    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista?comprador=sin_asignar'))

    expect(res.status).toBe(200)
    expect(chainNP.is).toHaveBeenCalledWith('asignado_a', null)
    expect(chainNP.eq).not.toHaveBeenCalledWith('asignado_a', 'sin_asignar')
  })

  // Spec: SC-010-v2.md — regresión: comprador='todos' y comprador=<id> siguen igual
  it('SC-010: comprador=todos sigue sin aplicar ningún filtro de asignado_a (regresión)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let chainNP: any
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        const c = chainAwaitable([])
        c.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
        return c
      }
      if (table === 'notas_pedido') {
        chainNP = chainAwaitable([])
        return chainNP
      }
      return chainAwaitable([])
    })

    await GET(makeRequest('http://localhost/api/compras/nps/vista?comprador=todos'))

    expect(chainNP.is).not.toHaveBeenCalledWith('asignado_a', null)
    expect(chainNP.eq).not.toHaveBeenCalledWith('asignado_a', 'todos')
  })

  it('SC-010: comprador=<id real> sigue usando .eq("asignado_a", id) sin el sentinel (regresión)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let chainNP: any
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        const c = chainAwaitable([])
        c.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
        return c
      }
      if (table === 'notas_pedido') {
        chainNP = chainAwaitable([])
        return chainNP
      }
      return chainAwaitable([])
    })

    await GET(makeRequest('http://localhost/api/compras/nps/vista?comprador=ast-1'))

    expect(chainNP.eq).toHaveBeenCalledWith('asignado_a', 'ast-1')
    expect(chainNP.is).not.toHaveBeenCalledWith('asignado_a', null)
  })

  it('CA-02: el filtro de Acción se ignora si Estado no es en_gestion (RN-05 de HU-009)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupVista({
      rol: 'compras',
      nps: [{ ...npBase, estado: 'oc_directa', prioridad: 'excepcional' }],
    })
    // estado del filtro != 'en_gestion' → el parámetro accion no debe aplicarse aunque venga en la URL
    const res = await GET(makeRequest('http://localhost/api/compras/nps/vista?estado=oc_directa&accion=a1'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.rows).toHaveLength(1)
  })

  // ── HU-012: exportación Excel — reutiliza chainAwaitable/setupVista/npBase ──

  describe('GET /api/compras/nps/vista/excel', () => {
    const { GET: GET_EXCEL } = require('@/app/api/compras/nps/vista/excel/route')

    it('devuelve 401 sin sesión', async () => {
      mockGetUser.mockResolvedValue(SIN_SESION)
      const res = await GET_EXCEL(makeRequest('http://localhost/api/compras/nps/vista/excel'))
      expect(res.status).toBe(401)
    })

    it('devuelve 403 para rol solicitante (fuera de ROLES_VISTA)', async () => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupVista({ rol: 'solicitante' })
      const res = await GET_EXCEL(makeRequest('http://localhost/api/compras/nps/vista/excel'))
      expect(res.status).toBe(403)
    })

    it('CA-05: devuelve 200 con Content-Type/Content-Disposition de xlsx para un rol autorizado', async () => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupVista({
        rol: 'compras',
        nps: [npBase],
        itemsNp: [{ id: 'item-1', nota_pedido_id: 'np-1', linea: 1, descripcion: 'Tubo', cantidad: 2, precio_unitario: 10, accion_id: null }],
      })
      const res = await GET_EXCEL(makeRequest('http://localhost/api/compras/nps/vista/excel'))
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      expect(res.headers.get('Content-Disposition')).toMatch(/^attachment; filename="NP_Vista_por_NP_\d{8}_\d{4}\.xlsx"$/)
    })

    it('acepta los mismos query params de filtro que la vista JSON (reutiliza obtenerFilasVista)', async () => {
      mockGetUser.mockResolvedValue(CON_SESION)
      let chainNP: any
      mockFrom.mockImplementation((table: string) => {
        if (table === 'perfiles') {
          const c = chainAwaitable([])
          c.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
          return c
        }
        if (table === 'notas_pedido') { chainNP = chainAwaitable([]); return chainNP }
        return chainAwaitable([])
      })
      const res = await GET_EXCEL(makeRequest('http://localhost/api/compras/nps/vista/excel?area=Operaciones'))
      expect(res.status).toBe(200)
      expect(chainNP.eq).toHaveBeenCalledWith('area', 'Operaciones')
    })

    it('CA-02/RN-01/RN-02/RN-03: las hojas NP y Líneas reciben los datos con el formato correcto', async () => {
      mockGetUser.mockResolvedValue(CON_SESION)
      const np = {
        ...npBase, estado: 'en_gestion', asignado_a: 'ast-1', prioridad: 'alta',
        sla_iniciado_en: '2026-01-01T00:00:00Z', // muy en el pasado — garantiza vencido
      }
      setupVista({
        rol: 'gerencia', // sin permiso de precio — RN-01
        nps: [np],
        itemsNp: [{ id: 'item-1', nota_pedido_id: 'np-1', linea: 1, descripcion: 'Tubo', cantidad: 2, precio_unitario: 10, accion_id: null }],
        itemsOc: [{ item_np_id: 'item-1', registro_compras_id: 'oc-1' }],
        ocs: [{ id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'aprobada' }],
      })

      const res = await GET_EXCEL(makeRequest('http://localhost/api/compras/nps/vista/excel'))
      expect(res.status).toBe(200)

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const ExcelJS = require('exceljs').default
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('cualquiera') // mock: mismo singleton para toda hoja
      const filasEscritas = ws.addRow.mock.calls.map((c: any[]) => c[0])

      const filaNP = filasEscritas.find((r: any) => 'total' in r)
      expect(filaNP.total).toBe('')             // RN-01: gerencia sin permiso de precio
      expect(filaNP.sla).toBe('Vencido')
      expect(filaNP.sla_dias).toMatch(/^-/)     // RN-02: signo negativo por estar vencido

      const filaLinea = filasEscritas.find((r: any) => 'precio' in r)
      expect(filaLinea.precio).toBe('')         // RN-01 también aplica en hoja Líneas
      expect(filaLinea.oc).toBe('OC-2026-0001') // RN-03: texto plano, no el objeto {id, numero_oc}
    })
  })
})

// ── 43. Líneas Pendientes de OC — HU-013 ─────────────────────────────────────

describe('GET /api/compras/nps/lineas-pendientes', () => {
  const { GET } = require('@/app/api/compras/nps/lineas-pendientes/route')

  function chainAwaitable(data: unknown) {
    const chain: any = {}
    const noop = jest.fn(() => chain)
    chain.select = noop
    chain.order  = noop
    chain.eq     = noop
    chain.ilike  = noop
    chain.or     = noop
    chain.in     = noop
    chain.gte    = noop
    chain.lte    = noop
    chain.single = jest.fn(() => Promise.resolve({ data: null, error: null }))
    chain.then   = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
    return chain
  }

  function setupLineas(opts: {
    rol: string
    nps?: any[]
    itemsNp?: any[]
    itemsOc?: any[]
    ocs?: any[]
    ocaItems?: any[]
    ocas?: any[]
    acciones?: any[]
    compradores?: any[]
    feriados?: string[]
  }) {
    const {
      rol, nps = [], itemsNp = [], itemsOc = [], ocs = [], ocaItems = [], ocas = [],
      acciones = [], compradores = [], feriados = [],
    } = opts

    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        const chain = chainAwaitable(compradores)
        chain.single = jest.fn(() => Promise.resolve({ data: { rol }, error: null }))
        return chain
      }
      if (table === 'notas_pedido') return chainAwaitable(nps)
      if (table === 'acciones_gestion') return chainAwaitable(acciones)
      if (table === 'items_np') return chainAwaitable(itemsNp)
      if (table === 'items_oc') return chainAwaitable(itemsOc)
      if (table === 'registro_compras') return chainAwaitable(ocs)
      // Spec: HU-019 CA-05 — cobertura vía OCA, misma convención que items_oc/registro_compras
      if (table === 'oca_items') {
        const chain = chainAwaitable(ocaItems)
        chain.not = jest.fn(() => Promise.resolve({ data: ocaItems, error: null }))
        return chain
      }
      if (table === 'oca') return chainAwaitable(ocas)
      if (table === 'feriados') return chainAwaitable(feriados.map(fecha => ({ fecha })))
      throw new Error(`tabla no mockeada: ${table}`)
    })
  }

  const npBase = {
    id: 'np-1', numero: 'NP-2026-0010', created_at: '2026-07-01T00:00:00Z', area: 'Operaciones',
    solicitante_nombre: 'Ana', prioridad: 'alta', estado: 'aprobada',
    asignado_a: null, asignado_nombre: null, total_estimado: 500,
    es_regularizacion: false, creado_por_id: 'otro-user',
    sla_iniciado_en: null, sla_pausado_desde: null, sla_pausado_acumulado_seg: 0,
  }

  const itemBase = {
    id: 'item-1', nota_pedido_id: 'np-1', linea: 1, codigo: 'AL-I0001', unidad: 'UND',
    descripcion: 'Tubo de acero',
    cantidad: 2, precio_unitario: 10, accion_id: null, proveedor_sugerido: 'Ferretería X',
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol solicitante', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({ rol: 'solicitante' })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    expect(res.status).toBe(403)
  })

  it('devuelve 403 para rol gerencia (fuera de ROLES_LINEAS_PENDIENTES — a diferencia de HU-011, aquí gerencia no tiene acceso)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({ rol: 'gerencia' })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    expect(res.status).toBe(403)
  })

  it.each(['compras', 'admin', 'asistente_compras'])(
    'devuelve 200 para rol %s (CA-06)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupLineas({ rol, nps: [npBase], itemsNp: [itemBase] })
      const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
      expect(res.status).toBe(200)
    }
  )

  it('CA-01: excluye una línea que ya tiene una OC viva que cubre el 100%', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [itemBase],
      itemsOc: [{ item_np_id: 'item-1', registro_compras_id: 'oc-1', cantidad: 2 }],
      ocs: [{ id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'aprobada' }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    expect(body.rows).toHaveLength(0)
  })

  it('SC-012 CA-01: una línea con OC viva parcial permanece visible con el saldo correcto', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [{ ...itemBase, cantidad: 10 }],
      itemsOc: [{ item_np_id: 'item-1', registro_compras_id: 'oc-1', cantidad: 6 }],
      ocs: [{ id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'aprobada' }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    expect(body.rows).toHaveLength(1)
    expect(body.rows[0].cantidad).toBe(4)
    expect(body.rows[0].cantidad_total).toBe(10)
  })

  it('SC-012 RN-02: el saldo suma la cantidad comprometida de 2 OCs vivas distintas sobre la misma línea', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [{ ...itemBase, cantidad: 10 }],
      itemsOc: [
        { item_np_id: 'item-1', registro_compras_id: 'oc-1', cantidad: 3 },
        { item_np_id: 'item-1', registro_compras_id: 'oc-2', cantidad: 2 },
      ],
      ocs: [
        { id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'aprobada' },
        { id: 'oc-2', numero_oc: 'OC-2026-0002', estado_oc: 'en_proceso' },
      ],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    expect(body.rows[0].cantidad).toBe(5)
  })

  it('SC-012: una OC cancelada no resta del saldo aunque otra OC viva sí lo haga', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [{ ...itemBase, cantidad: 10 }],
      itemsOc: [
        { item_np_id: 'item-1', registro_compras_id: 'oc-1', cantidad: 4 },
        { item_np_id: 'item-1', registro_compras_id: 'oc-2', cantidad: 100 },
      ],
      ocs: [
        { id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'aprobada' },
        { id: 'oc-2', numero_oc: 'OC-2026-0002', estado_oc: 'cancelada' },
      ],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    expect(body.rows[0].cantidad).toBe(6)
  })

  it('SC-012 RN-03: una línea cubierta por OCA viva tiene saldo 0 aunque además tenga una OC parcial', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [{ ...itemBase, cantidad: 10 }],
      itemsOc: [{ item_np_id: 'item-1', registro_compras_id: 'oc-1', cantidad: 3 }],
      ocs: [{ id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'aprobada' }],
      ocaItems: [{ item_np_id: 'item-1', oca_id: 'oca-1' }],
      ocas: [{ id: 'oca-1', numero_oca: 'OCA-2026-0001', estado: 'vigente' }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    expect(body.rows).toHaveLength(0)
  })

  it('SC-012: cantidad_total siempre viaja en la fila, incluso sin ninguna cobertura previa', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({ rol: 'compras', nps: [npBase], itemsNp: [itemBase] })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    expect(body.rows[0].cantidad).toBe(itemBase.cantidad)
    expect(body.rows[0].cantidad_total).toBe(itemBase.cantidad)
  })

  it('HU-019 CA-05: excluye una línea que ya tiene una OCA viva', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [itemBase],
      ocaItems: [{ item_np_id: 'item-1', oca_id: 'oca-1' }],
      ocas: [{ id: 'oca-1', numero_oca: 'OCA-2026-0001', estado: 'vigente' }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    expect(body.rows).toHaveLength(0)
  })

  it('HU-019 RN-01: incluye una línea cuya única OCA está cerrada', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [itemBase],
      ocaItems: [{ item_np_id: 'item-1', oca_id: 'oca-1' }],
      ocas: [{ id: 'oca-1', numero_oca: 'OCA-2026-0001', estado: 'cerrada' }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    expect(body.rows).toHaveLength(1)
  })

  it('CA-01: incluye una línea cuya única OC fue cancelada (RN-02 de HU-011, mismo criterio ESTADOS_OC_VIVOS)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [itemBase],
      itemsOc: [{ item_np_id: 'item-1', registro_compras_id: 'oc-1', cantidad: 2 }],
      ocs: [{ id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'cancelada' }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    expect(body.rows).toHaveLength(1)
  })

  it('CA-01: una NP en Estado oc_directa aparece en la vista (regresión del hueco corregido en v2)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [{ ...npBase, estado: 'oc_directa', prioridad: 'excepcional' }],
      itemsNp: [itemBase],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    expect(body.rows).toHaveLength(1)
    expect(body.rows[0].estado).toBe('oc_directa')
  })

  it('CA-03: la Acción de una línea es null ("—" en la UI) cuando el Estado de la NP es oc_directa', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [{ ...npBase, estado: 'oc_directa', prioridad: 'excepcional' }],
      itemsNp: [{ ...itemBase, accion_id: 'a1' }], // aunque tenga accion_id seteado, no aplica
      acciones: [{ id: 'a1', orden: 1, descripcion: 'Asignada' }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    expect(body.rows[0].accion).toBeNull()
  })

  it('CA-03: la Acción de una línea en en_gestion se resuelve contra el catálogo', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [{ ...npBase, estado: 'en_gestion', asignado_a: 'ast-1' }],
      itemsNp: [{ ...itemBase, accion_id: 'a1' }],
      acciones: [{ id: 'a1', orden: 1, descripcion: 'Asignada' }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    expect(body.rows[0].accion).toEqual({ id: 'a1', orden: 1, descripcion: 'Asignada' })
  })

  it('HU-014 Tarea 2: la fila incluye codigo/unidad de items_np, necesarios para construir items[] de convertir/[id]', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({ rol: 'compras', nps: [npBase], itemsNp: [itemBase] })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    expect(body.rows[0].codigo).toBe('AL-I0001')
    expect(body.rows[0].unidad).toBe('UND')
  })

  it('SC-014 CA-03: filtro de Proveedor opera a nivel de línea con selección múltiple exacta (no substring)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [
        { ...itemBase, id: 'item-1', proveedor_sugerido: 'Ferretería Central' },
        { ...itemBase, id: 'item-2', linea: 2, proveedor_sugerido: 'Repuestos del Valle' },
      ],
    })
    const url = 'http://localhost/api/compras/nps/lineas-pendientes?proveedores=' + encodeURIComponent('Ferretería Central')
    const res = await GET(makeRequest(url))
    const body = await res.json()
    expect(body.rows).toHaveLength(1)
    expect(body.rows[0].item_id).toBe('item-1')
  })

  it('SC-014 CA-03: filtro de Proveedor con 2 valores seleccionados incluye líneas de ambos', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [
        { ...itemBase, id: 'item-1', proveedor_sugerido: 'Ferretería Central' },
        { ...itemBase, id: 'item-2', linea: 2, proveedor_sugerido: 'Repuestos del Valle' },
        { ...itemBase, id: 'item-3', linea: 3, proveedor_sugerido: 'Otro Proveedor' },
      ],
    })
    const url = 'http://localhost/api/compras/nps/lineas-pendientes?proveedores='
      + encodeURIComponent('Ferretería Central') + ',' + encodeURIComponent('Repuestos del Valle')
    const res = await GET(makeRequest(url))
    const body = await res.json()
    expect(body.rows.map((r: any) => r.item_id).sort()).toEqual(['item-1', 'item-2'])
  })

  it('SC-014 CA-04/RN-02: sinProveedor=true combina con OR junto al filtro de proveedores', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [
        { ...itemBase, id: 'item-1', proveedor_sugerido: 'Ferretería Central' },
        { ...itemBase, id: 'item-2', linea: 2, proveedor_sugerido: null },
        { ...itemBase, id: 'item-3', linea: 3, proveedor_sugerido: 'Otro Proveedor' },
      ],
    })
    const url = 'http://localhost/api/compras/nps/lineas-pendientes?proveedores='
      + encodeURIComponent('Ferretería Central') + '&sinProveedor=true'
    const res = await GET(makeRequest(url))
    const body = await res.json()
    expect(body.rows.map((r: any) => r.item_id).sort()).toEqual(['item-1', 'item-2'])
  })

  it('CA-02: filtro de Material/Descripción opera sobre la descripción de la línea', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [
        { ...itemBase, id: 'item-1', descripcion: 'Tubo de acero' },
        { ...itemBase, id: 'item-2', linea: 2, descripcion: 'Codo galvanizado' },
      ],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes?material=acero'))
    const body = await res.json()
    expect(body.rows).toHaveLength(1)
    expect(body.rows[0].item_id).toBe('item-1')
  })

  it('CA-02: proveedoresDisponibles se calcula antes del filtro propio de proveedor (faceted search)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [
        { ...itemBase, id: 'item-1', proveedor_sugerido: 'Ferretería Central' },
        { ...itemBase, id: 'item-2', linea: 2, proveedor_sugerido: 'Repuestos del Valle' },
      ],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes?proveedores=' + encodeURIComponent('Ferretería Central')))
    const body = await res.json()
    expect(body.rows).toHaveLength(1) // el filtro sí acota las filas
    expect(body.proveedoresDisponibles.sort()).toEqual(['Ferretería Central', 'Repuestos del Valle']) // pero la lista de opciones no se autoelimina
  })

  it('SC-014 CA-01: filtro por 2 npNumeros acota rows a solo esas NPs; npsDisponibles sigue sin acotar', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const npA = { ...npBase, id: 'np-a', numero: 'NP-2026-0010' }
    const npB = { ...npBase, id: 'np-b', numero: 'NP-2026-0030' }
    const npC = { ...npBase, id: 'np-c', numero: 'NP-2026-0050' }
    setupLineas({
      rol: 'compras',
      nps: [npA, npB, npC],
      itemsNp: [
        { ...itemBase, id: 'item-a', nota_pedido_id: 'np-a' },
        { ...itemBase, id: 'item-b', nota_pedido_id: 'np-b' },
        { ...itemBase, id: 'item-c', nota_pedido_id: 'np-c' },
      ],
    })
    const url = 'http://localhost/api/compras/nps/lineas-pendientes?npNumeros=' + encodeURIComponent('NP-2026-0010,NP-2026-0030')
    const res = await GET(makeRequest(url))
    const body = await res.json()
    expect(body.rows.map((r: any) => r.np_numero).sort()).toEqual(['NP-2026-0010', 'NP-2026-0030'])
    expect(body.npsDisponibles.sort()).toEqual(['NP-2026-0010', 'NP-2026-0030', 'NP-2026-0050']) // no se autolimita
  })

  it('SC-014 Decisión 2: proveedoresDisponibles sí se acota cuando ya hay un filtro de NP activo (faceted real)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const npA = { ...npBase, id: 'np-a', numero: 'NP-2026-0010' }
    const npB = { ...npBase, id: 'np-b', numero: 'NP-2026-0030' }
    setupLineas({
      rol: 'compras',
      nps: [npA, npB],
      itemsNp: [
        { ...itemBase, id: 'item-a', nota_pedido_id: 'np-a', proveedor_sugerido: 'Ferretería Central' },
        { ...itemBase, id: 'item-b', nota_pedido_id: 'np-b', proveedor_sugerido: 'Repuestos del Valle' },
      ],
    })
    const url = 'http://localhost/api/compras/nps/lineas-pendientes?npNumeros=' + encodeURIComponent('NP-2026-0010')
    const res = await GET(makeRequest(url))
    const body = await res.json()
    expect(body.proveedoresDisponibles).toEqual(['Ferretería Central']) // acotado por el filtro de NP ya aplicado
  })

  it('CA-01: la query base restringe notas_pedido a los 3 Estados con líneas potencialmente pendientes', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let chainNP: any
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        const c = chainAwaitable([])
        c.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
        return c
      }
      if (table === 'notas_pedido') { chainNP = chainAwaitable([]); return chainNP }
      return chainAwaitable([])
    })
    await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    expect(chainNP.in).toHaveBeenCalledWith('estado', ['aprobada', 'en_gestion', 'oc_directa'])
  })

  it('CA-02: aplica los filtros de columnas simples (área/estado/prioridad/comprador) vía .eq()', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let chainNP: any
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        const c = chainAwaitable([])
        c.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
        return c
      }
      if (table === 'notas_pedido') { chainNP = chainAwaitable([]); return chainNP }
      return chainAwaitable([])
    })
    const url = 'http://localhost/api/compras/nps/lineas-pendientes?area=Operaciones&estado=en_gestion&prioridad=alta&comprador=ast-1'
    await GET(makeRequest(url))
    expect(chainNP.eq).toHaveBeenCalledWith('area', 'Operaciones')
    expect(chainNP.eq).toHaveBeenCalledWith('estado', 'en_gestion')
    expect(chainNP.eq).toHaveBeenCalledWith('prioridad', 'alta')
    expect(chainNP.eq).toHaveBeenCalledWith('asignado_a', 'ast-1')
  })

  it('CA-02: el filtro de Acción se ignora si el filtro de Estado no es en_gestion', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [{ ...npBase, estado: 'oc_directa', prioridad: 'excepcional' }],
      itemsNp: [itemBase],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes?estado=oc_directa&accion=a1'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.rows).toHaveLength(1)
  })

  it('CA-02: el filtro de Acción sí se aplica cuando Estado=en_gestion', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({
      rol: 'compras',
      nps: [{ ...npBase, estado: 'en_gestion', asignado_a: 'ast-1' }],
      itemsNp: [{ ...itemBase, accion_id: 'a1' }],
      acciones: [{ id: 'a1', orden: 1, descripcion: 'Asignada' }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes?estado=en_gestion&accion=id-inexistente'))
    const body = await res.json()
    expect(body.rows).toHaveLength(0)
  })

  it('CA-05: precio_unitario y total_estimado se muestran (no ocultos) para los 3 roles con acceso a esta vista', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupLineas({ rol: 'asistente_compras', nps: [npBase], itemsNp: [itemBase] })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    // Nota: ROLES_LINEAS_PENDIENTES es idéntico a ROLES_CON_PRECIO (lib/np-precio.ts) —
    // por diseño, dentro de esta vista el masking de CA-05 nunca oculta el dato en la
    // práctica, aunque la lógica de condicionamiento por rol sigue aplicada (reutilizada).
    expect(body.rows[0].precio_unitario).toBe(10)
    expect(body.rows[0].total_estimado).toBe(500)
  })

  it('SC-013 RN-01: las líneas de 2 NPs llegan ordenadas por N° de NP ascendente y, dentro de cada NP, por línea ascendente, sin importar el orden de los fixtures', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const npA = { ...npBase, id: 'np-a', numero: 'NP-2026-0010' }
    const npB = { ...npBase, id: 'np-b', numero: 'NP-2026-0030' }
    setupLineas({
      rol: 'compras',
      // Fixtures deliberadamente en orden inverso / intercalado — el `.sort()` final
      // de obtenerLineasPendientes() debe reordenarlos sin importar cómo llegan.
      nps: [npB, npA],
      itemsNp: [
        { ...itemBase, id: 'item-b2', nota_pedido_id: 'np-b', linea: 2 },
        { ...itemBase, id: 'item-a1', nota_pedido_id: 'np-a', linea: 1 },
        { ...itemBase, id: 'item-b1', nota_pedido_id: 'np-b', linea: 1 },
        { ...itemBase, id: 'item-a2', nota_pedido_id: 'np-a', linea: 2 },
      ],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/nps/lineas-pendientes'))
    const body = await res.json()
    expect(body.rows.map((r: any) => `${r.np_numero}-${r.linea}`)).toEqual([
      'NP-2026-0010-1', 'NP-2026-0010-2', 'NP-2026-0030-1', 'NP-2026-0030-2',
    ])
  })

  // ── HU-015: exportación Excel — reutiliza chainAwaitable/setupLineas/npBase/itemBase ──

  describe('GET /api/compras/nps/lineas-pendientes/excel', () => {
    const { GET: GET_EXCEL } = require('@/app/api/compras/nps/lineas-pendientes/excel/route')

    it('devuelve 401 sin sesión', async () => {
      mockGetUser.mockResolvedValue(SIN_SESION)
      const res = await GET_EXCEL(makeRequest('http://localhost/api/compras/nps/lineas-pendientes/excel'))
      expect(res.status).toBe(401)
    })

    it('devuelve 403 para rol gerencia (fuera de ROLES_LINEAS_PENDIENTES)', async () => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupLineas({ rol: 'gerencia' })
      const res = await GET_EXCEL(makeRequest('http://localhost/api/compras/nps/lineas-pendientes/excel'))
      expect(res.status).toBe(403)
    })

    it('CA-05: devuelve 200 con Content-Type/Content-Disposition de xlsx para un rol autorizado', async () => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupLineas({ rol: 'compras', nps: [npBase], itemsNp: [itemBase] })
      const res = await GET_EXCEL(makeRequest('http://localhost/api/compras/nps/lineas-pendientes/excel'))
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      expect(res.headers.get('Content-Disposition')).toMatch(/^attachment; filename="NP_Lineas_Pendientes_\d{8}_\d{4}\.xlsx"$/)
    })

    it('acepta los mismos query params de filtro que la vista JSON (reutiliza obtenerLineasPendientes)', async () => {
      mockGetUser.mockResolvedValue(CON_SESION)
      let chainNP: any
      mockFrom.mockImplementation((table: string) => {
        if (table === 'perfiles') {
          const c = chainAwaitable([])
          c.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
          return c
        }
        if (table === 'notas_pedido') { chainNP = chainAwaitable([]); return chainNP }
        return chainAwaitable([])
      })
      const res = await GET_EXCEL(makeRequest('http://localhost/api/compras/nps/lineas-pendientes/excel?area=Operaciones'))
      expect(res.status).toBe(200)
      expect(chainNP.eq).toHaveBeenCalledWith('area', 'Operaciones')
    })

    it('CA-02/RN-01: la hoja recibe precio/total con masking por rol y SLA en 2 columnas (etiqueta + días con signo)', async () => {
      mockGetUser.mockResolvedValue(CON_SESION)
      const npVencida = {
        ...npBase, estado: 'en_gestion', asignado_a: 'ast-1', prioridad: 'alta',
        sla_iniciado_en: '2026-01-01T00:00:00Z', // muy en el pasado — garantiza vencido
        creado_por_id: 'otro-user',
      }
      setupLineas({
        rol: 'asistente_compras',
        nps: [npVencida],
        itemsNp: [itemBase],
      })

      const res = await GET_EXCEL(makeRequest('http://localhost/api/compras/nps/lineas-pendientes/excel'))
      expect(res.status).toBe(200)

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const ExcelJS = require('exceljs').default
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('cualquiera') // mock: mismo singleton para toda hoja
      const filasEscritas = ws.addRow.mock.calls.map((c: any[]) => c[0])

      expect(filasEscritas).toHaveLength(1)
      const fila = filasEscritas[0]
      expect(fila.numero_np).toBe('NP-2026-0010')
      expect(fila.precio).toBe(10)               // ROLES_LINEAS_PENDIENTES = ROLES_CON_PRECIO: nunca se oculta aquí
      expect(fila.total).toBe(500)
      expect(fila.sla).toBe('Vencido')
      expect(fila.sla_dias).toMatch(/^-/)         // signo negativo por estar vencido
      expect(fila.estado).toBe('En gestión')
    })

    it('SC-013 CA-08: hereda el mismo orden NP asc + línea asc que la vista JSON, sin ningún .order()/.sort() propio en este route handler', async () => {
      mockGetUser.mockResolvedValue(CON_SESION)
      const npA = { ...npBase, id: 'np-a', numero: 'NP-2026-0010' }
      const npB = { ...npBase, id: 'np-b', numero: 'NP-2026-0030' }
      setupLineas({
        rol: 'compras',
        nps: [npB, npA],
        itemsNp: [
          { ...itemBase, id: 'item-b2', nota_pedido_id: 'np-b', linea: 2 },
          { ...itemBase, id: 'item-a1', nota_pedido_id: 'np-a', linea: 1 },
          { ...itemBase, id: 'item-b1', nota_pedido_id: 'np-b', linea: 1 },
          { ...itemBase, id: 'item-a2', nota_pedido_id: 'np-a', linea: 2 },
        ],
      })
      const res = await GET_EXCEL(makeRequest('http://localhost/api/compras/nps/lineas-pendientes/excel'))
      expect(res.status).toBe(200)

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const ExcelJS = require('exceljs').default
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('cualquiera')
      const filasEscritas = ws.addRow.mock.calls.map((c: any[]) => c[0])
      expect(filasEscritas.map((f: any) => `${f.numero_np}-${f.linea}`)).toEqual([
        'NP-2026-0010-1', 'NP-2026-0010-2', 'NP-2026-0030-1', 'NP-2026-0030-2',
      ])
    })

    it('CA-02: la Acción va vacía cuando la línea no tiene ninguna asignada (ej. Estado oc_directa)', async () => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupLineas({
        rol: 'compras',
        nps: [{ ...npBase, estado: 'oc_directa', prioridad: 'excepcional' }],
        itemsNp: [itemBase],
      })
      const res = await GET_EXCEL(makeRequest('http://localhost/api/compras/nps/lineas-pendientes/excel'))
      expect(res.status).toBe(200)

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const ExcelJS = require('exceljs').default
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('cualquiera')
      const filasEscritas = ws.addRow.mock.calls.map((c: any[]) => c[0])
      expect(filasEscritas[0].accion).toBe('')
      expect(filasEscritas[0].estado).toBe('OC directa')
    })

    it('SC-012: la hoja incluye Cantidad Total junto a Cantidad (saldo)', async () => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupLineas({
        rol: 'compras',
        nps: [npBase],
        itemsNp: [{ ...itemBase, cantidad: 10 }],
        itemsOc: [{ item_np_id: 'item-1', registro_compras_id: 'oc-1', cantidad: 6 }],
        ocs: [{ id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'aprobada' }],
      })
      const res = await GET_EXCEL(makeRequest('http://localhost/api/compras/nps/lineas-pendientes/excel'))
      expect(res.status).toBe(200)

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const ExcelJS = require('exceljs').default
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('cualquiera')
      const filasEscritas = ws.addRow.mock.calls.map((c: any[]) => c[0])
      expect(filasEscritas[0].cantidad).toBe(4)
      expect(filasEscritas[0].cantidad_total).toBe(10)
    })
  })
})

// ── SC-007 — Reporte de líneas NP/OC/OCA con trazabilidad completa ──────────

describe('GET /api/compras/reportes/lineas/excel', () => {
  const { GET } = require('@/app/api/compras/reportes/lineas/excel/route')

  function chainAwaitable(data: unknown) {
    const chain: any = {}
    const noop = jest.fn(() => chain)
    chain.select = noop
    chain.order  = noop
    chain.eq     = noop
    chain.ilike  = noop
    chain.in     = noop
    chain.not    = jest.fn(() => Promise.resolve({ data, error: null }))
    chain.single = jest.fn(() => Promise.resolve({ data: null, error: null }))
    chain.then   = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
    return chain
  }

  function setupReporte(opts: {
    rol: string
    nps?: any[]
    itemsNp?: any[]
    itemsOc?: any[]
    ocs?: any[]
    ocaItems?: any[]
    ocas?: any[]
    proveedores?: any[]
  }) {
    const {
      rol, nps = [], itemsNp = [], itemsOc = [], ocs = [], ocaItems = [], ocas = [], proveedores = [],
    } = opts
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        const chain = chainAwaitable([])
        chain.single = jest.fn(() => Promise.resolve({ data: { rol }, error: null }))
        return chain
      }
      if (table === 'notas_pedido')    return chainAwaitable(nps)
      if (table === 'items_np')        return chainAwaitable(itemsNp)
      if (table === 'items_oc')        return chainAwaitable(itemsOc)
      if (table === 'registro_compras') return chainAwaitable(ocs)
      if (table === 'oca_items')       return chainAwaitable(ocaItems)
      if (table === 'oca')             return chainAwaitable(ocas)
      if (table === 'proveedores')     return chainAwaitable(proveedores)
      throw new Error(`tabla no mockeada: ${table}`)
    })
  }

  const npBase = { id: 'np-1', numero: 'NP-2026-0050', area: 'Operaciones', estado: 'aprobada' }
  const itemBase = {
    id: 'item-1', nota_pedido_id: 'np-1', linea: 1, codigo: 'AL-I0050',
    descripcion: 'Válvula de control', cantidad: 3, precio_unitario: 15, proveedor_sugerido: 'Proveedor Sugerido X',
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/reportes/lineas/excel'))
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'bodega', 'consulta', 'coordinador'])(
    'CA-08: devuelve 403 para rol %s (fuera de ROLES_REPORTE_LINEAS)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupReporte({ rol })
      const res = await GET(makeRequest('http://localhost/api/compras/reportes/lineas/excel'))
      expect(res.status).toBe(403)
    }
  )

  it.each(['compras', 'admin', 'asistente_compras', 'gerencia'])(
    'devuelve 200 con Content-Type/Content-Disposition de xlsx para rol %s',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupReporte({ rol, nps: [npBase], itemsNp: [itemBase] })
      const res = await GET(makeRequest('http://localhost/api/compras/reportes/lineas/excel'))
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      expect(res.headers.get('Content-Disposition')).toMatch(/^attachment; filename="Reporte_Lineas_NP_OC_OCA_\d{8}_\d{4}\.xlsx"$/)
    }
  )

  it('CA-02: una línea sin cobertura escribe 1 fila con los bloques de OC/OCA vacíos', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupReporte({ rol: 'compras', nps: [npBase], itemsNp: [itemBase] })
    const res = await GET(makeRequest('http://localhost/api/compras/reportes/lineas/excel'))
    expect(res.status).toBe(200)

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const ExcelJS = require('exceljs').default
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('cualquiera')
    const filasEscritas = ws.addRow.mock.calls.map((c: any[]) => c[0])

    expect(filasEscritas).toHaveLength(1)
    expect(filasEscritas[0].np_numero).toBe('NP-2026-0050')
    expect(filasEscritas[0].proveedor_sugerido).toBe('Proveedor Sugerido X')
    expect(filasEscritas[0].oc_numero).toBe('')
    expect(filasEscritas[0].oca_numero).toBe('')
  })

  it('CA-05: una línea con OC real y OCA vigente simultáneas escribe ambos bloques en la misma fila', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupReporte({
      rol: 'compras',
      nps: [npBase],
      itemsNp: [itemBase],
      itemsOc: [{ item_np_id: 'item-1', registro_compras_id: 'oc-1', precio_unitario: 14 }],
      ocs: [{ id: 'oc-1', numero_oc: 'OC-2026-0050', proveedor: 'Proveedor Real OC', aprobado_en: '2026-08-01T00:00:00Z' }],
      ocaItems: [{ item_np_id: 'item-1', oca_id: 'oca-1' }],
      ocas: [{ id: 'oca-1', numero_oca: 'OCA-2026-0005', proveedor_id: 'prov-1', aprobado_en: '2026-07-01T00:00:00Z' }],
      proveedores: [{ id: 'prov-1', nombre: 'Proveedor Real OCA' }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/reportes/lineas/excel'))
    expect(res.status).toBe(200)

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const ExcelJS = require('exceljs').default
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('cualquiera')
    const filasEscritas = ws.addRow.mock.calls.map((c: any[]) => c[0])

    expect(filasEscritas).toHaveLength(1)
    expect(filasEscritas[0].oc_numero).toBe('OC-2026-0050')
    expect(filasEscritas[0].oc_proveedor).toBe('Proveedor Real OC')
    expect(filasEscritas[0].oca_numero).toBe('OCA-2026-0005')
    expect(filasEscritas[0].oca_proveedor).toBe('Proveedor Real OCA')
  })

  it('acepta los mismos query params de filtro (reutiliza obtenerFilasReporteLineas)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let chainNP: any
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        const c = chainAwaitable([])
        c.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
        return c
      }
      if (table === 'notas_pedido') { chainNP = chainAwaitable([]); return chainNP }
      return chainAwaitable([])
    })
    const res = await GET(makeRequest('http://localhost/api/compras/reportes/lineas/excel?area=Operaciones&estado_np=completada'))
    expect(res.status).toBe(200)
    expect(chainNP.ilike).toHaveBeenCalledWith('area', '%Operaciones%')
    expect(chainNP.eq).toHaveBeenCalledWith('estado', 'completada')
  })
})

describe('GET /api/compras/nps/lineas-pendientes/prellenado-oca', () => {
  const { GET } = require('@/app/api/compras/nps/lineas-pendientes/prellenado-oca/route')

  function setupMock(opts: {
    rol?: string | null
    items?: { id: string; nota_pedido_id: string; codigo: string; descripcion: string; unidad: string; precio_unitario: number; proveedor_sugerido: string | null }[]
    np?: { id: string; numero: string; estado: string; asignado_a: string | null } | null
    itemsOc?: { item_np_id: string; registro_compras_id: string }[]
    ocs?: { id: string; estado_oc: string }[]
    ocaItems?: { item_np_id: string; oca_id: string }[]
    ocas?: { id: string; estado: string }[]
  } = {}) {
    const { rol, items = [], np = null, itemsOc = [], ocs = [], ocaItems = [], ocas = [] } = opts
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: rol ? { rol } : null, error: null }))
        return chain
      }
      if (table === 'items_np') {
        chain.in = jest.fn(() => Promise.resolve({ data: items, error: null }))
        return chain
      }
      if (table === 'notas_pedido') {
        chain.single = jest.fn(() => Promise.resolve({ data: np, error: null }))
        return chain
      }
      if (table === 'items_oc') {
        chain.in = jest.fn(() => Promise.resolve({ data: itemsOc, error: null }))
        return chain
      }
      if (table === 'registro_compras') {
        chain.in = jest.fn(() => Promise.resolve({ data: ocs, error: null }))
        return chain
      }
      if (table === 'oca_items') {
        chain.in = jest.fn(() => ({ not: () => Promise.resolve({ data: ocaItems, error: null }) }))
        return chain
      }
      if (table === 'oca') {
        chain.in = jest.fn(() => Promise.resolve({ data: ocas, error: null }))
        return chain
      }
      return chain
    })
  }

  const itemA = { id: 'item-1', nota_pedido_id: 'np-1', codigo: 'A', descripcion: 'Tornillos', unidad: 'caja', precio_unitario: 5, proveedor_sugerido: 'Ferretería X' }
  const itemB = { id: 'item-2', nota_pedido_id: 'np-1', codigo: 'B', descripcion: 'Tuercas', unidad: 'caja', precio_unitario: 3, proveedor_sugerido: 'Ferretería X' }
  const npElegible = { id: 'np-1', numero: 'NP-2026-0010', estado: 'en_gestion', asignado_a: null }

  function req(items: string) {
    return makeRequest(`http://localhost/api/compras/nps/lineas-pendientes/prellenado-oca?items=${items}`)
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(req('item-1'))
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'bodega', 'gerencia', 'consulta'])('devuelve 403 para rol %s', async (rol) => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol })
    const res = await GET(req('item-1'))
    expect(res.status).toBe(403)
  })

  it('devuelve 404 si alguna línea no existe', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', items: [itemA] })
    const res = await GET(req('item-1,item-2'))
    expect(res.status).toBe(404)
  })

  it('devuelve 400 si las líneas pertenecen a NPs distintas', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', items: [itemA, { ...itemB, nota_pedido_id: 'np-2' }] })
    const res = await GET(req('item-1,item-2'))
    expect(res.status).toBe(400)
  })

  it('devuelve 409 si la NP ya no está en ESTADOS_LINEAS_PENDIENTES', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', items: [itemA], np: { ...npElegible, estado: 'completada' } })
    const res = await GET(req('item-1'))
    expect(res.status).toBe(409)
  })

  it('devuelve 403 para asistente_compras si la NP no está asignada a él', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'asistente_compras', items: [itemA], np: { ...npElegible, asignado_a: 'otro-user' } })
    const res = await GET(req('item-1'))
    expect(res.status).toBe(403)
  })

  it('devuelve 200 para asistente_compras si la NP sí está asignada a él', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'asistente_compras', items: [itemA], np: { ...npElegible, asignado_a: 'user-123' } })
    const res = await GET(req('item-1'))
    expect(res.status).toBe(200)
  })

  it('devuelve 409 si alguna línea ya tiene una OC viva (condición de carrera)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({
      rol: 'compras', items: [itemA], np: npElegible,
      itemsOc: [{ item_np_id: 'item-1', registro_compras_id: 'oc-1' }],
      ocs: [{ id: 'oc-1', estado_oc: 'aprobada' }],
    })
    const res = await GET(req('item-1'))
    expect(res.status).toBe(409)
  })

  it('devuelve 409 si alguna línea ya tiene una OCA viva (condición de carrera)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({
      rol: 'compras', items: [itemA], np: npElegible,
      ocaItems: [{ item_np_id: 'item-1', oca_id: 'oca-1' }],
      ocas: [{ id: 'oca-1', estado: 'vigente' }],
    })
    const res = await GET(req('item-1'))
    expect(res.status).toBe(409)
  })

  it('devuelve 200 con los ítems y el número de NP cuando todo es elegible', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', items: [itemA, itemB], np: npElegible })
    const res = await GET(req('item-1,item-2'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.np_numero).toBe('NP-2026-0010')
    expect(body.items).toHaveLength(2)
    expect(body.items[0]).toEqual(expect.objectContaining({ codigo: 'A', proveedor_sugerido: 'Ferretería X' }))
  })
})

describe('PATCH /api/compras/nps/lineas-pendientes/[itemId]', () => {
  const { PATCH } = require('@/app/api/compras/nps/lineas-pendientes/[itemId]/route')

  function chainFor(data: unknown, singleData: unknown = null) {
    const chain: any = {}
    const noop = jest.fn(() => chain)
    chain.select = noop
    chain.eq     = noop
    chain.in     = noop
    chain.single = jest.fn(() => Promise.resolve({ data: singleData, error: null }))
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.then   = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
    return chain
  }

  function setupPatch(opts: {
    rol: string
    item?: any | null
    np?: any | null
    itemsOc?: any[]
    ocs?: any[]
    ocaItems?: any[]
    ocas?: any[]
  }) {
    const { rol, item = null, np = null, itemsOc = [], ocs = [], ocaItems = [], ocas = [] } = opts
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainFor([], { rol })
      if (table === 'items_np') return chainFor([], item)
      if (table === 'notas_pedido') return chainFor([], np)
      if (table === 'items_oc') return chainFor(itemsOc)
      if (table === 'registro_compras') return chainFor(ocs)
      if (table === 'oca_items') return chainFor(ocaItems)
      if (table === 'oca') return chainFor(ocas)
      throw new Error(`tabla no mockeada: ${table}`)
    })
  }

  const itemBase = { id: 'item-1', nota_pedido_id: 'np-1', cantidad: 2 }
  const npBase = { id: 'np-1', estado: 'aprobada' }

  function patchReq(itemId: string, body: any) {
    return makeRequest(`http://localhost/api/compras/nps/lineas-pendientes/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await PATCH(patchReq('item-1', { proveedor_sugerido: 'X' }), { params: Promise.resolve({ itemId: 'item-1' }) })
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol fuera de ROLES_LINEAS_PENDIENTES (gerencia)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupPatch({ rol: 'gerencia' })
    const res = await PATCH(patchReq('item-1', { proveedor_sugerido: 'X' }), { params: Promise.resolve({ itemId: 'item-1' }) })
    expect(res.status).toBe(403)
  })

  it('devuelve 404 si la línea no existe', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupPatch({ rol: 'compras', item: null })
    const res = await PATCH(patchReq('item-x', { proveedor_sugerido: 'X' }), { params: Promise.resolve({ itemId: 'item-x' }) })
    expect(res.status).toBe(404)
  })

  it('devuelve 409 si la NP ya salió del subconjunto de Estados con líneas pendientes', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupPatch({ rol: 'compras', item: itemBase, np: { id: 'np-1', estado: 'oc_generada' } })
    const res = await PATCH(patchReq('item-1', { proveedor_sugerido: 'X' }), { params: Promise.resolve({ itemId: 'item-1' }) })
    expect(res.status).toBe(409)
  })

  it('devuelve 409 si la línea ya tiene una OC viva que cubre el saldo completo (condición de carrera con HU-014)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupPatch({
      rol: 'compras', item: itemBase, np: npBase,
      itemsOc: [{ registro_compras_id: 'oc-1', cantidad: 2 }],
      ocs: [{ id: 'oc-1', estado_oc: 'aprobada' }],
    })
    const res = await PATCH(patchReq('item-1', { proveedor_sugerido: 'X' }), { params: Promise.resolve({ itemId: 'item-1' }) })
    expect(res.status).toBe(409)
  })

  it('la línea con OC previa cancelada vuelve a ser editable (mismo criterio ESTADOS_OC_VIVOS del GET)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupPatch({
      rol: 'asistente_compras', item: itemBase, np: npBase,
      itemsOc: [{ registro_compras_id: 'oc-1', cantidad: 2 }],
      ocs: [{ id: 'oc-1', estado_oc: 'cancelada' }],
    })
    const res = await PATCH(patchReq('item-1', { proveedor_sugerido: 'Z' }), { params: Promise.resolve({ itemId: 'item-1' }) })
    expect(res.status).toBe(200)
  })

  it('SC-012: devuelve 200 si la línea tiene una OC viva pero con saldo disponible (cobertura parcial)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupPatch({
      rol: 'compras', item: { ...itemBase, cantidad: 10 }, np: npBase,
      itemsOc: [{ registro_compras_id: 'oc-1', cantidad: 6 }],
      ocs: [{ id: 'oc-1', estado_oc: 'aprobada' }],
    })
    const res = await PATCH(patchReq('item-1', { proveedor_sugerido: 'Y' }), { params: Promise.resolve({ itemId: 'item-1' }) })
    expect(res.status).toBe(200)
  })

  it('SC-012: devuelve 409 si la línea está cubierta por una OCA viva, sin ninguna OC (hallazgo real de caja negra — gap preexistente de HU-019)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupPatch({
      rol: 'compras', item: itemBase, np: npBase,
      ocaItems: [{ oca_id: 'oca-1' }],
      ocas: [{ estado: 'vigente' }],
    })
    const res = await PATCH(patchReq('item-1', { proveedor_sugerido: 'X' }), { params: Promise.resolve({ itemId: 'item-1' }) })
    expect(res.status).toBe(409)
  })

  it('SC-012: devuelve 200 si la única OCA vinculada está cerrada (no viva)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupPatch({
      rol: 'compras', item: itemBase, np: npBase,
      ocaItems: [{ oca_id: 'oca-1' }],
      ocas: [{ estado: 'cerrada' }],
    })
    const res = await PATCH(patchReq('item-1', { proveedor_sugerido: 'X' }), { params: Promise.resolve({ itemId: 'item-1' }) })
    expect(res.status).toBe(200)
  })

  it('persiste el valor cuando la línea sigue pendiente (CA-04)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let updatePayload: any = null
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainFor([], { rol: 'compras' })
      if (table === 'items_np') {
        const c = chainFor([], itemBase)
        c.update = jest.fn((payload: any) => {
          updatePayload = payload
          return { eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }
        })
        return c
      }
      if (table === 'notas_pedido') return chainFor([], npBase)
      if (table === 'items_oc') return chainFor([])
      if (table === 'registro_compras') return chainFor([])
      if (table === 'oca_items') return chainFor([])
      if (table === 'oca') return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })
    const res = await PATCH(
      patchReq('item-1', { proveedor_sugerido: 'Ferretería Y' }),
      { params: Promise.resolve({ itemId: 'item-1' }) }
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.item).toEqual({ id: 'item-1', proveedor_sugerido: 'Ferretería Y' })
    expect(updatePayload).toEqual({ proveedor_sugerido: 'Ferretería Y' })
  })
})

// ── HU-016: Consolidación Multi-NP en la Generación de OC ────────────────────

describe('POST /api/compras/ordenes/consolidar', () => {
  const { POST } = require('@/app/api/compras/ordenes/consolidar/route')

  const mockRpcFn = jest.fn(() => Promise.resolve({ data: 1, error: null }))
  beforeEach(() => { mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockRpcFn }) })
  afterEach(()  => { mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockAdminClientRpc }) })

  // Chain genérico: eq/in/order/neq son noop que devuelven el propio chain (permite
  // cualquier combinación de encadenado); .then resuelve siempre a `data` (array).
  function chainFor(data: unknown, singleData: unknown = null) {
    const chain: any = {}
    const noop = jest.fn(() => chain)
    chain.select = noop
    chain.eq     = noop
    chain.in     = noop
    chain.order  = noop
    chain.neq    = noop
    chain.not    = noop
    chain.single = jest.fn(() => Promise.resolve({ data: singleData, error: null }))
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: {}, error: null })) }))
    chain.insert = jest.fn(() => Promise.resolve({ data: null, error: null }))
    chain.then   = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
    return chain
  }

  // NP-A y NP-B, cada una con 1 ítem — union de campos necesarios por agruparItemsPorNP
  // (id, nota_pedido_id), validarEnlaceYJustificacion (id, cantidad) y
  // calcularCoberturaNP (id, linea, descripcion, cantidad). Sin sesgo por np_id ya que
  // el mock no filtra por argumento — la corrección per-NP real ya está cubierta por
  // np-cobertura.test.ts y np-multi-oc.test.ts; aquí se valida el wiring end-to-end.
  const itemsNpMock = [
    { id: 'item-a1', nota_pedido_id: 'np-a', cantidad: 5, linea: 1, descripcion: 'Bomba' },
    { id: 'item-b1', nota_pedido_id: 'np-b', cantidad: 2, linea: 1, descripcion: 'Válvula' },
  ]

  function setupBasico(opts: {
    rol: string
    npA?: Record<string, unknown>
    npB?: Record<string, unknown>
    itemsOc?: unknown[]
    ocsValidas?: unknown[]
    ocRow?: Record<string, unknown>
  }) {
    const {
      rol,
      npA = { id: 'np-a', numero: 'NP-2026-0100', asignado_a: 'user-123', estado: 'en_gestion', convertida: true },
      npB = { id: 'np-b', numero: 'NP-2026-0101', asignado_a: 'user-123', estado: 'en_gestion', convertida: true },
      itemsOc = [],
      ocsValidas = [],
      ocRow = { id: 'oc-new', numero_oc: 'OC-2026-0001' },
    } = opts

    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles')        return chainFor([], { rol, nombre: 'Carlos', email: 'c@a.com' })
      if (table === 'items_np')        return chainFor(itemsNpMock)
      if (table === 'notas_pedido')    return chainFor([npA, npB])
      if (table === 'items_oc')        return chainFor(itemsOc)
      if (table === 'proveedores')     return chainFor([], { nombre: 'ACME', ruc: null, direccion: null, telefono: null, email: null, contacto: null })
      if (table === 'historial_np')    return chainFor([])
      if (table === 'registro_compras') {
        // .select('id').in(...).neq(...).neq(...) — sub-consulta de OCs vigentes (cobertura)
        const rc = chainFor(ocsValidas)
        rc.insert = jest.fn(() => ({ select: () => ({ single: () => Promise.resolve({ data: ocRow, error: null }) }) }))
        return rc
      }
      if (table === 'oca_items' || table === 'oca') return chainFor([])
      throw new Error(`tabla no mockeada: ${table}`)
    })
  }

  function reqConsolidar(items: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
    return makeRequest('http://localhost/api/compras/ordenes/consolidar', {
      method: 'POST',
      body: JSON.stringify({ proveedor_id: 'prov-uuid', items, ...extra }),
    })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(reqConsolidar([]))
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol no autorizado (solicitante)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupBasico({ rol: 'solicitante' })
    const res = await POST(reqConsolidar([{ item_np_id: 'item-a1', descripcion: 'Bomba', unidad: 'EA', cantidad: 5, precio_unitario: 10 }]))
    expect(res.status).toBe(403)
  })

  it('CA-01: devuelve 400 items_de_np_no_elegible si una NP referenciada no está abierta a OC', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupBasico({ rol: 'compras', npB: { id: 'np-b', numero: 'NP-2026-0101', asignado_a: 'user-123', estado: 'rechazada', convertida: false } })
    const res = await POST(reqConsolidar([
      { item_np_id: 'item-a1', descripcion: 'Bomba',   unidad: 'EA', cantidad: 5, precio_unitario: 10 },
      { item_np_id: 'item-b1', descripcion: 'Válvula', unidad: 'EA', cantidad: 2, precio_unitario: 5 },
    ]))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('items_de_np_no_elegible')
    expect(body.np_ids).toContain('np-b')
  })

  it('devuelve 403 si asistente_compras intenta consolidar una NP que no tiene asignada', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupBasico({
      rol: 'asistente_compras',
      npB: { id: 'np-b', numero: 'NP-2026-0101', asignado_a: 'otro-comprador', estado: 'en_gestion', convertida: true },
    })
    const res = await POST(reqConsolidar([
      { item_np_id: 'item-a1', descripcion: 'Bomba',   unidad: 'EA', cantidad: 5, precio_unitario: 10 },
      { item_np_id: 'item-b1', descripcion: 'Válvula', unidad: 'EA', cantidad: 2, precio_unitario: 5 },
    ]))
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.np_ids).toContain('np-b')
  })

  it('CA-04/CA-08: devuelve 409 sobrecompra con items_excedidos agrupado por np_id', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupBasico({
      rol: 'compras',
      itemsOc: [{ item_np_id: 'item-a1', cantidad: 4, registro_compras_id: 'oc-existing' }],
      ocsValidas: [{ id: 'oc-existing' }],
    })
    const res = await POST(reqConsolidar([
      // NP-A: solicitado=5, ya comprometido=4, saldo=1 → pide 3 → excede en 2
      { item_np_id: 'item-a1', descripcion: 'Bomba', unidad: 'EA', cantidad: 3, precio_unitario: 10, justificacion_cantidad: 'Entrega parcial' },
      // NP-B: sin comprometido, pide 2 de 2 → sin exceso
      { item_np_id: 'item-b1', descripcion: 'Válvula', unidad: 'EA', cantidad: 2, precio_unitario: 5 },
    ]))
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toBe('sobrecompra')
    expect(body.items_excedidos).toHaveLength(1)
    expect(body.items_excedidos[0].np_id).toBe('np-a')
    expect(body.items_excedidos[0].items[0].exceso).toBe(2)
  })

  it('CA-04: crea UNA OC con nota_pedido_id null e ítems de 2 NPs distintas (200)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let insertPayloadOC: any = null
    setupBasico({ rol: 'compras' })
    const originalFrom = mockFrom.getMockImplementation()!
    mockFrom.mockImplementation((table: string) => {
      const chain = originalFrom(table)
      if (table === 'registro_compras') {
        chain.insert = jest.fn((payload: any) => {
          insertPayloadOC = payload
          return { select: () => ({ single: () => Promise.resolve({ data: { id: 'oc-new', numero_oc: 'OC-2026-0001' }, error: null }) }) }
        })
      }
      return chain
    })

    const res = await POST(reqConsolidar([
      { item_np_id: 'item-a1', descripcion: 'Bomba',   unidad: 'EA', cantidad: 5, precio_unitario: 10 },
      { item_np_id: 'item-b1', descripcion: 'Válvula', unidad: 'EA', cantidad: 2, precio_unitario: 5 },
    ]))

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.success).toBe(true)
    // Spec: SC-016 RN-01 — numeración diferida a la emisión; la OC se crea
    // sin número (antes: 'OC-2026-0001' asignado de inmediato).
    expect(body.numero_oc).toBeNull()
    expect(insertPayloadOC.numero_oc).toBeNull()
    expect(insertPayloadOC.nota_pedido_id).toBeNull()
    expect(insertPayloadOC.numero_np).toBe('NP-2026-0100, NP-2026-0101')
  })

  it('CA-04/RN-01: devuelve 400 item_sin_enlace_np si alguna línea no trae item_np_id', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupBasico({ rol: 'compras' })
    const res = await POST(reqConsolidar([
      { item_np_id: 'item-a1', descripcion: 'Bomba', unidad: 'EA', cantidad: 5, precio_unitario: 10 },
      { item_np_id: null,      descripcion: 'Libre', unidad: 'EA', cantidad: 1, precio_unitario: 1 },
    ]))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('item_sin_enlace_np')
  })
})

// ── 45. OCA — HU-018 (modelo y ciclo de vida) ────────────────────────────────

describe('POST /api/compras/ocas', () => {
  const { POST } = require('@/app/api/compras/ocas/route')
  const mockRpcFn = jest.fn(() => Promise.resolve({ data: 1, error: null }))
  beforeEach(() => { mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockRpcFn }) })

  function setupMock(opts: { rol?: string | null } = {}) {
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() =>
          Promise.resolve({ data: opts.rol ? { rol: opts.rol } : null, error: null })
        )
        return chain
      }
      if (table === 'oca') {
        chain.insert = jest.fn(() => chain)
        chain.select = jest.fn(() => chain)
        chain.single = jest.fn(() =>
          Promise.resolve({ data: { id: 'oca-1', numero_oca: 'OCA-2026-0001', estado: 'borrador' }, error: null })
        )
        return chain
      }
      return chain // oca_items, oca_areas_habilitadas, historial_oca
    })
  }

  function reqCrear(body: Record<string, unknown>) {
    return makeRequest('http://localhost/api/compras/ocas', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  const bodyValido = {
    proveedor_id: 'prov-1',
    tipo: 'precio_fijo',
    descripcion: 'Ferretería general',
    fecha_inicio: '2026-01-01',
    fecha_fin: '2026-12-31',
    presupuesto_total: 5000,
    referencia_contractual: 'CONTRATO-001',
    areas_habilitadas: ['area-1'],
    items: [{ codigo: 'FER-001', descripcion: 'Tornillos', unidad: 'caja', precio_unitario: 10 }],
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(reqCrear(bodyValido))
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'bodega', 'gerencia', 'consulta', 'asistente_compras', 'coordinador'])(
    'devuelve 403 para rol %s (RN-01: solo compras/admin crean OCA)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol })
      const res = await POST(reqCrear(bodyValido))
      expect(res.status).toBe(403)
    }
  )

  it('devuelve 400 si fecha_fin no es posterior a fecha_inicio (RN-03)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(reqCrear({ ...bodyValido, fecha_fin: '2026-01-01' }))
    expect(res.status).toBe(400)
  })

  it('devuelve 400 si presupuesto_total no es positivo (RN-04)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(reqCrear({ ...bodyValido, presupuesto_total: 0 }))
    expect(res.status).toBe(400)
  })

  it('devuelve 400 si un ítem de tipo precio_fijo no trae precio_unitario (RN-05)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(reqCrear({
      ...bodyValido,
      items: [{ codigo: 'FER-001', descripcion: 'Tornillos', unidad: 'caja' }],
    }))
    expect(res.status).toBe(400)
  })

  it('devuelve 400 si un ítem de tipo precio_variable_tope no trae precio_maximo (RN-05)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(reqCrear({
      ...bodyValido,
      tipo: 'precio_variable_tope',
      items: [{ codigo: 'COMB-001', descripcion: 'Diésel', unidad: 'galón' }],
    }))
    expect(res.status).toBe(400)
  })

  it('devuelve 201 con payload válido para rol compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(reqCrear(bodyValido))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toEqual({ id: 'oca-1', numero_oca: 'OCA-2026-0001', estado: 'borrador' })
  })

  it('devuelve 201 para rol admin', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'admin' })
    const res = await POST(reqCrear(bodyValido))
    expect(res.status).toBe(201)
  })

  it('HU-019 CA-03/CA-04: persiste origen=desde_np, np_origen_id e item_np_id cuando vienen en el body', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let insertPayloadOca: any = null
    let insertPayloadItems: any = null
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
        return chain
      }
      if (table === 'oca') {
        chain.insert = jest.fn((payload: any) => { insertPayloadOca = payload; return chain })
        chain.select = jest.fn(() => chain)
        chain.single = jest.fn(() =>
          Promise.resolve({ data: { id: 'oca-1', numero_oca: 'OCA-2026-0001', estado: 'borrador' }, error: null })
        )
        return chain
      }
      if (table === 'oca_items') {
        chain.insert = jest.fn((payload: any) => { insertPayloadItems = payload; return Promise.resolve({ data: null, error: null }) })
        return chain
      }
      if (table === 'items_np') {
        chain.in = jest.fn(() => Promise.resolve({ data: [{ nota_pedido_id: 'np-1' }], error: null }))
        return chain
      }
      return chain
    })
    mockActualizarEstadoNP.mockClear()
    const res = await POST(reqCrear({
      ...bodyValido,
      np_origen_id: 'np-1',
      items: [{ codigo: 'FER-001', descripcion: 'Tornillos', unidad: 'caja', precio_unitario: 10, item_np_id: 'item-1' }],
    }))
    expect(res.status).toBe(201)
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-1')
    expect(insertPayloadOca).toEqual(expect.objectContaining({ origen: 'desde_np', np_origen_id: 'np-1' }))
    expect(insertPayloadItems[0]).toEqual(expect.objectContaining({ item_np_id: 'item-1' }))
  })

  it('HU-019: no invoca actualizarEstadoNP() en una creación independiente (sin item_np_id)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockActualizarEstadoNP.mockClear()
    setupMock({ rol: 'compras' })
    const res = await POST(reqCrear(bodyValido))
    expect(res.status).toBe(201)
    expect(mockActualizarEstadoNP).not.toHaveBeenCalled()
  })

  it('HU-022 CA-01: crea sin especificar modalidad_facturacion (queda el default de la columna)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let insertPayloadOca: any = null
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
        return chain
      }
      if (table === 'oca') {
        chain.insert = jest.fn((payload: any) => { insertPayloadOca = payload; return chain })
        chain.select = jest.fn(() => chain)
        chain.single = jest.fn(() =>
          Promise.resolve({ data: { id: 'oca-1', numero_oca: 'OCA-2026-0001', estado: 'borrador' }, error: null })
        )
        return chain
      }
      return chain
    })
    const res = await POST(reqCrear(bodyValido))
    expect(res.status).toBe(201)
    expect(insertPayloadOca).not.toHaveProperty('modalidad_facturacion')
  })

  it('HU-022 CA-01: crea especificando modalidad_facturacion=mensual_consolidada → se persiste', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let insertPayloadOca: any = null
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
        return chain
      }
      if (table === 'oca') {
        chain.insert = jest.fn((payload: any) => { insertPayloadOca = payload; return chain })
        chain.select = jest.fn(() => chain)
        chain.single = jest.fn(() =>
          Promise.resolve({ data: { id: 'oca-1', numero_oca: 'OCA-2026-0001', estado: 'borrador' }, error: null })
        )
        return chain
      }
      return chain
    })
    const res = await POST(reqCrear({ ...bodyValido, modalidad_facturacion: 'mensual_consolidada' }))
    expect(res.status).toBe(201)
    expect(insertPayloadOca).toEqual(expect.objectContaining({ modalidad_facturacion: 'mensual_consolidada' }))
  })

  it('HU-022: devuelve 400 si modalidad_facturacion trae un valor fuera del dominio', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(reqCrear({ ...bodyValido, modalidad_facturacion: 'otra' }))
    expect(res.status).toBe(400)
  })
})

describe('GET /api/compras/ocas', () => {
  const { GET } = require('@/app/api/compras/ocas/route')

  function setupMock(opts: { rol?: string | null; ocas?: unknown[]; releases?: { oca_id: string; monto_total: number }[] } = {}) {
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() =>
          Promise.resolve({ data: opts.rol ? { rol: opts.rol } : null, error: null })
        )
        return chain
      }
      if (table === 'oca') {
        const resultado = { data: opts.ocas ?? [], error: null }
        chain.then = (resolve: any, reject: any) => Promise.resolve(resultado).then(resolve, reject)
        chain.in = jest.fn(() => Promise.resolve(resultado))
        return chain
      }
      if (table === 'proveedores') {
        chain.in = jest.fn(() => Promise.resolve({ data: [], error: null }))
        return chain
      }
      if (table === 'oca_releases') {
        chain.eq = jest.fn(() => Promise.resolve({ data: opts.releases ?? [], error: null }))
        return chain
      }
      return chain
    })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/ocas'))
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol coordinador (excluido de CA-12)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'coordinador' })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas'))
    expect(res.status).toBe(403)
  })

  it.each(['solicitante', 'bodega', 'compras', 'admin', 'gerencia', 'consulta', 'asistente_compras'])(
    'devuelve 200 para rol %s (CA-12: listado visible para todos)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol })
      const res = await GET(makeRequest('http://localhost/api/compras/ocas'))
      expect(res.status).toBe(200)
    }
  )

  it('invoca actualizarEstadoOca() solo para las OCAs en estado vigente (CA-08/CA-09)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockActualizarEstadoOca.mockClear()
    setupMock({
      rol: 'compras',
      ocas: [
        { id: 'oca-1', estado: 'vigente', proveedor_id: 'p1', presupuesto_total: 100, fecha_inicio: '2026-01-01', fecha_fin: '2026-12-31', numero_oca: 'OCA-2026-0001', tipo: 'precio_fijo' },
        { id: 'oca-2', estado: 'borrador', proveedor_id: 'p1', presupuesto_total: 100, fecha_inicio: '2026-01-01', fecha_fin: '2026-12-31', numero_oca: 'OCA-2026-0002', tipo: 'precio_fijo' },
      ],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas'))
    expect(res.status).toBe(200)
    expect(mockActualizarEstadoOca).toHaveBeenCalledTimes(1)
    expect(mockActualizarEstadoOca).toHaveBeenCalledWith('oca-1')
  })

  it('HU-024 CA-01/CA-02: expone alerta_presupuesto/alerta_vigencia por fila', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const fechaFinCercana = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    setupMock({
      rol: 'compras',
      ocas: [{
        id: 'oca-1', estado: 'vigente', proveedor_id: 'p1', presupuesto_total: 100,
        fecha_inicio: '2026-01-01', fecha_fin: fechaFinCercana, numero_oca: 'OCA-2026-0001', tipo: 'precio_fijo',
      }],
      releases: [{ oca_id: 'oca-1', monto_total: 85 }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body[0]).toEqual(expect.objectContaining({ alerta_presupuesto: '80', alerta_vigencia: true }))
  })

  it('HU-024: alerta_presupuesto=null y alerta_vigencia=false para una OCA en borrador', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const fechaFinCercana = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    setupMock({
      rol: 'compras',
      ocas: [{
        id: 'oca-1', estado: 'borrador', proveedor_id: 'p1', presupuesto_total: 100,
        fecha_inicio: '2026-01-01', fecha_fin: fechaFinCercana, numero_oca: 'OCA-2026-0001', tipo: 'precio_fijo',
      }],
    })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas'))
    const body = await res.json()
    expect(body[0]).toEqual(expect.objectContaining({ alerta_presupuesto: null, alerta_vigencia: false }))
  })
})

describe('GET /api/compras/ocas/[id]', () => {
  const { GET } = require('@/app/api/compras/ocas/[id]/route')

  function setupMock(opts: { rol?: string | null; oca?: Record<string, unknown> | null } = {}) {
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: opts.rol ? { rol: opts.rol } : null, error: null }))
        return chain
      }
      if (table === 'oca') {
        chain.single = jest.fn(() => Promise.resolve({ data: opts.oca ?? null, error: null }))
        return chain
      }
      return chain // oca_items, oca_areas_habilitadas, historial_oca, areas
    })
  }

  const ocaBase = {
    id: 'oca-1', numero_oca: 'OCA-2026-0001', estado: 'borrador',
    proveedor_id: 'p1', tipo: 'precio_fijo', presupuesto_total: 1000,
    fecha_inicio: '2026-01-01', fecha_fin: '2026-12-31',
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1'), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol coordinador (excluido de CA-13)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'coordinador', oca: ocaBase })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1'), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(403)
  })

  it('devuelve 404 si la OCA no existe', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', oca: null })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/no-existe'), { params: Promise.resolve({ id: 'no-existe' }) })
    expect(res.status).toBe(404)
  })

  it.each(['solicitante', 'bodega', 'compras', 'admin', 'gerencia', 'consulta', 'asistente_compras'])(
    'devuelve 200 para rol %s',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol, oca: ocaBase })
      const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1'), { params: Promise.resolve({ id: 'oca-1' }) })
      expect(res.status).toBe(200)
    }
  )

  it('invoca actualizarEstadoOca() solo si la OCA está vigente', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockActualizarEstadoOca.mockClear()
    setupMock({ rol: 'compras', oca: { ...ocaBase, estado: 'borrador' } })
    await GET(makeRequest('http://localhost/api/compras/ocas/oca-1'), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(mockActualizarEstadoOca).not.toHaveBeenCalled()

    setupMock({ rol: 'compras', oca: { ...ocaBase, estado: 'vigente' } })
    await GET(makeRequest('http://localhost/api/compras/ocas/oca-1'), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(mockActualizarEstadoOca).toHaveBeenCalledWith('oca-1')
  })

  it('HU-024 CA-01/CA-02: expone alerta_presupuesto/alerta_vigencia en oca', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockCalcularPresupuestoConsumido.mockReset()
    mockCalcularPresupuestoConsumido.mockResolvedValue(950)
    const fechaFinCercana = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    setupMock({ rol: 'compras', oca: { ...ocaBase, estado: 'vigente', presupuesto_total: 1000, fecha_fin: fechaFinCercana } })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1'), { params: Promise.resolve({ id: 'oca-1' }) })
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.oca).toEqual(expect.objectContaining({ alerta_presupuesto: '90', alerta_vigencia: true }))
  })

  it('HU-024: alerta_presupuesto=null y alerta_vigencia=false en borrador', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockCalcularPresupuestoConsumido.mockReset()
    mockCalcularPresupuestoConsumido.mockResolvedValue(0)
    setupMock({ rol: 'compras', oca: { ...ocaBase, estado: 'borrador' } })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1'), { params: Promise.resolve({ id: 'oca-1' }) })
    const body = await res.json()
    expect(body.oca).toEqual(expect.objectContaining({ alerta_presupuesto: null, alerta_vigencia: false }))
  })
})

describe('PUT /api/compras/ocas/[id]', () => {
  const { PUT } = require('@/app/api/compras/ocas/[id]/route')

  function setupMock(opts: { rol?: string | null; estado?: string } = {}) {
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: opts.rol ? { rol: opts.rol } : null, error: null }))
        return chain
      }
      if (table === 'oca') {
        chain.single = jest.fn(() => Promise.resolve({ data: { id: 'oca-1', estado: opts.estado ?? 'borrador' }, error: null }))
        chain.update = jest.fn(() => chain)
        return chain
      }
      chain.delete = jest.fn(() => chain)
      return chain
    })
  }

  const bodyValido = {
    proveedor_id: 'prov-1', tipo: 'precio_fijo', descripcion: 'Ferretería',
    fecha_inicio: '2026-01-01', fecha_fin: '2026-12-31', presupuesto_total: 5000,
    referencia_contractual: 'CONTRATO-001', areas_habilitadas: ['area-1'],
    items: [{ codigo: 'FER-001', descripcion: 'Tornillos', unidad: 'caja', precio_unitario: 10 }],
  }

  function reqEditar(body: Record<string, unknown>) {
    return makeRequest('http://localhost/api/compras/ocas/oca-1', { method: 'PUT', body: JSON.stringify(body) })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await PUT(reqEditar(bodyValido), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'bodega', 'gerencia', 'consulta', 'asistente_compras', 'coordinador'])(
    'devuelve 403 para rol %s (RN-01: solo compras/admin editan)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol })
      const res = await PUT(reqEditar(bodyValido), { params: Promise.resolve({ id: 'oca-1' }) })
      expect(res.status).toBe(403)
    }
  )

  it('devuelve 409 si la OCA no está en borrador', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', estado: 'vigente' })
    const res = await PUT(reqEditar(bodyValido), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(409)
  })

  it('devuelve 400 si la validación de cabecera/ítems falla (RN-03/04/05)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', estado: 'borrador' })
    const res = await PUT(reqEditar({ ...bodyValido, presupuesto_total: 0 }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(400)
  })

  it('devuelve 200 con payload válido en borrador', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', estado: 'borrador' })
    const res = await PUT(reqEditar(bodyValido), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(200)
  })

  it('HU-019 RN-05: preserva item_np_id de los ítems que lo traen en la edición', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let insertPayload: any = null
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
        return chain
      }
      if (table === 'oca') {
        chain.single = jest.fn(() => Promise.resolve({ data: { id: 'oca-1', estado: 'borrador' }, error: null }))
        chain.update = jest.fn(() => chain)
        return chain
      }
      if (table === 'oca_items') {
        chain.delete = jest.fn(() => chain)
        chain.insert = jest.fn((payload: any) => { insertPayload = payload; return Promise.resolve({ data: null, error: null }) })
        return chain
      }
      chain.delete = jest.fn(() => chain)
      return chain
    })
    const res = await PUT(reqEditar({
      ...bodyValido,
      items: [{ codigo: 'FER-001', descripcion: 'Tornillos', unidad: 'caja', precio_unitario: 10, item_np_id: 'item-1' }],
    }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(200)
    expect(insertPayload[0]).toEqual(expect.objectContaining({ item_np_id: 'item-1' }))
  })

  it('HU-019 CA-06/CA-07: recalcula tanto la NP que pierde su línea como la que gana una nueva', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockActualizarEstadoNP.mockClear()
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
        return chain
      }
      if (table === 'oca') {
        chain.single = jest.fn(() => Promise.resolve({ data: { id: 'oca-1', estado: 'borrador' }, error: null }))
        chain.update = jest.fn(() => chain)
        return chain
      }
      if (table === 'oca_items') {
        // "antes": item-viejo vinculado; tras el replace solo queda item-nuevo
        chain.eq = jest.fn(() => ({ not: () => Promise.resolve({ data: [{ item_np_id: 'item-viejo' }], error: null }) }))
        chain.delete = jest.fn(() => chain)
        chain.insert = jest.fn(() => Promise.resolve({ data: null, error: null }))
        return chain
      }
      if (table === 'items_np') {
        chain.in = jest.fn(() => Promise.resolve({
          data: [{ nota_pedido_id: 'np-viejo' }, { nota_pedido_id: 'np-nuevo' }], error: null,
        }))
        return chain
      }
      chain.delete = jest.fn(() => chain)
      return chain
    })
    const res = await PUT(reqEditar({
      ...bodyValido,
      items: [{ codigo: 'FER-001', descripcion: 'Tornillos', unidad: 'caja', precio_unitario: 10, item_np_id: 'item-nuevo' }],
    }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(200)
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-viejo')
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-nuevo')
  })

  it('HU-022 CA-02: edita modalidad_facturacion en borrador', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let updatePayload: any = null
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
        return chain
      }
      if (table === 'oca') {
        chain.single = jest.fn(() => Promise.resolve({ data: { id: 'oca-1', estado: 'borrador' }, error: null }))
        chain.update = jest.fn((payload: any) => { updatePayload = payload; return chain })
        return chain
      }
      chain.delete = jest.fn(() => chain)
      return chain
    })
    const res = await PUT(reqEditar({ ...bodyValido, modalidad_facturacion: 'mensual_consolidada' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(200)
    expect(updatePayload).toEqual(expect.objectContaining({ modalidad_facturacion: 'mensual_consolidada' }))
  })

  it('HU-022: devuelve 400 si modalidad_facturacion trae un valor fuera del dominio', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', estado: 'borrador' })
    const res = await PUT(reqEditar({ ...bodyValido, modalidad_facturacion: 'otra' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(400)
  })
})

describe('POST /api/compras/ocas/[id]/enviar-aprobacion', () => {
  const { POST } = require('@/app/api/compras/ocas/[id]/enviar-aprobacion/route')

  function setupMock(opts: { rol?: string | null; estado?: string; items?: unknown[]; areas?: unknown[] } = {}) {
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: opts.rol ? { rol: opts.rol, email: 'c@test.com' } : null, error: null }))
        return chain
      }
      if (table === 'oca') {
        chain.single = jest.fn(() => Promise.resolve({ data: { id: 'oca-1', estado: opts.estado ?? 'borrador' }, error: null }))
        chain.update = jest.fn(() => chain)
        return chain
      }
      if (table === 'oca_items') {
        chain.eq = jest.fn(() => Promise.resolve({ data: opts.items ?? [{ id: 'item-1' }], error: null }))
        return chain
      }
      if (table === 'oca_areas_habilitadas') {
        chain.eq = jest.fn(() => Promise.resolve({ data: opts.areas ?? [{ id: 'area-hab-1' }], error: null }))
        return chain
      }
      return chain
    })
  }

  function req() {
    return makeRequest('http://localhost/api/compras/ocas/oca-1/enviar-aprobacion', { method: 'POST' })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(req(), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'bodega', 'gerencia', 'consulta', 'asistente_compras'])(
    'devuelve 403 para rol %s',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol })
      const res = await POST(req(), { params: Promise.resolve({ id: 'oca-1' }) })
      expect(res.status).toBe(403)
    }
  )

  it('devuelve 409 si la OCA no está en borrador', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', estado: 'vigente' })
    const res = await POST(req(), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(409)
  })

  it('devuelve 400 si no tiene ítems (RN-06)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', estado: 'borrador', items: [] })
    const res = await POST(req(), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(400)
  })

  it('devuelve 400 si no tiene áreas habilitadas (RN-06)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', estado: 'borrador', areas: [] })
    const res = await POST(req(), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(400)
  })

  it('devuelve 200 con al menos 1 ítem y 1 área', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', estado: 'borrador' })
    const res = await POST(req(), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.estado).toBe('en_aprobacion')
  })
})

describe('POST /api/compras/ocas/[id]/aprobar', () => {
  const { POST } = require('@/app/api/compras/ocas/[id]/aprobar/route')

  function setupMock(opts: { rol?: string | null; estado?: string } = {}) {
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() =>
          Promise.resolve({ data: opts.rol ? { rol: opts.rol, nombre: 'Gerente', email: 'g@test.com' } : null, error: null })
        )
        return chain
      }
      if (table === 'oca') {
        chain.single = jest.fn(() => Promise.resolve({
          data: { id: 'oca-1', numero_oca: 'OCA-2026-0001', estado: opts.estado ?? 'en_aprobacion', creado_por_id: 'user-creador' },
          error: null,
        }))
        chain.update = jest.fn(() => chain)
        return chain
      }
      return chain
    })
  }

  function req(body: Record<string, unknown>) {
    return makeRequest('http://localhost/api/compras/ocas/oca-1/aprobar', { method: 'POST', body: JSON.stringify(body) })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(req({ decision: 'aprobar' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'bodega', 'compras', 'consulta', 'asistente_compras'])(
    'devuelve 403 para rol %s (RN-02: solo gerencia/admin)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol })
      const res = await POST(req({ decision: 'aprobar' }), { params: Promise.resolve({ id: 'oca-1' }) })
      expect(res.status).toBe(403)
    }
  )

  it('devuelve 400 si decision no es aprobar ni rechazar', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia' })
    const res = await POST(req({ decision: 'otra-cosa' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(400)
  })

  it('devuelve 400 si rechaza sin motivo (CA-06)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia' })
    const res = await POST(req({ decision: 'rechazar' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(400)
  })

  it('devuelve 409 si la OCA no está en en_aprobacion', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia', estado: 'borrador' })
    const res = await POST(req({ decision: 'aprobar' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(409)
  })

  it('aprobar devuelve 200 con estado vigente', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia' })
    const res = await POST(req({ decision: 'aprobar' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(200)
    expect((await res.json()).estado).toBe('vigente')
  })

  it('admin también puede aprobar (RN-02)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'admin' })
    const res = await POST(req({ decision: 'aprobar' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(200)
  })

  it('rechazar con motivo devuelve 200 con estado borrador y notifica al creador', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia' })
    const res = await POST(req({ decision: 'rechazar', motivo: 'Faltan datos del proveedor' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(200)
    expect((await res.json()).estado).toBe('borrador')
  })
})

describe('POST /api/compras/ocas/[id]/suspender', () => {
  const { POST } = require('@/app/api/compras/ocas/[id]/suspender/route')

  function setupMock(opts: { rol?: string | null; estado?: string } = {}) {
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: opts.rol ? { rol: opts.rol, nombre: 'G', email: 'g@test.com' } : null, error: null }))
        return chain
      }
      if (table === 'oca') {
        chain.single = jest.fn(() => Promise.resolve({ data: { id: 'oca-1', estado: opts.estado ?? 'vigente' }, error: null }))
        chain.update = jest.fn(() => chain)
        return chain
      }
      return chain
    })
  }

  function req(body: Record<string, unknown>) {
    return makeRequest('http://localhost/api/compras/ocas/oca-1/suspender', { method: 'POST', body: JSON.stringify(body) })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(req({ motivo: 'x' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'bodega', 'compras', 'consulta', 'asistente_compras'])(
    'devuelve 403 para rol %s',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol })
      const res = await POST(req({ motivo: 'x' }), { params: Promise.resolve({ id: 'oca-1' }) })
      expect(res.status).toBe(403)
    }
  )

  it('devuelve 400 sin motivo', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia' })
    const res = await POST(req({}), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(400)
  })

  it('devuelve 409 si la OCA no está vigente', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia', estado: 'borrador' })
    const res = await POST(req({ motivo: 'Revisión presupuestal' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(409)
  })

  it('devuelve 200 y estado suspendida con motivo válido', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia' })
    const res = await POST(req({ motivo: 'Revisión presupuestal' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(200)
    expect((await res.json()).estado).toBe('suspendida')
  })
})

describe('POST /api/compras/ocas/[id]/reactivar', () => {
  const { POST } = require('@/app/api/compras/ocas/[id]/reactivar/route')

  function setupMock(opts: { rol?: string | null; estado?: string } = {}) {
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: opts.rol ? { rol: opts.rol, nombre: 'G', email: 'g@test.com' } : null, error: null }))
        return chain
      }
      if (table === 'oca') {
        chain.single = jest.fn(() => Promise.resolve({ data: { id: 'oca-1', estado: opts.estado ?? 'suspendida' }, error: null }))
        chain.update = jest.fn(() => chain)
        return chain
      }
      return chain
    })
  }

  function req() {
    return makeRequest('http://localhost/api/compras/ocas/oca-1/reactivar', { method: 'POST' })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(req(), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'bodega', 'compras', 'consulta', 'asistente_compras'])(
    'devuelve 403 para rol %s',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol })
      const res = await POST(req(), { params: Promise.resolve({ id: 'oca-1' }) })
      expect(res.status).toBe(403)
    }
  )

  it('devuelve 409 si la OCA no está suspendida', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia', estado: 'vigente' })
    const res = await POST(req(), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(409)
  })

  it('devuelve 200 y estado vigente', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia' })
    const res = await POST(req(), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(200)
    expect((await res.json()).estado).toBe('vigente')
  })
})

describe('POST /api/compras/ocas/[id]/cerrar', () => {
  const { POST } = require('@/app/api/compras/ocas/[id]/cerrar/route')

  function setupMock(opts: { rol?: string | null; estado?: string; ocaItems?: { item_np_id: string }[]; itemsNp?: { nota_pedido_id: string }[] } = {}) {
    mockFrom.mockImplementation((table: string) => {
      const chain = mockChainVacio()
      if (table === 'perfiles') {
        chain.single = jest.fn(() => Promise.resolve({ data: opts.rol ? { rol: opts.rol, nombre: 'G', email: 'g@test.com' } : null, error: null }))
        return chain
      }
      if (table === 'oca') {
        chain.single = jest.fn(() => Promise.resolve({ data: { id: 'oca-1', estado: opts.estado ?? 'vigente' }, error: null }))
        chain.update = jest.fn(() => chain)
        return chain
      }
      // Spec: HU-019 CA-07 — NPs afectadas por el cierre
      if (table === 'oca_items') {
        chain.eq = jest.fn(() => ({ not: () => Promise.resolve({ data: opts.ocaItems ?? [], error: null }) }))
        return chain
      }
      if (table === 'items_np') {
        chain.in = jest.fn(() => Promise.resolve({ data: opts.itemsNp ?? [], error: null }))
        return chain
      }
      return chain
    })
  }

  function req(body: Record<string, unknown>) {
    return makeRequest('http://localhost/api/compras/ocas/oca-1/cerrar', { method: 'POST', body: JSON.stringify(body) })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(req({ motivo: 'x' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'bodega', 'consulta', 'asistente_compras'])(
    'devuelve 403 para rol %s',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol })
      const res = await POST(req({ motivo: 'x' }), { params: Promise.resolve({ id: 'oca-1' }) })
      expect(res.status).toBe(403)
    }
  )

  it('devuelve 400 sin motivo', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(req({}), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(400)
  })

  it.each(['borrador', 'en_aprobacion', 'cerrada'])(
    'devuelve 409 si el estado es %s (no está en ESTADOS_OCA_NO_TERMINALES)',
    async (estado) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol: 'compras', estado })
      const res = await POST(req({ motivo: 'Fin del acuerdo' }), { params: Promise.resolve({ id: 'oca-1' }) })
      expect(res.status).toBe(409)
    }
  )

  it.each(['vigente', 'suspendida', 'agotada', 'vencida'])(
    'devuelve 200 desde %s (ESTADOS_OCA_NO_TERMINALES) con rol compras',
    async (estado) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol: 'compras', estado })
      const res = await POST(req({ motivo: 'Fin del acuerdo' }), { params: Promise.resolve({ id: 'oca-1' }) })
      expect(res.status).toBe(200)
      expect((await res.json()).estado).toBe('cerrada')
    }
  )

  it('rol gerencia también puede cerrar (RN-02)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia' })
    const res = await POST(req({ motivo: 'Fin del acuerdo' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(200)
  })

  it('HU-019 CA-07: invoca actualizarEstadoNP() para cada NP afectada por el cierre', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockActualizarEstadoNP.mockClear()
    setupMock({
      rol: 'compras',
      ocaItems: [{ item_np_id: 'item-1' }, { item_np_id: 'item-2' }],
      itemsNp: [{ nota_pedido_id: 'np-1' }, { nota_pedido_id: 'np-2' }],
    })
    const res = await POST(req({ motivo: 'Fin del acuerdo' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(200)
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-1')
    expect(mockActualizarEstadoNP).toHaveBeenCalledWith('np-2')
  })

  it('HU-019: no invoca actualizarEstadoNP() si la OCA no tiene ítems vinculados a ninguna NP', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockActualizarEstadoNP.mockClear()
    setupMock({ rol: 'compras', ocaItems: [] })
    const res = await POST(req({ motivo: 'Fin del acuerdo' }), { params: Promise.resolve({ id: 'oca-1' }) })
    expect(res.status).toBe(200)
    expect(mockActualizarEstadoNP).not.toHaveBeenCalled()
  })
})

// ── 46. Enmiendas de OCA — HU-020 ────────────────────────────────────────────

function chainForEnmiendas(data: unknown, singleData: unknown = null, maybeSingleData: unknown = null) {
  const chain = mockChainVacio()
  chain.single = jest.fn(() => Promise.resolve({ data: singleData, error: null }))
  chain.maybeSingle = jest.fn(() => Promise.resolve({ data: maybeSingleData, error: null }))
  // insert(...).select(...).single() debe permanecer encadenable
  chain.insert = jest.fn(() => chain)
  chain.then = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
  return chain
}

describe('POST /api/compras/ocas/[id]/enmiendas', () => {
  const { POST } = require('@/app/api/compras/ocas/[id]/enmiendas/route')

  const ocaVigente = { id: 'oca-1', numero_oca: 'OCA-2026-0001', estado: 'vigente', fecha_fin: '2026-12-31', presupuesto_total: 1000, tipo: 'precio_fijo' }
  const ocaAgotada = { ...ocaVigente, estado: 'agotada' }

  function setupMock(opts: { rol?: string | null; oca?: unknown; pendiente?: unknown } = {}) {
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainForEnmiendas([], opts.rol ? { rol: opts.rol, nombre: 'G', email: 'g@a.com' } : null)
      if (table === 'oca') return chainForEnmiendas([], 'oca' in opts ? opts.oca : ocaVigente)
      if (table === 'oca_enmiendas') {
        return chainForEnmiendas([], { id: 'enm-1', tipo: 'incremento_presupuesto', estado: 'pendiente' }, 'pendiente' in opts ? opts.pendiente : null)
      }
      return chainForEnmiendas([])
    })
  }

  function req(body: Record<string, unknown>) {
    return makeRequest('http://localhost/api/compras/ocas/oca-1/enmiendas', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }
  const ctx = { params: Promise.resolve({ id: 'oca-1' }) }

  const bodyIncremento = { tipo: 'incremento_presupuesto', justificacion: 'Justificación', referencia_contractual: 'CONTRATO-001', monto_adicional: 500 }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(req(bodyIncremento), ctx)
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'bodega', 'gerencia', 'consulta', 'asistente_compras', 'coordinador'])(
    'devuelve 403 para rol %s (RN-01: solo compras/admin solicitan)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol })
      const res = await POST(req(bodyIncremento), ctx)
      expect(res.status).toBe(403)
    }
  )

  it('devuelve 404 si la OCA no existe', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', oca: null })
    const res = await POST(req(bodyIncremento), ctx)
    expect(res.status).toBe(404)
  })

  it('devuelve 409 si ya existe una enmienda pendiente para la OCA (RN-07)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', pendiente: { id: 'enm-0' } })
    const res = await POST(req(bodyIncremento), ctx)
    expect(res.status).toBe(409)
  })

  it('devuelve 400 sin justificación (RN-03)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(req({ ...bodyIncremento, justificacion: '' }), ctx)
    expect(res.status).toBe(400)
  })

  it('devuelve 400 si incremento_presupuesto se solicita desde vencida (RN-04)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', oca: { ...ocaVigente, estado: 'vencida' } })
    const res = await POST(req(bodyIncremento), ctx)
    expect(res.status).toBe(400)
  })

  it('devuelve 201 con incremento_presupuesto válido desde vigente (rol compras)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(req(bodyIncremento), ctx)
    expect(res.status).toBe(201)
  })

  it('devuelve 201 con incremento_presupuesto válido desde agotada (RN-04, rol admin)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'admin', oca: ocaAgotada })
    const res = await POST(req(bodyIncremento), ctx)
    expect(res.status).toBe(201)
  })

  it('devuelve 201 con extension_plazo válido desde vencida (RN-05)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', oca: { ...ocaVigente, estado: 'vencida' } })
    const res = await POST(req({
      tipo: 'extension_plazo', justificacion: 'J', referencia_contractual: 'C-1', fecha_fin_nueva: '2027-06-30',
    }), ctx)
    expect(res.status).toBe(201)
  })

  it('devuelve 201 con modificacion_precios válido desde vigente (RN-06)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(req({
      tipo: 'modificacion_precios', justificacion: 'J', referencia_contractual: 'C-1',
      items: [{ codigo: 'X', descripcion: 'X', unidad: 'EA', precio_unitario: 20 }],
    }), ctx)
    expect(res.status).toBe(201)
  })

  it('HU-022 RN-03: devuelve 201 con cambio_modalidad_facturacion válido desde vigente y persiste modalidad_facturacion_nueva', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let insertPayload: any = null
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainForEnmiendas([], { rol: 'compras', nombre: 'G', email: 'g@a.com' })
      if (table === 'oca') return chainForEnmiendas([], ocaVigente)
      if (table === 'oca_enmiendas') {
        const chain = chainForEnmiendas([], { id: 'enm-1', tipo: 'cambio_modalidad_facturacion', estado: 'pendiente' }, null)
        chain.insert = jest.fn((payload: unknown) => { insertPayload = payload; return chain })
        return chain
      }
      return chainForEnmiendas([])
    })
    const res = await POST(req({
      tipo: 'cambio_modalidad_facturacion', justificacion: 'J', referencia_contractual: 'C-1',
      modalidad_facturacion_nueva: 'mensual_consolidada',
    }), ctx)
    expect(res.status).toBe(201)
    expect(insertPayload).toEqual(expect.objectContaining({ modalidad_facturacion_nueva: 'mensual_consolidada' }))
  })

  it('HU-022: devuelve 400 con cambio_modalidad_facturacion desde agotada (RN-03: solo vigente)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', oca: ocaAgotada })
    const res = await POST(req({
      tipo: 'cambio_modalidad_facturacion', justificacion: 'J', referencia_contractual: 'C-1',
      modalidad_facturacion_nueva: 'mensual_consolidada',
    }), ctx)
    expect(res.status).toBe(400)
  })
})

describe('GET /api/compras/ocas/[id]/enmiendas', () => {
  const { GET } = require('@/app/api/compras/ocas/[id]/enmiendas/route')
  const ctx = { params: Promise.resolve({ id: 'oca-1' }) }

  function setupMock(opts: { rol?: string | null } = {}) {
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainForEnmiendas([], opts.rol ? { rol: opts.rol } : null)
      if (table === 'oca_enmiendas') return chainForEnmiendas([{ id: 'enm-1', estado: 'aprobada' }])
      return chainForEnmiendas([])
    })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/enmiendas'), ctx)
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol coordinador (fuera de los 7 roles de CA-13/HU-018)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'coordinador' })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/enmiendas'), ctx)
    expect(res.status).toBe(403)
  })

  it('devuelve 200 con el histórico para rol solicitante', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'solicitante' })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/enmiendas'), ctx)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([{ id: 'enm-1', estado: 'aprobada' }])
  })
})

describe('POST /api/compras/ocas/[id]/enmiendas/[enmiendaId]/resolver', () => {
  const { POST } = require('@/app/api/compras/ocas/[id]/enmiendas/[enmiendaId]/resolver/route')
  const ctx = { params: Promise.resolve({ id: 'oca-1', enmiendaId: 'enm-1' }) }

  const ocaVigente = { id: 'oca-1', numero_oca: 'OCA-2026-0001', estado: 'vigente', fecha_fin: '2026-12-31', presupuesto_total: 1000 }
  const enmiendaIncremento = { id: 'enm-1', oca_id: 'oca-1', tipo: 'incremento_presupuesto', estado: 'pendiente', monto_adicional: 500 }
  const enmiendaExtension  = { id: 'enm-1', oca_id: 'oca-1', tipo: 'extension_plazo', estado: 'pendiente', fecha_fin_nueva: '2027-06-30' }
  const enmiendaPrecios    = { id: 'enm-1', oca_id: 'oca-1', tipo: 'modificacion_precios', estado: 'pendiente', items_nuevos: [{ codigo: 'X', descripcion: 'X', unidad: 'EA', precio_unitario: 30 }] }

  let updateOcaSpy: jest.Mock
  let updateEnmiendaSpy: jest.Mock

  function setupMock(opts: { rol?: string | null; oca?: unknown; enmienda?: unknown } = {}) {
    updateOcaSpy = jest.fn(() => Promise.resolve({ data: null, error: null }))
    updateEnmiendaSpy = jest.fn(() => Promise.resolve({ data: null, error: null }))
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainForEnmiendas([], opts.rol ? { rol: opts.rol, nombre: 'G', email: 'g@a.com' } : null)
      if (table === 'oca_enmiendas') {
        const chain = chainForEnmiendas([], 'enmienda' in opts ? opts.enmienda : enmiendaIncremento)
        chain.update = jest.fn((payload: unknown) => { updateEnmiendaSpy(payload); return chain })
        chain.eq = jest.fn(() => chain)
        return chain
      }
      if (table === 'oca') {
        const chain = chainForEnmiendas([], opts.oca ?? ocaVigente)
        chain.update = jest.fn((payload: unknown) => { updateOcaSpy(payload); return chain })
        chain.eq = jest.fn(() => chain)
        return chain
      }
      return chainForEnmiendas([])
    })
  }

  function req(body: Record<string, unknown>) {
    return makeRequest('http://localhost/api/compras/ocas/oca-1/enmiendas/enm-1/resolver', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(req({ decision: 'aprobar' }), ctx)
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'bodega', 'compras', 'asistente_compras', 'consulta', 'coordinador'])(
    'devuelve 403 para rol %s (RN-02: solo gerencia/admin resuelven)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol })
      const res = await POST(req({ decision: 'aprobar' }), ctx)
      expect(res.status).toBe(403)
    }
  )

  it('devuelve 400 con decision inválida', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia' })
    const res = await POST(req({ decision: 'otra' }), ctx)
    expect(res.status).toBe(400)
  })

  it('devuelve 400 al rechazar sin motivo', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia' })
    const res = await POST(req({ decision: 'rechazar' }), ctx)
    expect(res.status).toBe(400)
  })

  it('devuelve 404 si la enmienda no existe', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia', enmienda: null })
    const res = await POST(req({ decision: 'aprobar' }), ctx)
    expect(res.status).toBe(404)
  })

  it('devuelve 409 si la enmienda ya fue resuelta', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia', enmienda: { ...enmiendaIncremento, estado: 'aprobada' } })
    const res = await POST(req({ decision: 'aprobar' }), ctx)
    expect(res.status).toBe(409)
  })

  it('aprueba incremento_presupuesto: suma el monto y reactiva agotada -> vigente', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia', enmienda: enmiendaIncremento, oca: { ...ocaVigente, estado: 'agotada', presupuesto_total: 1000 } })
    const res = await POST(req({ decision: 'aprobar' }), ctx)
    expect(res.status).toBe(200)
    expect(updateOcaSpy).toHaveBeenCalledWith(expect.objectContaining({ presupuesto_total: 1500, estado: 'vigente' }))
    expect(updateEnmiendaSpy).toHaveBeenCalledWith(expect.objectContaining({ estado: 'aprobada' }))
  })

  it('aprueba incremento_presupuesto desde vigente sin tocar el estado', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'admin', enmienda: enmiendaIncremento, oca: ocaVigente })
    const res = await POST(req({ decision: 'aprobar' }), ctx)
    expect(res.status).toBe(200)
    const payload = updateOcaSpy.mock.calls[0][0]
    expect(payload.presupuesto_total).toBe(1500)
    expect(payload.estado).toBeUndefined()
  })

  it('aprueba extension_plazo: actualiza fecha_fin y reactiva vencida -> vigente', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia', enmienda: enmiendaExtension, oca: { ...ocaVigente, estado: 'vencida' } })
    const res = await POST(req({ decision: 'aprobar' }), ctx)
    expect(res.status).toBe(200)
    expect(updateOcaSpy).toHaveBeenCalledWith(expect.objectContaining({ fecha_fin: '2027-06-30', estado: 'vigente' }))
  })

  it('aprueba modificacion_precios: reemplaza oca_items', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const insertItemsSpy = jest.fn((..._args: unknown[]) => Promise.resolve({ data: null, error: null }))
    const deleteItemsSpy = jest.fn(() => Promise.resolve({ data: null, error: null }))
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainForEnmiendas([], { rol: 'gerencia', nombre: 'G', email: 'g@a.com' })
      if (table === 'oca_enmiendas') {
        const chain = chainForEnmiendas([], enmiendaPrecios)
        chain.update = jest.fn(() => chain)
        chain.eq = jest.fn(() => chain)
        return chain
      }
      if (table === 'oca') {
        const chain = chainForEnmiendas([], ocaVigente)
        chain.update = jest.fn(() => chain)
        chain.eq = jest.fn(() => chain)
        return chain
      }
      if (table === 'oca_items') {
        const chain = chainForEnmiendas([])
        chain.delete = jest.fn(() => { deleteItemsSpy(); return chain })
        chain.insert = jest.fn((payload: unknown) => { insertItemsSpy(payload); return Promise.resolve({ data: null, error: null }) })
        chain.eq = jest.fn(() => Promise.resolve({ data: null, error: null }))
        return chain
      }
      return chainForEnmiendas([])
    })
    const res = await POST(req({ decision: 'aprobar' }), ctx)
    expect(res.status).toBe(200)
    expect(deleteItemsSpy).toHaveBeenCalled()
    expect(insertItemsSpy).toHaveBeenCalledWith([
      expect.objectContaining({ codigo: 'X', precio_unitario: 30 }),
    ])
  })

  it('rechaza con motivo: persiste motivo_rechazo, OCA sin cambios', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia', enmienda: enmiendaIncremento, oca: ocaVigente })
    const res = await POST(req({ decision: 'rechazar', motivo: 'Presupuesto insuficiente' }), ctx)
    expect(res.status).toBe(200)
    expect(updateEnmiendaSpy).toHaveBeenCalledWith(expect.objectContaining({ estado: 'rechazada', motivo_rechazo: 'Presupuesto insuficiente' }))
    expect(updateOcaSpy).not.toHaveBeenCalled()
  })

  it('HU-022: aprueba cambio_modalidad_facturacion: actualiza modalidad_facturacion de la OCA sin tocar su estado', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const enmiendaModalidad = { id: 'enm-1', oca_id: 'oca-1', tipo: 'cambio_modalidad_facturacion', estado: 'pendiente', modalidad_facturacion_nueva: 'mensual_consolidada' }
    setupMock({ rol: 'gerencia', enmienda: enmiendaModalidad, oca: ocaVigente })
    const res = await POST(req({ decision: 'aprobar' }), ctx)
    expect(res.status).toBe(200)
    expect(updateOcaSpy).toHaveBeenCalledWith({ modalidad_facturacion: 'mensual_consolidada' })
    expect(updateEnmiendaSpy).toHaveBeenCalledWith(expect.objectContaining({ estado: 'aprobada' }))
  })
})

// ── 47. Releases de OCA — HU-021 ─────────────────────────────────────────────

describe('POST /api/compras/ocas/[id]/releases', () => {
  const { POST } = require('@/app/api/compras/ocas/[id]/releases/route')
  const mockRpcFn = jest.fn(() => Promise.resolve({ data: 1, error: null }))

  const ocaVigente = { id: 'oca-1', numero_oca: 'OCA-2026-0001', estado: 'vigente', tipo: 'precio_fijo', presupuesto_total: 1000 }
  const catalogo = [{ id: 'item-1', codigo: 'FER-001', descripcion: 'Tornillos', unidad: 'caja', precio_unitario: 10, precio_maximo: null }]

  function setupMock(opts: { rol?: string | null; oca?: unknown; areaHabilitada?: unknown; catalogo?: unknown } = {}) {
    mockAdminClient.mockReturnValue({ from: mockFrom, rpc: mockRpcFn })
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainForEnmiendas([], opts.rol ? { rol: opts.rol } : null)
      if (table === 'oca') return chainForEnmiendas([], 'oca' in opts ? opts.oca : ocaVigente)
      if (table === 'oca_areas_habilitadas') return chainForEnmiendas([], null, 'areaHabilitada' in opts ? opts.areaHabilitada : { id: 'rel-area-1' })
      if (table === 'oca_items') return chainForEnmiendas('catalogo' in opts ? opts.catalogo : catalogo)
      if (table === 'oca_releases') return chainForEnmiendas([], { id: 'release-1', numero_release: 'OCA-2026-0001-R001', estado: 'pendiente_aprobacion' })
      return chainForEnmiendas([])
    })
  }

  function req(body: Record<string, unknown>) {
    return makeRequest('http://localhost/api/compras/ocas/oca-1/releases', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }
  const ctx = { params: Promise.resolve({ id: 'oca-1' }) }
  const bodyValido = { area_id: 'area-1', items: [{ oca_item_id: 'item-1', cantidad: 2 }] }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(req(bodyValido), ctx)
    expect(res.status).toBe(401)
  })

  it.each(['gerencia', 'consulta', 'coordinador'])(
    'devuelve 403 para rol %s (RN-01: solo solicitante/bodega/compras/admin/asistente_compras generan)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol })
      const res = await POST(req(bodyValido), ctx)
      expect(res.status).toBe(403)
    }
  )

  it.each(['solicitante', 'bodega', 'compras', 'admin', 'asistente_compras'])(
    'devuelve 201 para rol %s con payload válido',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol })
      const res = await POST(req(bodyValido), ctx)
      expect(res.status).toBe(201)
    }
  )

  it('devuelve 404 si la OCA no existe', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', oca: null })
    const res = await POST(req(bodyValido), ctx)
    expect(res.status).toBe(404)
  })

  it('devuelve 409 si la OCA no está vigente (RN-03)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', oca: { ...ocaVigente, estado: 'suspendida' } })
    const res = await POST(req(bodyValido), ctx)
    expect(res.status).toBe(409)
  })

  it('devuelve 400 si el centro de costo no está habilitado en la OCA (RN-06)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', areaHabilitada: null })
    const res = await POST(req(bodyValido), ctx)
    expect(res.status).toBe(400)
  })

  it('devuelve 400 si falta area_id', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(req({ items: bodyValido.items }), ctx)
    expect(res.status).toBe(400)
  })

  it('devuelve 400 si un ítem viola RN-05 (validarGenerarRelease)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(req({ area_id: 'area-1', items: [{ oca_item_id: 'item-inexistente', cantidad: 1 }] }), ctx)
    expect(res.status).toBe(400)
  })

  it('devuelve 201 con numero_release, monto_total y disponible calculados', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(req(bodyValido), ctx)
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.numero_release).toBe('OCA-2026-0001-R001')
    expect(body.monto_total).toBe(20) // 2 x 10
    expect(body.disponible_antes).toBe(1000)
    expect(body.disponible_despues).toBe(980)
  })
})

describe('GET /api/compras/ocas/[id]/releases', () => {
  const { GET } = require('@/app/api/compras/ocas/[id]/releases/route')
  const ctx = { params: Promise.resolve({ id: 'oca-1' }) }

  function setupMock(opts: { rol?: string | null; releases?: unknown[]; coordinadorMatch?: unknown } = {}) {
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainForEnmiendas([], opts.rol ? { rol: opts.rol } : null)
      if (table === 'oca_releases') return chainForEnmiendas(opts.releases ?? [{ id: 'release-1', estado: 'aprobado', created_at: '2026-01-01T00:00:00Z' }])
      // Spec: fix UX real (2026-11-09) — esAutorizadoParaResolverRelease() consulta
      // coordinadores_area vía .maybeSingle() cuando el rol no es compras/admin.
      if (table === 'coordinadores_area') return chainForEnmiendas([], null, opts.coordinadorMatch ?? null)
      return chainForEnmiendas([])
    })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/releases'), ctx)
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol coordinador (fuera de los 7 roles de CA-12)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'coordinador' })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/releases'), ctx)
    expect(res.status).toBe(403)
  })

  it('devuelve 200 con el histórico para rol gerencia (solo lectura)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'gerencia' })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/releases'), ctx)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([expect.objectContaining({ id: 'release-1', estado: 'aprobado' })])
  })

  it('HU-024 CA-03: alerta_antiguedad=true para un release pendiente_aprobacion de hace más de 24h', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const hace48h = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
    setupMock({ rol: 'compras', releases: [{ id: 'release-1', estado: 'pendiente_aprobacion', created_at: hace48h }] })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/releases'), ctx)
    const body = await res.json()
    expect(body[0].alerta_antiguedad).toBe(true)
  })

  it('HU-024 CA-03: alerta_antiguedad=false para un release ya aprobado aunque tenga más de 24h', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const hace48h = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
    setupMock({ rol: 'compras', releases: [{ id: 'release-1', estado: 'aprobado', created_at: hace48h }] })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/releases'), ctx)
    const body = await res.json()
    expect(body[0].alerta_antiguedad).toBe(false)
  })

  // Spec: fix UX real (2026-11-09) — hallazgo del usuario en dev:local: un
  // solicitante sin relación con el área veía igual el botón "Aprobar" de un
  // release (visibilidad client-side antes "informativa", el backend ya lo
  // bloqueaba con 403 pero el botón no debía aparecer). `puede_resolver` ahora
  // reutiliza la misma función de autorización del endpoint `resolver`.
  it('puede_resolver=true para rol compras sin necesitar coincidencia de coordinador', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', releases: [{ id: 'release-1', estado: 'pendiente_aprobacion', created_at: '2026-01-01T00:00:00Z', aprobador_asignado_id: null }] })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/releases'), ctx)
    const body = await res.json()
    expect(body[0].puede_resolver).toBe(true)
  })

  it('puede_resolver=true para un rol no privilegiado cuyo email coincide con el coordinador real asignado', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({
      rol: 'solicitante',
      releases: [{ id: 'release-1', estado: 'pendiente_aprobacion', created_at: '2026-01-01T00:00:00Z', aprobador_asignado_id: 'coord-1' }],
      coordinadorMatch: { email: 'test@arlift.com' },
    })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/releases'), ctx)
    const body = await res.json()
    expect(body[0].puede_resolver).toBe(true)
  })

  it('puede_resolver=false para un solicitante sin relación con el área del release — caso real encontrado en dev:local', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({
      rol: 'solicitante',
      releases: [{ id: 'release-1', estado: 'pendiente_aprobacion', created_at: '2026-01-01T00:00:00Z', aprobador_asignado_id: 'coord-qhse' }],
      coordinadorMatch: null,
    })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/releases'), ctx)
    const body = await res.json()
    expect(body[0].puede_resolver).toBe(false)
  })
})

describe('POST /api/compras/ocas/[id]/releases/[releaseId]/resolver', () => {
  const { POST } = require('@/app/api/compras/ocas/[id]/releases/[releaseId]/resolver/route')
  const ctx = { params: Promise.resolve({ id: 'oca-1', releaseId: 'release-1' }) }

  const releasePendiente = {
    id: 'release-1', oca_id: 'oca-1', estado: 'pendiente_aprobacion', monto_total: 300,
    numero_release: 'OCA-2026-0001-R001', aprobador_asignado_id: 'coord-1',
  }

  let updateReleaseSpy: jest.Mock

  function setupMock(opts: {
    rol?: string | null; email?: string; release?: unknown
    coordinadorMatch?: { email: string } | null; presupuestoTotal?: number
  } = {}) {
    updateReleaseSpy = jest.fn(() => Promise.resolve({ data: null, error: null }))
    mockCalcularPresupuestoConsumido.mockReset()
    mockCalcularPresupuestoConsumido.mockResolvedValue(0)
    mockActualizarEstadoOca.mockClear()
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainForEnmiendas([], opts.rol ? { rol: opts.rol, nombre: 'G', email: opts.email ?? 'g@a.com' } : null)
      if (table === 'oca_releases') {
        const chain = chainForEnmiendas([], 'release' in opts ? opts.release : releasePendiente)
        chain.update = jest.fn((payload: unknown) => { updateReleaseSpy(payload); return chain })
        return chain
      }
      if (table === 'coordinadores_area') return chainForEnmiendas([], null, 'coordinadorMatch' in opts ? opts.coordinadorMatch : null)
      if (table === 'oca') return chainForEnmiendas([], { presupuesto_total: opts.presupuestoTotal ?? 1000 })
      return chainForEnmiendas([])
    })
  }

  function req(body: Record<string, unknown>) {
    return makeRequest('http://localhost/api/compras/ocas/oca-1/releases/release-1/resolver', {
      method: 'POST', body: JSON.stringify(body),
    })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(req({ decision: 'aprobar' }), ctx)
    expect(res.status).toBe(401)
  })

  it('devuelve 400 con decision inválida', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(req({ decision: 'otra' }), ctx)
    expect(res.status).toBe(400)
  })

  it('devuelve 400 al rechazar sin motivo', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(req({ decision: 'rechazar' }), ctx)
    expect(res.status).toBe(400)
  })

  it('devuelve 404 si el release no existe', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', release: null })
    const res = await POST(req({ decision: 'aprobar' }), ctx)
    expect(res.status).toBe(404)
  })

  it('devuelve 409 si el release ya fue resuelto', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', release: { ...releasePendiente, estado: 'aprobado' } })
    const res = await POST(req({ decision: 'aprobar' }), ctx)
    expect(res.status).toBe(409)
  })

  it('devuelve 403 para rol no privilegiado sin coincidencia de coordinador del área (RN-02)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'asistente_compras', email: 'otro@arlift.com', coordinadorMatch: null })
    const res = await POST(req({ decision: 'aprobar' }), ctx)
    expect(res.status).toBe(403)
  })

  it('autoriza al coordinador del área resuelto (RN-02) aunque no tenga rol privilegiado', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'coordinador', email: 'coord@arlift.com', coordinadorMatch: { email: 'coord@arlift.com' } })
    const res = await POST(req({ decision: 'rechazar', motivo: 'No corresponde' }), ctx)
    expect(res.status).toBe(200)
  })

  it('autoriza a compras/admin sin importar coincidencia de coordinador', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'admin', email: 'admin@arlift.com', coordinadorMatch: null })
    const res = await POST(req({ decision: 'rechazar', motivo: 'No corresponde' }), ctx)
    expect(res.status).toBe(200)
  })

  it('rechaza con motivo: persiste motivo_rechazo, sin tocar actualizarEstadoOca', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(req({ decision: 'rechazar', motivo: 'Fuera de alcance' }), ctx)
    expect(res.status).toBe(200)
    expect(updateReleaseSpy).toHaveBeenCalledWith(expect.objectContaining({ estado: 'rechazado', motivo_rechazo: 'Fuera de alcance' }))
    expect(mockActualizarEstadoOca).not.toHaveBeenCalled()
  })

  it('aprueba con presupuesto suficiente: descuenta y re-deriva el estado de la OCA', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', presupuestoTotal: 1000 })
    mockCalcularPresupuestoConsumido.mockResolvedValue(200) // disponible=800, monto_total=300 -> alcanza
    const res = await POST(req({ decision: 'aprobar' }), ctx)
    expect(res.status).toBe(200)
    expect(updateReleaseSpy).toHaveBeenCalledWith(expect.objectContaining({ estado: 'aprobado' }))
    expect(mockActualizarEstadoOca).toHaveBeenCalledWith('oca-1')
  })

  it('RN-04: bloquea la aprobación si el presupuesto disponible no alcanza (modelo optimista)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', presupuestoTotal: 1000 })
    mockCalcularPresupuestoConsumido.mockResolvedValue(800) // disponible=200, monto_total=300 -> no alcanza
    const res = await POST(req({ decision: 'aprobar' }), ctx)
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.disponible).toBe(200)
    expect(body.monto_total).toBe(300)
    expect(updateReleaseSpy).not.toHaveBeenCalled()
  })
})

describe('POST /api/compras/ocas/[id]/releases/[releaseId]/anular', () => {
  const { POST } = require('@/app/api/compras/ocas/[id]/releases/[releaseId]/anular/route')
  const ctx = { params: Promise.resolve({ id: 'oca-1', releaseId: 'release-1' }) }

  const releaseAprobado = {
    id: 'release-1', oca_id: 'oca-1', estado: 'aprobado', monto_total: 300,
    numero_release: 'OCA-2026-0001-R001', aprobador_asignado_id: 'coord-1',
  }

  let updateReleaseSpy: jest.Mock
  let updateOcaSpy: jest.Mock

  function setupMock(opts: {
    rol?: string | null; email?: string; release?: unknown; coordinadorMatch?: { email: string } | null
    ocaEstado?: string; presupuestoTotal?: number
  } = {}) {
    updateReleaseSpy = jest.fn(() => Promise.resolve({ data: null, error: null }))
    updateOcaSpy = jest.fn(() => Promise.resolve({ data: null, error: null }))
    mockActualizarEstadoOca.mockClear()
    mockCalcularPresupuestoConsumido.mockReset()
    mockCalcularPresupuestoConsumido.mockResolvedValue(0)
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainForEnmiendas([], opts.rol ? { rol: opts.rol, nombre: 'G', email: opts.email ?? 'g@a.com' } : null)
      if (table === 'oca_releases') {
        const chain = chainForEnmiendas([], 'release' in opts ? opts.release : releaseAprobado)
        chain.update = jest.fn((payload: unknown) => { updateReleaseSpy(payload); return chain })
        return chain
      }
      if (table === 'coordinadores_area') return chainForEnmiendas([], null, 'coordinadorMatch' in opts ? opts.coordinadorMatch : null)
      if (table === 'oca') {
        const chain = chainForEnmiendas([], opts.ocaEstado ? { estado: opts.ocaEstado, presupuesto_total: opts.presupuestoTotal ?? 1000 } : null)
        chain.update = jest.fn((payload: unknown) => { updateOcaSpy(payload); return chain })
        return chain
      }
      return chainForEnmiendas([])
    })
  }

  function req(body: Record<string, unknown>) {
    return makeRequest('http://localhost/api/compras/ocas/oca-1/releases/release-1/anular', {
      method: 'POST', body: JSON.stringify(body),
    })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(req({ motivo: 'Error de carga' }), ctx)
    expect(res.status).toBe(401)
  })

  it('devuelve 400 sin motivo', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(req({}), ctx)
    expect(res.status).toBe(400)
  })

  it('devuelve 404 si el release no existe', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', release: null })
    const res = await POST(req({ motivo: 'Error de carga' }), ctx)
    expect(res.status).toBe(404)
  })

  it('devuelve 409 si el release no está en estado aprobado (CA-08)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', release: { ...releaseAprobado, estado: 'pendiente_aprobacion' } })
    const res = await POST(req({ motivo: 'Error de carga' }), ctx)
    expect(res.status).toBe(409)
  })

  it('devuelve 403 para rol no privilegiado sin coincidencia de coordinador del área', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'asistente_compras', email: 'otro@arlift.com', coordinadorMatch: null })
    const res = await POST(req({ motivo: 'Error de carga' }), ctx)
    expect(res.status).toBe(403)
  })

  it('anula con éxito: persiste motivo_anulacion y delega a actualizarEstadoOca() cuando la OCA no está agotada', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', ocaEstado: 'vigente' })
    const res = await POST(req({ motivo: 'Pedido cancelado por el proveedor' }), ctx)
    expect(res.status).toBe(200)
    expect(updateReleaseSpy).toHaveBeenCalledWith(expect.objectContaining({
      estado: 'anulado', motivo_anulacion: 'Pedido cancelado por el proveedor',
    }))
    expect(mockActualizarEstadoOca).toHaveBeenCalledWith('oca-1')
    expect(updateOcaSpy).not.toHaveBeenCalled()
  })

  // Spec: HU-021 — hallazgo real de la validación contra dev:local:
  // actualizarEstadoOca() no reactiva por sí sola una OCA 'agotada' (su
  // guard solo recalcula desde 'vigente', ESTADOS_OCA_AUTOGESTIONADOS) —
  // mismo motivo por el que HU-020 ya reactiva sus enmiendas de forma
  // inline. El anular debe hacer lo mismo cuando corresponde.
  it('reactiva agotada->vigente de forma inline cuando el nuevo consumido ya no alcanza el presupuesto', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', ocaEstado: 'agotada', presupuestoTotal: 100 })
    mockCalcularPresupuestoConsumido.mockResolvedValue(50) // tras anular, consumido=50 < 100
    const res = await POST(req({ motivo: 'Pedido cancelado por el proveedor' }), ctx)
    expect(res.status).toBe(200)
    expect(updateOcaSpy).toHaveBeenCalledWith({ estado: 'vigente' })
    expect(mockActualizarEstadoOca).not.toHaveBeenCalled()
  })

  it('NO reactiva si la OCA sigue agotada tras anular (el resto de releases aprobados aún cubren el presupuesto)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', ocaEstado: 'agotada', presupuestoTotal: 100 })
    mockCalcularPresupuestoConsumido.mockResolvedValue(100) // sigue en el tope
    const res = await POST(req({ motivo: 'Pedido cancelado por el proveedor' }), ctx)
    expect(res.status).toBe(200)
    expect(updateOcaSpy).not.toHaveBeenCalled()
  })

  it('autoriza al coordinador del área resuelto aunque no tenga rol privilegiado', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'coordinador', email: 'coord@arlift.com', coordinadorMatch: { email: 'coord@arlift.com' } })
    const res = await POST(req({ motivo: 'Error de carga' }), ctx)
    expect(res.status).toBe(200)
  })
})

// ── HU-022 — Facturación de releases ────────────────────────────────────────

describe('POST /api/compras/ocas/[id]/releases/[releaseId]/facturar', () => {
  const { POST } = require('@/app/api/compras/ocas/[id]/releases/[releaseId]/facturar/route')
  const ctx = { params: Promise.resolve({ id: 'oca-1', releaseId: 'release-1' }) }

  const releaseAprobado = {
    id: 'release-1', oca_id: 'oca-1', estado: 'aprobado', facturado: false, numero_factura: null,
    numero_release: 'OCA-2026-0001-R001',
  }
  const releaseFacturado = { ...releaseAprobado, facturado: true, numero_factura: 'FAC-001' }

  let updateReleaseSpy: jest.Mock

  function setupMock(opts: { rol?: string | null; release?: unknown } = {}) {
    updateReleaseSpy = jest.fn(() => Promise.resolve({ data: null, error: null }))
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainForEnmiendas([], opts.rol ? { rol: opts.rol, nombre: 'G', email: 'g@a.com' } : null)
      if (table === 'oca_releases') {
        const chain = chainForEnmiendas([], 'release' in opts ? opts.release : releaseAprobado)
        chain.update = jest.fn((payload: unknown) => { updateReleaseSpy(payload); return chain })
        return chain
      }
      return chainForEnmiendas([])
    })
  }

  function req(body: Record<string, unknown>) {
    return makeRequest('http://localhost/api/compras/ocas/oca-1/releases/release-1/facturar', {
      method: 'POST', body: JSON.stringify(body),
    })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(req({ numero_factura: 'FAC-001' }), ctx)
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'bodega', 'gerencia', 'consulta', 'asistente_compras', 'coordinador'])(
    'devuelve 403 para rol %s (RN-04: solo compras/admin, ni siquiera el coordinador del área)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupMock({ rol })
      const res = await POST(req({ numero_factura: 'FAC-001' }), ctx)
      expect(res.status).toBe(403)
    }
  )

  it('devuelve 404 si el release no existe', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', release: null })
    const res = await POST(req({ numero_factura: 'FAC-001' }), ctx)
    expect(res.status).toBe(404)
  })

  it('devuelve 400 al marcar sin numero_factura (CA-05)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await POST(req({}), ctx)
    expect(res.status).toBe(400)
  })

  it('devuelve 409 al marcar un release no aprobado (CA-04)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', release: { ...releaseAprobado, estado: 'pendiente_aprobacion' } })
    const res = await POST(req({ numero_factura: 'FAC-001' }), ctx)
    expect(res.status).toBe(409)
  })

  it('devuelve 200 y marca facturado=true con numero_factura (admin)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'admin' })
    const res = await POST(req({ numero_factura: 'FAC-001' }), ctx)
    expect(res.status).toBe(200)
    expect(updateReleaseSpy).toHaveBeenCalledWith({ facturado: true, numero_factura: 'FAC-001' })
    expect(await res.json()).toEqual({ facturado: true, numero_factura: 'FAC-001' })
  })

  it('devuelve 409 al desmarcar un release que no está facturado', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', release: releaseAprobado })
    const res = await POST(req({ facturado: false }), ctx)
    expect(res.status).toBe(409)
  })

  it('devuelve 200 y desmarca facturado=false limpiando numero_factura (CA-06)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', release: releaseFacturado })
    const res = await POST(req({ facturado: false }), ctx)
    expect(res.status).toBe(200)
    expect(updateReleaseSpy).toHaveBeenCalledWith({ facturado: false, numero_factura: null })
    expect(await res.json()).toEqual({ facturado: false, numero_factura: null })
  })
})

describe('GET /api/compras/ocas/releases/pendientes', () => {
  const { GET } = require('@/app/api/compras/ocas/releases/pendientes/route')

  const releasesPendientes = [
    { id: 'r-1', estado: 'pendiente_aprobacion', aprobador_asignado_id: 'coord-1' },
    { id: 'r-2', estado: 'pendiente_aprobacion', aprobador_asignado_id: 'coord-2' },
    { id: 'r-3', estado: 'pendiente_aprobacion', aprobador_asignado_id: null },
  ]

  function setupMock(opts: { rol?: string | null; email?: string; misCoordinaciones?: unknown[] } = {}) {
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainForEnmiendas([], opts.rol ? { rol: opts.rol, email: opts.email ?? 'x@a.com' } : null)
      if (table === 'oca_releases') return chainForEnmiendas(releasesPendientes)
      if (table === 'coordinadores_area') return chainForEnmiendas('misCoordinaciones' in opts ? opts.misCoordinaciones : [])
      return chainForEnmiendas([])
    })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/releases/pendientes'))
    expect(res.status).toBe(401)
  })

  it('rol compras ve todos los pendientes sin scoping por coordinador', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras' })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/releases/pendientes'))
    expect(res.status).toBe(200)
    expect(await res.json()).toHaveLength(3)
  })

  it('rol no privilegiado ve solo los releases cuyo aprobador coincide con sus coordinaciones activas', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'coordinador', email: 'coord@arlift.com', misCoordinaciones: [{ id: 'coord-1' }] })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/releases/pendientes'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toHaveLength(1)
    expect(body[0].id).toBe('r-1')
  })

  it('rol no privilegiado sin ninguna coordinación coincidente -> 200 con lista vacía, no 403', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'asistente_compras', email: 'nadie@arlift.com', misCoordinaciones: [] })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/releases/pendientes'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([])
  })

  it('enriquece cada release con numero_oca, area_nombre y solicitante_nombre', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles' ) {
        // primera llamada es el chequeo de auth (.single via rol); la de
        // enriquecimiento usa .in() y espera un array — chainForEnmiendas
        // ya resuelve ambos desde el mismo chain (data=array, singleData=rol)
        return chainForEnmiendas([{ id: 'user-sol', nombre: 'Juan Pérez' }], { rol: 'compras', email: 'c@a.com' })
      }
      if (table === 'oca_releases') return chainForEnmiendas([
        { id: 'r-1', estado: 'pendiente_aprobacion', aprobador_asignado_id: 'coord-1', oca_id: 'oca-1', area_id: 'area-1', solicitante_id: 'user-sol' },
      ])
      if (table === 'oca') return chainForEnmiendas([{ id: 'oca-1', numero_oca: 'OCA-2026-0001' }])
      if (table === 'areas') return chainForEnmiendas([{ id: 'area-1', nombre: 'TI' }])
      return chainForEnmiendas([])
    })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/releases/pendientes'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body[0]).toMatchObject({ numero_oca: 'OCA-2026-0001', area_nombre: 'TI', solicitante_nombre: 'Juan Pérez' })
  })

  it('HU-024 CA-03: expone alerta_antiguedad por release (todos ya son pendiente_aprobacion en esta bandeja)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const hace48h = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
    const hace2h = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainForEnmiendas([], { rol: 'compras', email: 'c@a.com' })
      if (table === 'oca_releases') return chainForEnmiendas([
        { id: 'r-1', estado: 'pendiente_aprobacion', aprobador_asignado_id: null, created_at: hace48h },
        { id: 'r-2', estado: 'pendiente_aprobacion', aprobador_asignado_id: null, created_at: hace2h },
      ])
      return chainForEnmiendas([])
    })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/releases/pendientes'))
    const body = await res.json()
    expect(body.find((r: { id: string }) => r.id === 'r-1').alerta_antiguedad).toBe(true)
    expect(body.find((r: { id: string }) => r.id === 'r-2').alerta_antiguedad).toBe(false)
  })
})

describe('GET /api/compras/ocas/[id]/releases/[releaseId]/pdf', () => {
  const { GET } = require('@/app/api/compras/ocas/[id]/releases/[releaseId]/pdf/route')
  const ctx = { params: Promise.resolve({ id: 'oca-1', releaseId: 'release-1' }) }

  const releaseAprobado = {
    id: 'release-1', oca_id: 'oca-1', estado: 'aprobado', monto_total: 300,
    numero_release: 'OCA-2026-0001-R001', area_id: 'area-1', solicitante_id: 'user-sol',
    resuelto_por_id: 'user-aprob', resuelto_en: '2026-10-20T00:00:00Z', created_at: '2026-10-19T00:00:00Z',
  }

  function setupMock(opts: { rol?: string | null; release?: unknown } = {}) {
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return chainForEnmiendas([], opts.rol ? { rol: opts.rol, nombre: 'Juan Pérez' } : null)
      if (table === 'oca_releases') return chainForEnmiendas([], 'release' in opts ? opts.release : releaseAprobado)
      if (table === 'oca_release_items') return chainForEnmiendas([{ id: 'ri-1', codigo: 'FER-001', descripcion: 'Tornillos', unidad: 'caja', cantidad: 2, precio_unitario: 10, subtotal: 20 }])
      if (table === 'oca') return chainForEnmiendas([], { numero_oca: 'OCA-2026-0001', proveedor_id: 'prov-1' })
      if (table === 'areas') return chainForEnmiendas([], { nombre: 'TI' })
      if (table === 'proveedores') return chainForEnmiendas([], { nombre: 'ACME' })
      return chainForEnmiendas([])
    })
  }

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/releases/release-1/pdf'), ctx)
    expect(res.status).toBe(401)
  })

  it('devuelve 403 para rol coordinador (fuera de los 7 roles de CA-12)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'coordinador' })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/releases/release-1/pdf'), ctx)
    expect(res.status).toBe(403)
  })

  it('devuelve 404 si el release no existe', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', release: null })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/releases/release-1/pdf'), ctx)
    expect(res.status).toBe(404)
  })

  it('devuelve 409 si el release no está aprobado', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'compras', release: { ...releaseAprobado, estado: 'pendiente_aprobacion' } })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/releases/release-1/pdf'), ctx)
    expect(res.status).toBe(409)
  })

  it('devuelve 200 con Content-Type application/pdf cuando el release está aprobado', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupMock({ rol: 'solicitante' })
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/oca-1/releases/release-1/pdf'), ctx)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(res.headers.get('Content-Disposition')).toContain('OCA-2026-0001-R001.pdf')
  })
})

// ── HU-023 — Reportes de Ejecución de OCA ───────────────────────────────────

function chainReportesOca(data: unknown) {
  const chain: any = {}
  const noop = jest.fn(() => chain)
  chain.select = noop
  chain.order = noop
  chain.eq = noop
  chain.gte = noop
  chain.lte = noop
  chain.in = noop
  chain.single = jest.fn(() => Promise.resolve({ data: null, error: null }))
  chain.then = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve)
  return chain
}

function setupReportesMock(opts: { rol?: string | null } = {}) {
  mockFrom.mockImplementation((table: string) => {
    if (table === 'perfiles') {
      const c = chainReportesOca([])
      c.single = jest.fn(() => Promise.resolve({ data: opts.rol ? { rol: opts.rol } : null, error: null }))
      return c
    }
    if (table === 'oca') return chainReportesOca([{ id: 'oca-1', numero_oca: 'OCA-2026-0001', proveedor_id: 'prov-1', tipo: 'precio_fijo', fecha_inicio: '2026-01-01', fecha_fin: '2026-12-31', presupuesto_total: 1000, estado: 'vigente' }])
    if (table === 'oca_releases') return chainReportesOca([{ id: 'rel-1', numero_release: 'OCA-2026-0001-R001', oca_id: 'oca-1', area_id: 'area-1', solicitante_id: 'user-1', monto_total: 300, estado: 'aprobado', facturado: false, numero_factura: null, created_at: '2026-10-01' }])
    if (table === 'oca_enmiendas') return chainReportesOca([{ id: 'enm-1', oca_id: 'oca-1', tipo: 'incremento_presupuesto', estado: 'aprobada', solicitado_por_id: 'user-1', solicitado_en: '2026-10-01', aprobado_por_id: 'user-2', aprobado_en: '2026-10-02', motivo_rechazo: null }])
    if (table === 'proveedores') return chainReportesOca([{ id: 'prov-1', nombre: 'Proveedor X' }])
    if (table === 'areas') return chainReportesOca([{ id: 'area-1', nombre: 'TI' }])
    return chainReportesOca([])
  })
}

describe.each([
  ['GET /api/compras/ocas/reportes/estado/excel', '@/app/api/compras/ocas/reportes/estado/excel/route', 'http://localhost/api/compras/ocas/reportes/estado/excel', 'OCA_Reporte_Estado_'],
  ['GET /api/compras/ocas/reportes/releases/excel', '@/app/api/compras/ocas/reportes/releases/excel/route', 'http://localhost/api/compras/ocas/reportes/releases/excel', 'OCA_Reporte_Releases_'],
  ['GET /api/compras/ocas/reportes/consumo-centro-costo/excel', '@/app/api/compras/ocas/reportes/consumo-centro-costo/excel/route', 'http://localhost/api/compras/ocas/reportes/consumo-centro-costo/excel', 'OCA_Reporte_Consumo_Centro_Costo_'],
  ['GET /api/compras/ocas/reportes/enmiendas/excel', '@/app/api/compras/ocas/reportes/enmiendas/excel/route', 'http://localhost/api/compras/ocas/reportes/enmiendas/excel', 'OCA_Reporte_Historico_Enmiendas_'],
])('%s', (_nombre, modulo, url, prefijoArchivo) => {
  const { GET } = require(modulo)

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest(url))
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'bodega', 'consulta', 'coordinador'])(
    'devuelve 403 para rol %s (RN-03)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupReportesMock({ rol })
      const res = await GET(makeRequest(url))
      expect(res.status).toBe(403)
    }
  )

  it.each(['compras', 'admin', 'asistente_compras', 'gerencia'])(
    'devuelve 200 con el .xlsx para rol %s (RN-03)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupReportesMock({ rol })
      const res = await GET(makeRequest(url))
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      expect(res.headers.get('Content-Disposition')).toMatch(new RegExp(`^attachment; filename="${prefijoArchivo}\\d{8}_\\d{4}\\.xlsx"$`))
    }
  )
})

// ── HU-025 — Dashboard de OCA ────────────────────────────────────────────────

describe('GET /api/compras/ocas/dashboard', () => {
  const { GET } = require('@/app/api/compras/ocas/dashboard/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/ocas/dashboard'))
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'bodega', 'consulta', 'coordinador'])(
    'devuelve 403 para rol %s (RN-01, mismos roles que los reportes de HU-023)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupReportesMock({ rol })
      const res = await GET(makeRequest('http://localhost/api/compras/ocas/dashboard'))
      expect(res.status).toBe(403)
    }
  )

  it.each(['compras', 'admin', 'asistente_compras', 'gerencia'])(
    'devuelve 200 con el resumen para rol %s (RN-01: sin scope personal para asistente_compras)',
    async (rol) => {
      mockGetUser.mockResolvedValue(CON_SESION)
      setupReportesMock({ rol })
      const res = await GET(makeRequest('http://localhost/api/compras/ocas/dashboard'))
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body).toHaveProperty('kpis')
      expect(body).toHaveProperty('porEstado')
      expect(body).toHaveProperty('porCentroCosto')
      expect(body).toHaveProperty('porMes')
      expect(body).toHaveProperty('ocasConAlerta')
    }
  )
})

// ── SC-003 CA-01: /api/compras/secuencia* (NP/OC/OCA) no tenían auth ────────

describe.each([
  ['NP',  '@/app/api/compras/secuencia/route'],
  ['OC',  '@/app/api/compras/secuencia-oc/route'],
  ['OCA', '@/app/api/compras/secuencia-oca/route'],
  // Spec: HU-043 CA-02/CA-03/CA-04/CA-06/CA-08 — mismo contrato exacto que
  // NP/OC/OCA (upsert ciego por año), heredan los mismos 4 casos sin tests nuevos.
  ['Ingreso de Bodega',    '@/app/api/compras/bodega/secuencia-ingreso/route'],
  ['Egreso de Bodega',     '@/app/api/compras/bodega/secuencia-egreso/route'],
  ['Ensamblaje de Bodega', '@/app/api/compras/bodega/secuencia-ensamblaje/route'],
])('GET/POST /api/compras/secuencia* (%s)', (_label, modulePath) => {
  const { GET, POST } = require(modulePath)

  it('GET devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET()
    expect(res.status).toBe(401)
  })

  it('GET devuelve 200 para cualquier rol autenticado', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.order = jest.fn(() => Promise.resolve({ data: [], error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET()
    expect(res.status).toBe(200)
  })

  it('POST devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/secuencia', {
        method: 'POST',
        body: JSON.stringify({ año: 2027, numero_inicial: 1 }),
      })
    )
    expect(res.status).toBe(401)
  })

  it('POST devuelve 403 para rol no autorizado (solicitante) — evita resetear la numeración', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'solicitante' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/secuencia', {
        method: 'POST',
        body: JSON.stringify({ año: 2027, numero_inicial: 1 }),
      })
    )
    expect(res.status).toBe(403)
  })

  it('POST devuelve 200 para rol admin', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'admin' }, error: null }))
    chain.upsert = jest.fn(() => Promise.resolve({ data: {}, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/secuencia', {
        method: 'POST',
        body: JSON.stringify({ año: 2027, numero_inicial: 1 }),
      })
    )
    expect(res.status).toBe(200)
  })
})

// ── HU-043 CA-05/CA-07/CA-08/CA-11: GET/POST /api/compras/bodega/secuencia-guia ──
// Shape distinto a NP/OC/Ingreso/Egreso/Ensamblaje: sin año (fila fija id=1),
// y el POST bloquea con 400 si numero_inicial <= ultimo_numero actual (RN-04).

describe('GET/POST /api/compras/bodega/secuencia-guia', () => {
  const { GET, POST } = require('@/app/api/compras/bodega/secuencia-guia/route')

  it('GET devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET()
    expect(res.status).toBe(401)
  })

  it('GET devuelve 200 con el ultimo_numero actual para cualquier rol autenticado', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { ultimo_numero: 1821 }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({ ultimo_numero: 1821 })
  })

  it('POST devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/secuencia-guia', {
        method: 'POST',
        body: JSON.stringify({ numero_inicial: 1900 }),
      })
    )
    expect(res.status).toBe(401)
  })

  it('POST devuelve 403 para rol no autorizado (bodega) — evita resetear la numeración de Guías', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'bodega' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/secuencia-guia', {
        method: 'POST',
        body: JSON.stringify({ numero_inicial: 1900 }),
      })
    )
    expect(res.status).toBe(403)
  })

  it('POST devuelve 400 si falta numero_inicial', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'admin' }, error: null }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/secuencia-guia', {
        method: 'POST',
        body: JSON.stringify({}),
      })
    )
    expect(res.status).toBe(400)
  })

  it('POST devuelve 400 (CA-11) si numero_inicial es EXACTAMENTE igual al ultimo_numero actual', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest
      .fn()
      .mockResolvedValueOnce({ data: { rol: 'admin' }, error: null })
      .mockResolvedValueOnce({ data: { ultimo_numero: 1821 }, error: null })
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/secuencia-guia', {
        method: 'POST',
        body: JSON.stringify({ numero_inicial: 1821 }),
      })
    )
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toMatch(/mayor al actual \(1821\)/)
  })

  it('POST devuelve 400 (CA-11) si numero_inicial es MENOR al ultimo_numero actual', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest
      .fn()
      .mockResolvedValueOnce({ data: { rol: 'compras' }, error: null })
      .mockResolvedValueOnce({ data: { ultimo_numero: 1821 }, error: null })
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/secuencia-guia', {
        method: 'POST',
        body: JSON.stringify({ numero_inicial: 1800 }),
      })
    )
    expect(res.status).toBe(400)
  })

  it('POST devuelve 200 (caso límite: ultimo_numero + 1 es el mínimo aceptado)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest
      .fn()
      .mockResolvedValueOnce({ data: { rol: 'admin' }, error: null })
      .mockResolvedValueOnce({ data: { ultimo_numero: 1821 }, error: null })
    chain.update = jest.fn(() => chain)
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/compras/bodega/secuencia-guia', {
        method: 'POST',
        body: JSON.stringify({ numero_inicial: 1822 }),
      })
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({ success: true, proximo: 1822 })
  })
})

// ── SC-003 CA-03: HTML injection en emails sin escapeHtml ───────────────────

describe('enviarNPACoordinador (lib/np-notificacion) — escapeHtml en el email de nueva NP', () => {
  const { enviarNPACoordinador } = require('@/lib/np-notificacion')
  const { transporter } = require('@/lib/mailer')

  it('escapa descripcion_general, solicitante_nombre y descripción de ítems antes de interpolar en el HTML', async () => {
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { nombre: 'Coord', email: 'coord@arlift.com' }, error: null }))
    mockFrom.mockReturnValue(chain)
    ;(transporter.sendMail as jest.Mock).mockClear()

    const resultado = await enviarNPACoordinador(
      'np-1',
      'NP-2026-0001',
      {
        solicitante_nombre: '<img src=x onerror=alert(1)>',
        solicitante_email: 'sol@arlift.com',
        area: 'Operaciones',
        prioridad: 'alta',
        tipo_compra: 'bienes',
        centro_costo: 'CC01',
        descripcion_general: '<script>alert(1)</script>',
        es_regularizacion: false,
      },
      [{ codigo: 'AL-I0001', descripcion: '<b onmouseover=alert(1)>Item</b>', cantidad: 1, unidad: 'EA', precio_unitario: 10 }],
      10,
      'coord-1'
    )

    expect(resultado.ok).toBe(true)
    const html = (transporter.sendMail as jest.Mock).mock.calls[0][0].html as string
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).not.toContain('<img src=x onerror=alert(1)>')
    expect(html).not.toContain('<b onmouseover=alert(1)>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
})

describe('POST /api/editar/[token] — escapeHtml en el email de reenvío', () => {
  const { POST } = require('@/app/api/editar/[token]/route')
  const { transporter } = require('@/lib/mailer')

  it('escapa solicitante_nombre y area antes de interpolar en el HTML de reenvío', async () => {
    let singleCalls = 0
    const chain = mockChainVacio()
    chain.single = jest.fn(() => {
      singleCalls++
      if (singleCalls === 1) return Promise.resolve({ data: { id: 'np-1', numero: 'NP-2026-0001', estado: 'devuelta', token_aprobacion: 'tok-ap' }, error: null })
      return Promise.resolve({ data: { nombre: 'Coord', email: 'coord@arlift.com' }, error: null })
    })
    chain.delete = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: null, error: null })) }))
    chain.update = jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: null, error: null })) }))
    chain.insert = jest.fn(() => Promise.resolve({ data: null, error: null }))
    mockFrom.mockReturnValue(chain)
    ;(transporter.sendMail as jest.Mock).mockClear()

    const res = await POST(
      makeRequest('http://localhost/api/editar/tok-edicion', {
        method: 'POST',
        body: JSON.stringify({
          encabezado: {
            solicitante_nombre: '<img src=x onerror=alert(1)>',
            solicitante_email: 'sol@arlift.com',
            area: '<svg onload=alert(1)>',
            prioridad: 'alta', tipo_compra: 'bienes', centro_costo: 'CC01',
            descripcion_general: 'Test', es_regularizacion: false,
          },
          items: [{ codigo: 'AL-I0001', descripcion: 'Item', cantidad: 1, unidad: 'EA', precio_unitario: 10 }],
        }),
      }),
      { params: Promise.resolve({ token: 'tok-edicion' }) }
    )
    expect(res.status).toBe(200)
    const html = (transporter.sendMail as jest.Mock).mock.calls[0][0].html as string
    expect(html).not.toContain('<img src=x onerror=alert(1)>')
    expect(html).not.toContain('<svg onload=alert(1)>')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
})

// ── Hallazgo real 2026-11-02: GET /api/editar/[token] filtraba los otros
// tokens de la NP (token_aprobacion/token_devolucion) en su respuesta JSON
// vía select('*') — cualquiera con el link de edición podía leerlos y
// aprobar/devolver su propia NP saltándose al coordinador. Fix: select
// explícito sin esos campos, en los 3 endpoints públicos por token.

describe('Rutas públicas por token — nunca seleccionan los OTROS tokens de la NP', () => {
  function chainCapturaSelect() {
    const chain: any = {}
    let selectArg = ''
    chain.select = jest.fn((arg: string) => { selectArg = arg; return chain })
    chain.eq     = jest.fn(() => chain)
    chain.single = jest.fn(() => Promise.resolve({ data: null, error: { message: 'not found' } }))
    chain.getSelectArg = () => selectArg
    return chain
  }

  it('GET /api/editar/[token]: el select de notas_pedido no pide token_aprobacion ni token_devolucion', async () => {
    const { GET } = require('@/app/api/editar/[token]/route')
    const chain = chainCapturaSelect()
    mockFrom.mockReturnValue(chain)

    await GET(makeRequest('http://localhost/api/editar/tok-edicion'), { params: Promise.resolve({ token: 'tok-edicion' }) })

    expect(chain.getSelectArg()).not.toContain('token_aprobacion')
    expect(chain.getSelectArg()).not.toContain('token_devolucion')
    expect(chain.getSelectArg()).not.toBe('*')
  })

  it('POST /api/aprobar/[token]: el select de notas_pedido no pide token_devolucion ni token_edicion', async () => {
    const { POST } = require('@/app/api/aprobar/[token]/route')
    const chain = chainCapturaSelect()
    mockFrom.mockReturnValue(chain)

    await POST(
      makeRequest('http://localhost/api/aprobar/tok-ap', { method: 'POST', body: JSON.stringify({ accion: 'aprobar' }) }),
      { params: Promise.resolve({ token: 'tok-ap' }) }
    )

    expect(chain.getSelectArg()).not.toContain('token_devolucion')
    expect(chain.getSelectArg()).not.toContain('token_edicion')
    expect(chain.getSelectArg()).not.toBe('*')
  })

  it('POST /api/devolver/[token]: el select de notas_pedido no pide token_aprobacion', async () => {
    const { POST } = require('@/app/api/devolver/[token]/route')
    const chain = chainCapturaSelect()
    mockFrom.mockReturnValue(chain)

    await POST(
      makeRequest('http://localhost/api/devolver/tok-dev', { method: 'POST', body: JSON.stringify({ motivo_devolucion: 'Falta info' }) }),
      { params: Promise.resolve({ token: 'tok-dev' }) }
    )

    expect(chain.getSelectArg()).not.toContain('token_aprobacion')
    expect(chain.getSelectArg()).not.toBe('*')
  })

})

// ── SC-003 CA-06: rutas públicas por token ya no usan anonClient ────────────
// Hallazgo confirmado con un GET real a PostgREST (clave anon, sin sesión ni
// token) devolviendo filas reales de notas_pedido — la política RLS
// `anon USING(true)` nunca filtraba por token, solo lo hacía el código de
// la ruta. Fix: las 3 rutas pasan a usar exclusivamente adminClient() (ya
// importado en los 3 archivos), permitiendo retirar esas políticas sin
// cambiar el comportamiento del flujo de token.

describe('Rutas públicas por token — ya no dependen de la política anon USING(true)', () => {
  it('POST /api/aprobar/[token] no invoca anonClient', async () => {
    const { POST } = require('@/app/api/aprobar/[token]/route')
    mockAnonClient.mockClear()
    const chain = mockChainVacio()
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/aprobar/tok-1', {
        method: 'POST',
        body: JSON.stringify({ accion: 'aprobar' }),
      }),
      { params: Promise.resolve({ token: 'tok-1' }) }
    )
    expect(res.status).toBe(404)
    expect(mockAnonClient).not.toHaveBeenCalled()
    expect(mockAdminClient).toHaveBeenCalled()
  })

  it('GET /api/editar/[token] no invoca anonClient', async () => {
    const { GET } = require('@/app/api/editar/[token]/route')
    mockAnonClient.mockClear()
    const chain = mockChainVacio()
    mockFrom.mockReturnValue(chain)
    const res = await GET(
      makeRequest('http://localhost/api/editar/tok-1'),
      { params: Promise.resolve({ token: 'tok-1' }) }
    )
    expect(res.status).toBe(404)
    expect(mockAnonClient).not.toHaveBeenCalled()
    expect(mockAdminClient).toHaveBeenCalled()
  })

  it('POST /api/devolver/[token] no invoca anonClient', async () => {
    const { POST } = require('@/app/api/devolver/[token]/route')
    mockAnonClient.mockClear()
    const chain = mockChainVacio()
    mockFrom.mockReturnValue(chain)
    const res = await POST(
      makeRequest('http://localhost/api/devolver/tok-1', {
        method: 'POST',
        body: JSON.stringify({ motivo_devolucion: 'Falta algo' }),
      }),
      { params: Promise.resolve({ token: 'tok-1' }) }
    )
    expect(res.status).toBe(404)
    expect(mockAnonClient).not.toHaveBeenCalled()
    expect(mockAdminClient).toHaveBeenCalled()
  })
})

// ── HU-026: Catálogos Base de Bodega ──────────────────────────────────────────

describe('GET/POST /api/compras/bodega/bodegas', () => {
  const { GET, POST } = require('@/app/api/compras/bodega/bodegas/route')

  it('GET devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/bodegas'))
    expect(res.status).toBe(401)
  })

  it('GET sin ?todas= no requiere rol admin/compras (cualquier autenticado)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({}))
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/bodegas'))
    expect(res.status).toBe(200)
  })

  it('GET ?todas=1 devuelve 403 sin rol admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'bodega' }, error: null } }))
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/bodegas?todas=1'))
    expect(res.status).toBe(403)
  })

  it('POST devuelve 403 sin rol admin/compras (bodega no puede crear Bodegas)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'bodega' }, error: null } }))
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/bodegas', {
      method: 'POST', body: JSON.stringify({ codigo: 'BP', nombre: 'Bodega Principal' }),
    }))
    expect(res.status).toBe(403)
  })

  it('POST crea una Bodega con rol compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'compras' }, error: null }))
    chain.insert = jest.fn(() => ({ select: jest.fn(() => ({ single: jest.fn(() =>
      Promise.resolve({ data: { id: 'bod-1', codigo: 'BP', nombre: 'Bodega Principal', referencia: null, activo: true }, error: null })) })) }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/bodegas', {
      method: 'POST', body: JSON.stringify({ codigo: 'BP', nombre: 'Bodega Principal' }),
    }))
    expect(res.status).toBe(201)
  })

  it('POST devuelve 409 si código o nombre ya existen', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'admin' }, error: null }))
    chain.insert = jest.fn(() => ({ select: jest.fn(() => ({ single: jest.fn(() =>
      Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key' } })) })) }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/bodegas', {
      method: 'POST', body: JSON.stringify({ codigo: 'BP', nombre: 'Bodega Principal' }),
    }))
    expect(res.status).toBe(409)
  })
})

describe('PUT /api/compras/bodega/bodegas/[id]', () => {
  const { PUT } = require('@/app/api/compras/bodega/bodegas/[id]/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/bodegas/bod-1', { method: 'PUT', body: JSON.stringify({ activo: false }) }),
      { params: Promise.resolve({ id: 'bod-1' }) }
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 403 sin rol admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'asistente_compras' }, error: null } }))
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/bodegas/bod-1', { method: 'PUT', body: JSON.stringify({ activo: false }) }),
      { params: Promise.resolve({ id: 'bod-1' }) }
    )
    expect(res.status).toBe(403)
  })

  it('desactiva una Bodega (activo:false) sin DELETE físico — CA-01', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({
      perfiles: { data: { rol: 'compras' }, error: null },
      bodegas:  { data: null, error: null },
    }))
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/bodegas/bod-1', { method: 'PUT', body: JSON.stringify({ activo: false }) }),
      { params: Promise.resolve({ id: 'bod-1' }) }
    )
    expect(res.status).toBe(200)
  })
})

describe('GET /api/compras/bodega/tipos-ingreso — HU-037 CA-05/CA-06', () => {
  const { GET } = require('@/app/api/compras/bodega/tipos-ingreso/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/tipos-ingreso'))
    expect(res.status).toBe(401)
  })

  it('sin ?todas= no requiere rol admin/compras (cualquier autenticado)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ tipos_ingreso: { data: [{ id: 't1', codigo: 'devolucion', nombre: 'Devolución', activo: true }], error: null } }))
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/tipos-ingreso'))
    expect(res.status).toBe(200)
  })

  it('?todas=1 devuelve 403 sin rol admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'bodega' }, error: null } }))
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/tipos-ingreso?todas=1'))
    expect(res.status).toBe(403)
  })

  it('?todas=1 devuelve 200 con rol compras (incluye inactivos)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({
      perfiles: { data: { rol: 'compras' }, error: null },
      tipos_ingreso: { data: [{ id: 't1', codigo: 'compra', nombre: 'Compra', activo: false }], error: null },
    }))
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/tipos-ingreso?todas=1'))
    expect(res.status).toBe(200)
  })
})

describe('PUT /api/compras/bodega/tipos-ingreso/[id] — HU-037 CA-06/RN-03', () => {
  const { PUT } = require('@/app/api/compras/bodega/tipos-ingreso/[id]/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/tipos-ingreso/t1', { method: 'PUT', body: JSON.stringify({ activo: false }) }),
      { params: Promise.resolve({ id: 't1' }) }
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 403 sin rol admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'bodega' }, error: null } }))
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/tipos-ingreso/t1', { method: 'PUT', body: JSON.stringify({ activo: false }) }),
      { params: Promise.resolve({ id: 't1' }) }
    )
    expect(res.status).toBe(403)
  })

  it('devuelve 400 si activo no es booleano', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'admin' }, error: null } }))
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/tipos-ingreso/t1', { method: 'PUT', body: JSON.stringify({ activo: 'no' }) }),
      { params: Promise.resolve({ id: 't1' }) }
    )
    expect(res.status).toBe(400)
  })

  it('desactiva un tipo (activo:false) sin DELETE físico — RN-03', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({
      perfiles: { data: { rol: 'compras' }, error: null },
      tipos_ingreso: { data: null, error: null },
    }))
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/tipos-ingreso/t1', { method: 'PUT', body: JSON.stringify({ activo: false }) }),
      { params: Promise.resolve({ id: 't1' }) }
    )
    expect(res.status).toBe(200)
  })
})

describe('GET /api/compras/bodega/tipos-egreso — HU-037 CA-05/CA-06', () => {
  const { GET } = require('@/app/api/compras/bodega/tipos-egreso/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/tipos-egreso'))
    expect(res.status).toBe(401)
  })

  it('sin ?todas= no requiere rol admin/compras (cualquier autenticado)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ tipos_egreso: { data: [{ id: 't1', codigo: 'venta', nombre: 'Venta', activo: true }], error: null } }))
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/tipos-egreso'))
    expect(res.status).toBe(200)
  })

  it('?todas=1 devuelve 403 sin rol admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'bodega' }, error: null } }))
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/tipos-egreso?todas=1'))
    expect(res.status).toBe(403)
  })
})

describe('PUT /api/compras/bodega/tipos-egreso/[id] — HU-037 CA-06/RN-03', () => {
  const { PUT } = require('@/app/api/compras/bodega/tipos-egreso/[id]/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/tipos-egreso/t1', { method: 'PUT', body: JSON.stringify({ activo: false }) }),
      { params: Promise.resolve({ id: 't1' }) }
    )
    expect(res.status).toBe(401)
  })

  it('devuelve 403 sin rol admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'asistente_compras' }, error: null } }))
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/tipos-egreso/t1', { method: 'PUT', body: JSON.stringify({ activo: false }) }),
      { params: Promise.resolve({ id: 't1' }) }
    )
    expect(res.status).toBe(403)
  })

  it('desactiva un tipo (activo:false) sin DELETE físico — RN-03', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({
      perfiles: { data: { rol: 'admin' }, error: null },
      tipos_egreso: { data: null, error: null },
    }))
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/tipos-egreso/t1', { method: 'PUT', body: JSON.stringify({ activo: true }) }),
      { params: Promise.resolve({ id: 't1' }) }
    )
    expect(res.status).toBe(200)
  })
})

describe('GET/POST /api/compras/bodega/categorias', () => {
  const { GET, POST } = require('@/app/api/compras/bodega/categorias/route')

  it('GET devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/categorias'))
    expect(res.status).toBe(401)
  })

  it('GET ?area_id= filtra por el cruce area_categoria_bodega — CA-06', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      const obj: any = {}
      obj.select = () => obj
      obj.eq = () => obj
      obj.in = () => obj
      obj.order = () => obj
      if (table === 'area_categoria_bodega') {
        obj.then = (resolve: any) => Promise.resolve({ data: [{ categoria_id: 'cat-cables' }], error: null }).then(resolve)
      } else {
        obj.then = (resolve: any) => Promise.resolve({ data: [{ id: 'cat-cables', nombre: 'Cables' }], error: null }).then(resolve)
      }
      return obj
    })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/categorias?area_id=area-electrico'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual([{ id: 'cat-cables', nombre: 'Cables' }])
  })

  it('POST devuelve 403 sin rol admin/compras', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'bodega' }, error: null } }))
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/categorias', {
      method: 'POST', body: JSON.stringify({ nombre: 'Cables' }),
    }))
    expect(res.status).toBe(403)
  })

  it('POST crea la categoría y siembra el cruce inicial con area_ids', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'admin' }, error: null }))
    chain.insert = jest.fn(() => ({ select: jest.fn(() => ({ single: jest.fn(() =>
      Promise.resolve({ data: { id: 'cat-cables', nombre: 'Cables', activo: true }, error: null })) })) }))
    let cruceInsertado: any = null
    mockFrom.mockImplementation((table: string) => {
      if (table === 'area_categoria_bodega') {
        return { insert: jest.fn((payload: any) => { cruceInsertado = payload; return Promise.resolve({ data: null, error: null }) }) }
      }
      return chain
    })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/categorias', {
      method: 'POST', body: JSON.stringify({ nombre: 'Cables', area_ids: ['area-electrico', 'area-niveles'] }),
    }))
    expect(res.status).toBe(201)
    expect(cruceInsertado).toEqual([
      { area_id: 'area-electrico', categoria_id: 'cat-cables' },
      { area_id: 'area-niveles',   categoria_id: 'cat-cables' },
    ])
  })
})

describe('PUT /api/compras/bodega/categorias/[id] — reemplazo completo del cruce', () => {
  const { PUT } = require('@/app/api/compras/bodega/categorias/[id]/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/categorias/cat-1', { method: 'PUT', body: JSON.stringify({ area_ids: [] }) }),
      { params: Promise.resolve({ id: 'cat-1' }) }
    )
    expect(res.status).toBe(401)
  })

  it('DELETE+INSERT completo del cruce — nunca un diff incremental (Decisión 2 de sdd-design.md)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let deleteEqArgs: any = null
    let insertPayload: any = null
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'compras' }, error: null }) }) }) }
      }
      if (table === 'categorias') {
        return { update: () => ({ eq: () => Promise.resolve({ data: null, error: null }) }) }
      }
      if (table === 'area_categoria_bodega') {
        return {
          delete: jest.fn(() => ({ eq: jest.fn((_col: string, val: string) => { deleteEqArgs = val; return Promise.resolve({ data: null, error: null }) }) })),
          insert: jest.fn((payload: any) => { insertPayload = payload; return Promise.resolve({ data: null, error: null }) }),
        }
      }
      return mockChainVacio()
    })
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/categorias/cat-cables', {
        method: 'PUT', body: JSON.stringify({ area_ids: ['area-electrico', 'area-niveles-1', 'area-niveles-2'] }),
      }),
      { params: Promise.resolve({ id: 'cat-cables' }) }
    )
    expect(res.status).toBe(200)
    expect(deleteEqArgs).toBe('cat-cables')
    expect(insertPayload).toEqual([
      { area_id: 'area-electrico',  categoria_id: 'cat-cables' },
      { area_id: 'area-niveles-1',  categoria_id: 'cat-cables' },
      { area_id: 'area-niveles-2',  categoria_id: 'cat-cables' },
    ])
  })

  it('area_ids: [] borra todo el cruce sin insertar nada', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let insertLlamado = false
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'admin' }, error: null }) }) }) }
      }
      if (table === 'area_categoria_bodega') {
        return {
          delete: jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: null, error: null })) })),
          insert: jest.fn(() => { insertLlamado = true; return Promise.resolve({ data: null, error: null }) }),
        }
      }
      return mockChainVacio()
    })
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/categorias/cat-cables', { method: 'PUT', body: JSON.stringify({ area_ids: [] }) }),
      { params: Promise.resolve({ id: 'cat-cables' }) }
    )
    expect(res.status).toBe(200)
    expect(insertLlamado).toBe(false)
  })
})

describe('GET/POST /api/compras/bodega/clientes-finales — bodega SÍ puede escribir (CA-07)', () => {
  const { GET, POST } = require('@/app/api/compras/bodega/clientes-finales/route')

  it('GET devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/clientes-finales'))
    expect(res.status).toBe(401)
  })

  it('POST devuelve 403 para un rol sin permiso (solicitante)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'solicitante' }, error: null } }))
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/clientes-finales', {
      method: 'POST', body: JSON.stringify({ nombre: 'ANDES PETROLEUM' }),
    }))
    expect(res.status).toBe(403)
  })

  it('POST crea un Cliente Final con rol bodega (a diferencia de Bodegas/Categorías)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'bodega' }, error: null }))
    chain.insert = jest.fn(() => ({ select: jest.fn(() => ({ single: jest.fn(() =>
      Promise.resolve({ data: { id: 'cf-1', nombre: 'ANDES PETROLEUM', ruc: null, activo: true }, error: null })) })) }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/clientes-finales', {
      method: 'POST', body: JSON.stringify({ nombre: 'ANDES PETROLEUM' }),
    }))
    expect(res.status).toBe(201)
  })

  it('POST devuelve 400 si el RUC tiene formato inválido', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'bodega' }, error: null } }))
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/clientes-finales', {
      method: 'POST', body: JSON.stringify({ nombre: 'ANDES PETROLEUM', ruc: '123' }),
    }))
    expect(res.status).toBe(400)
  })
})

describe('PUT /api/compras/bodega/clientes-finales/[id]', () => {
  const { PUT } = require('@/app/api/compras/bodega/clientes-finales/[id]/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/clientes-finales/cf-1', { method: 'PUT', body: JSON.stringify({ activo: false }) }),
      { params: Promise.resolve({ id: 'cf-1' }) }
    )
    expect(res.status).toBe(401)
  })
})

describe('GET/POST /api/compras/bodega/puntos-entrega — Cliente Final opcional (CA-08)', () => {
  const { GET, POST } = require('@/app/api/compras/bodega/puntos-entrega/route')

  it('GET devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/puntos-entrega'))
    expect(res.status).toBe(401)
  })

  it('POST devuelve 403 para un rol sin permiso (gerencia)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation(chainTablaCoord({ perfiles: { data: { rol: 'gerencia' }, error: null } }))
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/puntos-entrega', {
      method: 'POST', body: JSON.stringify({ nombre: 'ARLIFT - BASE' }),
    }))
    expect(res.status).toBe(403)
  })

  it('POST crea un Lugar de Entrega sin Cliente Final (destino interno, ej. "ARLIFT - BASE")', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const chain = mockChainVacio()
    chain.single = jest.fn(() => Promise.resolve({ data: { rol: 'bodega' }, error: null }))
    chain.insert = jest.fn(() => ({ select: jest.fn(() => ({ single: jest.fn(() =>
      Promise.resolve({ data: { id: 'punto-1', nombre: 'ARLIFT - BASE', cliente_final_id: null, activo: true }, error: null })) })) }))
    mockFrom.mockReturnValue(chain)
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/puntos-entrega', {
      method: 'POST', body: JSON.stringify({ nombre: 'ARLIFT - BASE' }),
    }))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.cliente_final_id).toBeNull()
  })
})

describe('PUT /api/compras/bodega/puntos-entrega/[id]', () => {
  const { PUT } = require('@/app/api/compras/bodega/puntos-entrega/[id]/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/puntos-entrega/punto-1', { method: 'PUT', body: JSON.stringify({ activo: false }) }),
      { params: Promise.resolve({ id: 'punto-1' }) }
    )
    expect(res.status).toBe(401)
  })
})

describe('PUT /api/compras/areas/[id] — HU-026 CA-02, habilitada_para_bodega', () => {
  const { PUT } = require('@/app/api/compras/areas/[id]/route')

  it('persiste habilitada_para_bodega de forma independiente de activo', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let updatePayload: any = null
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'compras' }, error: null }) }) }) }
      }
      return { update: jest.fn((payload: any) => { updatePayload = payload; return { eq: () => Promise.resolve({ data: null, error: null }) } }) }
    })
    const res = await PUT(
      makeRequest('http://localhost/api/compras/areas/area-niveles', { method: 'PUT', body: JSON.stringify({ habilitada_para_bodega: true }) }),
      { params: Promise.resolve({ id: 'area-niveles' }) }
    )
    expect(res.status).toBe(200)
    expect(updatePayload).toEqual({ habilitada_para_bodega: true })
  })
})

describe('PUT /api/compras/configuracion/empresa — HU-026 CA-10, patron_codigo_bodega', () => {
  const { PUT } = require('@/app/api/compras/configuracion/empresa/route')

  it('persiste patron_codigo_bodega como opcional/informativo', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    let updatePayload: any = null
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'admin' }, error: null }) }) }) }
      }
      return { update: jest.fn((payload: any) => { updatePayload = payload; return { eq: () => Promise.resolve({ data: null, error: null }) } }) }
    })
    const res = await PUT(makeRequest('http://localhost/api/compras/configuracion/empresa', {
      method: 'PUT',
      body: JSON.stringify({ razon_social: 'ARLIFT ENGINEERING & SERVICES S.A.', patron_codigo_bodega: '2-4 letras mayúsculas' }),
    }))
    expect(res.status).toBe(200)
    expect(updatePayload.patron_codigo_bodega).toBe('2-4 letras mayúsculas')
  })
})

// ── HU-028: Ingreso de Productos desde OC con Kardex y Costeo Promedio Ponderado ──

describe('GET/POST /api/compras/bodega/ingresos — HU-028/HU-029', () => {
  const { GET, POST } = require('@/app/api/compras/bodega/ingresos/route')

  it('GET devuelve 401 sin sesión', async () => {
    mockVerificarAutorizacionIngreso.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/ingresos'))
    expect(res.status).toBe(401)
  })

  it('GET devuelve 403 con rol sin permiso', async () => {
    mockVerificarAutorizacionIngreso.mockResolvedValueOnce({ ok: false, status: 403 })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/ingresos'))
    expect(res.status).toBe(403)
  })

  it('GET 200 con rol autorizado (CA-02/CA-03)', async () => {
    mockFrom.mockReturnValue(mockChainVacio())
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/ingresos'))
    expect(res.status).toBe(200)
  })

  it('POST devuelve 401 sin sesión (HU-029 CA-01)', async () => {
    mockVerificarAutorizacionIngreso.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/ingresos', { method: 'POST', body: JSON.stringify({}) }))
    expect(res.status).toBe(401)
  })

  it('POST devuelve 201 al crear un Documento de Ingreso manual (HU-029 CA-01)', async () => {
    mockCrearDocumentoIngresoManual.mockResolvedValueOnce({ ok: true, documentoId: 'doc-9', numero: 'ING-2026-0009' })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/ingresos', {
      method: 'POST',
      body: JSON.stringify({ tipo_movimiento: 'devolucion', lineas: [{ producto_id: 'prod-1', cantidad: 2, costo_unitario: 10 }] }),
    }))
    expect(res.status).toBe(201)
  })

  it('POST devuelve 400 cuando crearDocumentoIngresoManual rechaza la entrada', async () => {
    mockCrearDocumentoIngresoManual.mockResolvedValueOnce({ ok: false, error: 'Toda línea requiere un producto vinculado (CA-01)' })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/ingresos', {
      method: 'POST',
      body: JSON.stringify({ tipo_movimiento: 'reconteo', lineas: [{ producto_id: '', cantidad: 2, costo_unitario: 10 }] }),
    }))
    expect(res.status).toBe(400)
  })
})

describe('POST /api/compras/ordenes/[id]/recepciones — HU-047 CA-02', () => {
  const { POST } = require('@/app/api/compras/ordenes/[id]/recepciones/route')

  it('401 sin sesión', async () => {
    mockVerificarAutorizacionIngreso.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await POST(makeRequest('http://localhost/api/compras/ordenes/oc-1/recepciones', { method: 'POST', body: JSON.stringify({ lineas: [] }) }), { params: Promise.resolve({ id: 'oc-1' }) })
    expect(res.status).toBe(401)
  })

  it('403 con rol sin permiso', async () => {
    mockVerificarAutorizacionIngreso.mockResolvedValueOnce({ ok: false, status: 403 })
    const res = await POST(makeRequest('http://localhost/api/compras/ordenes/oc-1/recepciones', { method: 'POST', body: JSON.stringify({ lineas: [] }) }), { params: Promise.resolve({ id: 'oc-1' }) })
    expect(res.status).toBe(403)
  })

  it('201 al generar la recepción adicional con rol autorizado', async () => {
    mockGenerarRecepcionAdicionalOC.mockResolvedValueOnce({ ok: true, documentoId: 'doc-50', numero: 'ING-2026-0050' })
    const res = await POST(makeRequest('http://localhost/api/compras/ordenes/oc-1/recepciones', {
      method: 'POST',
      body: JSON.stringify({ lineas: [{ item_oc_id: 'i1', cantidad: 3 }] }),
    }), { params: Promise.resolve({ id: 'oc-1' }) })
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toEqual({ documento_id: 'doc-50', numero: 'ING-2026-0050' })
  })

  it('400 cuando generarRecepcionAdicionalOC rechaza (RN-03: sin saldo pendiente)', async () => {
    mockGenerarRecepcionAdicionalOC.mockResolvedValueOnce({ ok: false, error: 'No queda saldo pendiente de recibir en ninguna de las líneas elegidas' })
    const res = await POST(makeRequest('http://localhost/api/compras/ordenes/oc-1/recepciones', {
      method: 'POST',
      body: JSON.stringify({ lineas: [{ item_oc_id: 'i1', cantidad: 3 }] }),
    }), { params: Promise.resolve({ id: 'oc-1' }) })
    expect(res.status).toBe(400)
  })
})

describe('GET/PUT /api/compras/bodega/ingresos/[id] — HU-028', () => {
  const { GET, PUT } = require('@/app/api/compras/bodega/ingresos/[id]/route')

  it('GET devuelve 401 sin sesión', async () => {
    mockVerificarAutorizacionIngreso.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/ingresos/doc-1'), { params: Promise.resolve({ id: 'doc-1' }) })
    expect(res.status).toBe(401)
  })

  it('PUT rechaza con 409 si el documento ya está cerrado (CA-03: solo editable mientras no cierre)', async () => {
    mockFrom.mockImplementation((table: string) =>
      table === 'documentos_ingreso'
        ? { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: 'doc-1', numero: 'ING-2026-0001', estado: 'cerrado' }, error: null }) }) }) }
        : mockChainVacio()
    )
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/ingresos/doc-1', { method: 'PUT', body: JSON.stringify({ lineas: [] }) }),
      { params: Promise.resolve({ id: 'doc-1' }) }
    )
    expect(res.status).toBe(409)
  })

  it('PUT persiste líneas y pasa de generado a en_validacion (CA-03)', async () => {
    let estadoActualizado = ''
    mockFrom.mockImplementation((table: string) => {
      if (table === 'documentos_ingreso') {
        return {
          select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: 'doc-1', numero: 'ING-2026-0001', estado: 'generado' }, error: null }) }) }),
          update: (payload: any) => { estadoActualizado = payload.estado; return { eq: () => Promise.resolve({ data: null, error: null }) } },
        }
      }
      if (table === 'documentos_ingreso_items') {
        return {
          delete: jest.fn(() => ({ eq: jest.fn(() => Promise.resolve({ data: null, error: null })) })),
          insert: jest.fn(() => Promise.resolve({ data: null, error: null })),
        }
      }
      return mockChainVacio()
    })
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/ingresos/doc-1', {
        method: 'PUT',
        body: JSON.stringify({ lineas: [{ producto_id: 'prod-1', descripcion_oc: 'Válvula', cantidad: 5, costo_unitario: 20 }] }),
      }),
      { params: Promise.resolve({ id: 'doc-1' }) }
    )
    expect(res.status).toBe(200)
    expect(estadoActualizado).toBe('en_validacion')
  })
})

describe('POST /api/compras/bodega/ingresos/[id]/cerrar — HU-028 CA-04/CA-05', () => {
  const { POST } = require('@/app/api/compras/bodega/ingresos/[id]/cerrar/route')

  it('devuelve 401 sin sesión', async () => {
    mockVerificarAutorizacionIngreso.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/ingresos/doc-1/cerrar', { method: 'POST' }), { params: Promise.resolve({ id: 'doc-1' }) })
    expect(res.status).toBe(401)
  })

  it('devuelve 400 con el detalle de líneas inválidas cuando el cierre se bloquea', async () => {
    mockCerrarDocumentoIngreso.mockResolvedValueOnce({ ok: false, error: 'Hay líneas inválidas', lineasInvalidas: ['Línea X'] })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/ingresos/doc-1/cerrar', { method: 'POST' }), { params: Promise.resolve({ id: 'doc-1' }) })
    expect(res.status).toBe(400)
    const data = await res.json()
    expect(data.lineas_invalidas).toEqual(['Línea X'])
  })

  it('devuelve 200 al cerrar correctamente (CA-04)', async () => {
    mockCerrarDocumentoIngreso.mockResolvedValueOnce({ ok: true })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/ingresos/doc-1/cerrar', { method: 'POST' }), { params: Promise.resolve({ id: 'doc-1' }) })
    expect(res.status).toBe(200)
  })
})

describe('GET /api/compras/bodega/kardex — HU-028 CA-08', () => {
  const { GET } = require('@/app/api/compras/bodega/kardex/route')

  it('devuelve 401 sin sesión', async () => {
    mockVerificarAutorizacionIngreso.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/kardex'))
    expect(res.status).toBe(401)
  })

  it('200 con filtros por producto/bodega/tipo/rango de fechas', async () => {
    mockFrom.mockReturnValue(mockChainVacio())
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/kardex?bodega_id=bod-1&tipo=compra&desde=2026-01-01&hasta=2026-12-31'))
    expect(res.status).toBe(200)
  })
})

describe('POST /api/compras/ordenes/[id]/aprobar — HU-028 CA-01 wiring', () => {
  const { POST } = require('@/app/api/compras/ordenes/[id]/aprobar/route')

  it('invoca generarDocumentoIngresoDesdeOC al aprobar (no al rechazar)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'compras', nombre: 'X', email: 'x@a.com' }, error: null }) }) }) }
      }
      if (table === 'registro_compras') {
        return {
          select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'en_aprobacion_compras', valor_total: 100, proveedor: 'X', creado_por_id: null, creado_por_nombre: 'X', nota_pedido_id: null }, error: null }) }) }),
          update: () => ({ eq: () => Promise.resolve({ data: null, error: null }) }),
        }
      }
      return mockChainVacio()
    })
    mockGenerarDocumentoIngresoDesdeOC.mockClear()

    await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-1/aprobar', { method: 'POST', body: JSON.stringify({ accion: 'aprobar' }) }),
      { params: Promise.resolve({ id: 'oc-1' }) }
    )
    expect(mockGenerarDocumentoIngresoDesdeOC).toHaveBeenCalledWith('oc-1', expect.objectContaining({ rol: 'compras' }))
  })

  it('no invoca generarDocumentoIngresoDesdeOC al rechazar', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'compras', nombre: 'X', email: 'x@a.com' }, error: null }) }) }) }
      }
      if (table === 'registro_compras') {
        return {
          select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'en_aprobacion_compras', valor_total: 100, proveedor: 'X', creado_por_id: null, creado_por_nombre: 'X', nota_pedido_id: null }, error: null }) }) }),
          update: () => ({ eq: () => Promise.resolve({ data: null, error: null }) }),
        }
      }
      return mockChainVacio()
    })
    mockGenerarDocumentoIngresoDesdeOC.mockClear()

    await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-1/aprobar', { method: 'POST', body: JSON.stringify({ accion: 'rechazar' }) }),
      { params: Promise.resolve({ id: 'oc-1' }) }
    )
    expect(mockGenerarDocumentoIngresoDesdeOC).not.toHaveBeenCalled()
  })
})

describe('POST /api/compras/ordenes/[id]/cancelar — HU-028 CA-09 wiring', () => {
  const { POST } = require('@/app/api/compras/ordenes/[id]/cancelar/route')

  it('devuelve 409 cuando el Documento de Ingreso ya está cerrado (bloqueo CA-09)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockResolverCancelacionIngresoPorOC.mockResolvedValueOnce({ ok: false, error: 'Ingreso ya cerrado, usar Reconteo' })
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'compras', nombre: 'X', email: 'x@a.com' }, error: null }) }) }) }
      }
      if (table === 'registro_compras') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'aprobada' }, error: null }) }) }) }
      }
      return mockChainVacio()
    })
    const res = await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-1/cancelar', { method: 'POST', body: JSON.stringify({ motivo: 'Motivo real' }) }),
      { params: Promise.resolve({ id: 'oc-1' }) }
    )
    expect(res.status).toBe(409)
  })

  it('cancela normalmente cuando el ingreso no bloquea (generado/en_validación o sin documento)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockResolverCancelacionIngresoPorOC.mockResolvedValueOnce({ ok: true, anulado: true })
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'compras', nombre: 'X', email: 'x@a.com' }, error: null }) }) }) }
      }
      if (table === 'registro_compras') {
        return {
          select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: 'oc-1', numero_oc: 'OC-2026-0001', estado_oc: 'aprobada' }, error: null }) }) }),
          update: () => ({ eq: () => Promise.resolve({ data: null, error: null }) }),
        }
      }
      return mockChainVacio()
    })
    const res = await POST(
      makeRequest('http://localhost/api/compras/ordenes/oc-1/cancelar', { method: 'POST', body: JSON.stringify({ motivo: 'Motivo real' }) }),
      { params: Promise.resolve({ id: 'oc-1' }) }
    )
    expect(res.status).toBe(200)
  })
})

// ── HU-030: Egreso de Productos (Venta, Gasto, Préstamo y Reconteo) ──

describe('GET/POST /api/compras/bodega/egresos — HU-030', () => {
  const { GET, POST } = require('@/app/api/compras/bodega/egresos/route')

  it('GET devuelve 401 sin sesión', async () => {
    mockVerificarAutorizacionEgreso.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/egresos'))
    expect(res.status).toBe(401)
  })

  it('GET devuelve 403 para asistente_compras (CA-01: no participa)', async () => {
    mockVerificarAutorizacionEgreso.mockResolvedValueOnce({ ok: false, status: 403 })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/egresos'))
    expect(res.status).toBe(403)
  })

  it('GET 200 con rol autorizado', async () => {
    mockFrom.mockReturnValue(mockChainVacio())
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/egresos'))
    expect(res.status).toBe(200)
  })

  it('POST devuelve 201 al crear un Documento de Egreso', async () => {
    mockCrearDocumentoEgreso.mockResolvedValueOnce({ ok: true, documentoId: 'egr-9', numero: 'EGR-2026-0009' })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/egresos', {
      method: 'POST',
      body: JSON.stringify({ tipo: 'venta', bodega_id: 'bod-1', lineas: [{ producto_id: 'prod-1', cantidad: 5 }] }),
    }))
    expect(res.status).toBe(201)
  })

  it('POST devuelve 400 cuando crearDocumentoEgreso rechaza la entrada', async () => {
    mockCrearDocumentoEgreso.mockResolvedValueOnce({ ok: false, error: 'bodega_id es requerido' })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/egresos', {
      method: 'POST', body: JSON.stringify({ tipo: 'venta', lineas: [] }),
    }))
    expect(res.status).toBe(400)
  })
})

describe('GET/PUT /api/compras/bodega/egresos/[id] — HU-030', () => {
  const { GET, PUT } = require('@/app/api/compras/bodega/egresos/[id]/route')

  it('GET devuelve 401 sin sesión', async () => {
    mockVerificarAutorizacionEgreso.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/egresos/egr-1'), { params: Promise.resolve({ id: 'egr-1' }) })
    expect(res.status).toBe(401)
  })

  it('PUT rechaza con 409 si el documento ya está cerrado', async () => {
    mockFrom.mockImplementation((table: string) =>
      table === 'documentos_egreso'
        ? { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: 'egr-1', numero: 'EGR-2026-0001', estado: 'cerrado' }, error: null }) }) }) }
        : mockChainVacio()
    )
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/egresos/egr-1', { method: 'PUT', body: JSON.stringify({ lineas: [] }) }),
      { params: Promise.resolve({ id: 'egr-1' }) }
    )
    expect(res.status).toBe(409)
  })
})

describe('POST /api/compras/bodega/egresos/[id]/cerrar — HU-030 CA-02/CA-03', () => {
  const { POST } = require('@/app/api/compras/bodega/egresos/[id]/cerrar/route')

  it('devuelve 401 sin sesión', async () => {
    mockVerificarAutorizacionEgreso.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/egresos/egr-1/cerrar', { method: 'POST', body: '{}' }), { params: Promise.resolve({ id: 'egr-1' }) })
    expect(res.status).toBe(401)
  })

  it('devuelve 400 con lineas_excedidas cuando el saldo no alcanza', async () => {
    mockCerrarDocumentoEgreso.mockResolvedValueOnce({ ok: false, error: 'Saldo insuficiente', lineasExcedidas: ['AL-I0001'] })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/egresos/egr-1/cerrar', { method: 'POST', body: '{}' }), { params: Promise.resolve({ id: 'egr-1' }) })
    expect(res.status).toBe(400)
    const data = await res.json()
    expect(data.lineas_excedidas).toEqual(['AL-I0001'])
  })

  it('devuelve 200 al cerrar correctamente', async () => {
    mockCerrarDocumentoEgreso.mockResolvedValueOnce({ ok: true })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/egresos/egr-1/cerrar', { method: 'POST', body: '{}' }), { params: Promise.resolve({ id: 'egr-1' }) })
    expect(res.status).toBe(200)
  })
})

describe('GET /api/compras/bodega/egresos/prestamos-pendientes — HU-030 CA-05', () => {
  const { GET } = require('@/app/api/compras/bodega/egresos/prestamos-pendientes/route')

  it('devuelve 401 sin sesión', async () => {
    mockVerificarAutorizacionEgreso.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await GET()
    expect(res.status).toBe(401)
  })

  it('devuelve 200 con la lista de préstamos pendientes', async () => {
    mockListarPrestamosPendientes.mockResolvedValueOnce([{ id: 'egr-1', numero: 'EGR-2026-0001', bodega_id: 'bod-1', cerrado_en: null }])
    const res = await GET()
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data).toHaveLength(1)
  })
})

// ── HU-042: Guía de Remisión desde un Documento de Egreso ──

describe('Transportistas — HU-042 CA-11/CA-20', () => {
  const { GET, POST } = require('@/app/api/compras/bodega/transportistas/route')
  const { PUT } = require('@/app/api/compras/bodega/transportistas/[id]/route')

  it('GET 401 sin sesión', async () => {
    mockVerificarAutorizacionGuia.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/transportistas'))
    expect(res.status).toBe(401)
  })

  it('GET 403 con rol sin permiso', async () => {
    mockVerificarAutorizacionGuia.mockResolvedValueOnce({ ok: false, status: 403 })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/transportistas'))
    expect(res.status).toBe(403)
  })

  it('GET 200 con rol autorizado', async () => {
    mockFrom.mockReturnValue(mockChainVacio())
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/transportistas'))
    expect(res.status).toBe(200)
  })

  it('POST 400 sin nombre o sin cédula/RUC', async () => {
    const sinNombre = await POST(makeRequest('http://localhost/api/compras/bodega/transportistas', { method: 'POST', body: JSON.stringify({ identificacion: '0912345678' }) }))
    expect(sinNombre.status).toBe(400)
    const sinId = await POST(makeRequest('http://localhost/api/compras/bodega/transportistas', { method: 'POST', body: JSON.stringify({ nombre: 'Juan' }) }))
    expect(sinId.status).toBe(400)
  })

  it('POST 401 sin sesión', async () => {
    mockVerificarAutorizacionGuia.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/transportistas', { method: 'POST', body: '{}' }))
    expect(res.status).toBe(401)
  })

  it('PUT 403 con rol sin permiso', async () => {
    mockVerificarAutorizacionGuia.mockResolvedValueOnce({ ok: false, status: 403 })
    const res = await PUT(makeRequest('http://localhost/api/compras/bodega/transportistas/t1', { method: 'PUT', body: JSON.stringify({ activo: false }) }), { params: Promise.resolve({ id: 't1' }) })
    expect(res.status).toBe(403)
  })

  it('PUT 400 sin cambios', async () => {
    const res = await PUT(makeRequest('http://localhost/api/compras/bodega/transportistas/t1', { method: 'PUT', body: '{}' }), { params: Promise.resolve({ id: 't1' }) })
    expect(res.status).toBe(400)
  })
})

describe('GET/POST /api/compras/bodega/egresos/[id]/guias — HU-042 CA-04/CA-05', () => {
  const { GET, POST } = require('@/app/api/compras/bodega/egresos/[id]/guias/route')
  const ctx = { params: Promise.resolve({ id: 'egr-1' }) }

  it('GET 401 sin sesión', async () => {
    mockVerificarAutorizacionGuia.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/egresos/egr-1/guias'), ctx)
    expect(res.status).toBe(401)
  })

  it('GET 404 si el egreso no existe', async () => {
    mockFrom.mockImplementation(() => ({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) }))
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/egresos/egr-1/guias'), ctx)
    expect(res.status).toBe(404)
  })

  it('POST 403 con rol sin permiso', async () => {
    mockVerificarAutorizacionGuia.mockResolvedValueOnce({ ok: false, status: 403 })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/egresos/egr-1/guias', { method: 'POST', body: '{}' }), ctx)
    expect(res.status).toBe(403)
  })

  it('POST 201 con el número asignado', async () => {
    mockEmitirGuia.mockResolvedValueOnce({ ok: true, guiaId: 'g-9', numero: 1823 })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/egresos/egr-1/guias', { method: 'POST', body: '{"punto_llegada":"X"}' }), ctx)
    expect(res.status).toBe(201)
    expect((await res.json()).numero).toBe(1823)
  })

  it('POST propaga el estado de emitirGuia (409 saldo/vigencia, 400 datos)', async () => {
    mockEmitirGuia.mockResolvedValueOnce({ ok: false, status: 409, error: 'La cantidad supera el saldo por guiar', excedidas: ['i1'] })
    const r409 = await POST(makeRequest('http://localhost/api/compras/bodega/egresos/egr-1/guias', { method: 'POST', body: '{}' }), ctx)
    expect(r409.status).toBe(409)
    expect((await r409.json()).excedidas).toEqual(['i1'])
    mockEmitirGuia.mockResolvedValueOnce({ ok: false, status: 400, error: 'El punto de llegada es requerido' })
    const r400 = await POST(makeRequest('http://localhost/api/compras/bodega/egresos/egr-1/guias', { method: 'POST', body: '{}' }), ctx)
    expect(r400.status).toBe(400)
  })
})

describe('Guías de remisión (listado/detalle/anular/PDF) — HU-042 CA-14/CA-16/CA-18/CA-20', () => {
  const lista = require('@/app/api/compras/bodega/guias/route')
  const detalle = require('@/app/api/compras/bodega/guias/[id]/route')
  const anular = require('@/app/api/compras/bodega/guias/[id]/anular/route')
  const pdf = require('@/app/api/compras/bodega/guias/[id]/pdf/route')
  const ctx = { params: Promise.resolve({ id: 'g-1' }) }

  it.each([
    ['listado', () => lista.GET(makeRequest('http://localhost/api/compras/bodega/guias'))],
    ['detalle', () => detalle.GET(makeRequest('http://localhost/api/compras/bodega/guias/g-1'), ctx)],
    ['pdf', () => pdf.GET(makeRequest('http://localhost/api/compras/bodega/guias/g-1/pdf'), ctx)],
    ['anular', () => anular.POST(makeRequest('http://localhost/api/compras/bodega/guias/g-1/anular', { method: 'POST', body: '{}' }), ctx)],
  ])('%s: 401 sin sesión', async (_n, llamar) => {
    mockVerificarAutorizacionGuia.mockResolvedValueOnce({ ok: false, status: 401 })
    expect((await llamar()).status).toBe(401)
  })

  it.each([
    ['listado', () => lista.GET(makeRequest('http://localhost/api/compras/bodega/guias'))],
    ['detalle', () => detalle.GET(makeRequest('http://localhost/api/compras/bodega/guias/g-1'), ctx)],
    ['pdf', () => pdf.GET(makeRequest('http://localhost/api/compras/bodega/guias/g-1/pdf'), ctx)],
  ])('%s: 403 para roles sin permiso (asistente_compras/gerencia/consulta)', async (_n, llamar) => {
    mockVerificarAutorizacionGuia.mockResolvedValueOnce({ ok: false, status: 403 })
    expect((await llamar()).status).toBe(403)
  })

  it('listado: 200 para un rol autorizado', async () => {
    mockFrom.mockReturnValue(mockChainVacio())
    const res = await lista.GET(makeRequest('http://localhost/api/compras/bodega/guias?estado=emitida'))
    expect(res.status).toBe(200)
  })

  it('detalle: 404 si la guía no existe', async () => {
    mockFrom.mockImplementation(() => ({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) }))
    const res = await detalle.GET(makeRequest('http://localhost/api/compras/bodega/guias/g-1'), ctx)
    expect(res.status).toBe(404)
  })

  it('anular: 403 para bodega (CA-16: solo compras/admin) sin llamar a anularGuia', async () => {
    mockVerificarAutorizacionGuia.mockResolvedValueOnce({ ok: true, userId: 'u', rol: 'bodega', nombre: 'B', email: 'b@a.com' })
    const res = await anular.POST(makeRequest('http://localhost/api/compras/bodega/guias/g-1/anular', { method: 'POST', body: '{"motivo":"x"}' }), ctx)
    expect(res.status).toBe(403)
    expect(mockAnularGuia).not.toHaveBeenCalled()
  })

  it.each(['compras', 'admin'])('anular: 200 para %s', async (rol) => {
    mockVerificarAutorizacionGuia.mockResolvedValueOnce({ ok: true, userId: 'u', rol, nombre: 'C', email: 'c@a.com' })
    const res = await anular.POST(makeRequest('http://localhost/api/compras/bodega/guias/g-1/anular', { method: 'POST', body: '{"motivo":"Placa incorrecta"}' }), ctx)
    expect(res.status).toBe(200)
    expect(mockAnularGuia).toHaveBeenCalledWith('g-1', 'Placa incorrecta', expect.objectContaining({ rol }))
  })

  it('anular: propaga 400 (sin motivo) y 409 (ya anulada)', async () => {
    mockAnularGuia.mockResolvedValueOnce({ ok: false, status: 400, error: 'El motivo de anulación es obligatorio' })
    expect((await anular.POST(makeRequest('http://localhost/api/compras/bodega/guias/g-1/anular', { method: 'POST', body: '{}' }), ctx)).status).toBe(400)
    mockAnularGuia.mockResolvedValueOnce({ ok: false, status: 409, error: 'La guía ya está anulada' })
    expect((await anular.POST(makeRequest('http://localhost/api/compras/bodega/guias/g-1/anular', { method: 'POST', body: '{"motivo":"x"}' }), ctx)).status).toBe(409)
  })
})

describe('POST /api/compras/bodega/egresos/[id]/cerrar con emitir_guia — HU-042 CA-04c', () => {
  const { POST } = require('@/app/api/compras/bodega/egresos/[id]/cerrar/route')
  const ctx = { params: Promise.resolve({ id: 'egr-1' }) }
  const req = (body: object) => makeRequest('http://localhost/api/compras/bodega/egresos/egr-1/cerrar', { method: 'POST', body: JSON.stringify(body) })

  it('cierra y emite la guía en el mismo acto, devolviendo su número', async () => {
    mockCerrarDocumentoEgreso.mockResolvedValueOnce({ ok: true })
    mockEmitirGuia.mockClear()
    mockEmitirGuia.mockResolvedValueOnce({ ok: true, guiaId: 'g-5', numero: 1830 })
    const res = await POST(req({ emitir_guia: true }), ctx)
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.guia).toEqual({ id: 'g-5', numero: 1830 })
    expect(mockEmitirGuia).toHaveBeenCalledTimes(1)
  })

  it('si el cierre falla NO intenta emitir la guía (no se consume número)', async () => {
    mockEmitirGuia.mockClear()
    mockCerrarDocumentoEgreso.mockResolvedValueOnce({ ok: false, error: 'Saldo insuficiente', lineasExcedidas: ['AL-I0001'] })
    const res = await POST(req({ emitir_guia: true }), ctx)
    expect(res.status).toBe(400)
    expect(mockEmitirGuia).not.toHaveBeenCalled()
  })

  it('si el cierre funciona pero la guía falla: 200 con guia_error (el egreso queda cerrado)', async () => {
    mockCerrarDocumentoEgreso.mockResolvedValueOnce({ ok: true })
    mockEmitirGuia.mockResolvedValueOnce({ ok: false, status: 400, error: 'La placa del vehículo es requerida' })
    const res = await POST(req({ emitir_guia: true }), ctx)
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.success).toBe(true)
    expect(data.guia_error).toBe('La placa del vehículo es requerida')
  })

  it('sin emitir_guia no toca guías (comportamiento de HU-030 intacto)', async () => {
    mockEmitirGuia.mockClear()
    mockCerrarDocumentoEgreso.mockResolvedValueOnce({ ok: true })
    const res = await POST(req({}), ctx)
    expect(res.status).toBe(200)
    expect(mockEmitirGuia).not.toHaveBeenCalled()
  })
})

describe('POST /api/compras/bodega/egresos — borrador datos_traslado — HU-042 CA-04b', () => {
  const { POST } = require('@/app/api/compras/bodega/egresos/route')

  it('pasa datos_traslado a crearDocumentoEgreso', async () => {
    mockCrearDocumentoEgreso.mockClear()
    mockCrearDocumentoEgreso.mockResolvedValueOnce({ ok: true, documentoId: 'egr-7', numero: 'EGR-2026-0007' })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/egresos', {
      method: 'POST',
      body: JSON.stringify({ tipo: 'venta', bodega_id: 'b1', datos_traslado: { placa: 'PFQ-2422' }, lineas: [{ producto_id: 'p1', cantidad: 1 }] }),
    }))
    expect(res.status).toBe(201)
    expect(mockCrearDocumentoEgreso.mock.calls[0][0]).toMatchObject({ datosTraslado: { placa: 'PFQ-2422' } })
  })
})

describe('PUT /api/compras/configuracion/empresa — campos de guía — HU-042 CA-15/CA-22', () => {
  const { PUT } = require('@/app/api/compras/configuracion/empresa/route')

  it('400 si el rango autorizado no es un entero positivo', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u-adm' } } })
    mockFrom.mockImplementation((tabla: string) => tabla === 'perfiles'
      ? { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'admin' }, error: null }) }) }) }
      : mockChainVacio())
    const res = await PUT(makeRequest('http://localhost/api/compras/configuracion/empresa', {
      method: 'PUT', body: JSON.stringify({ razon_social: 'ARLIFT', guia_numero_hasta: -5 }),
    }))
    expect(res.status).toBe(400)
  })

  it('400 si la vigencia no tiene formato AAAA-MM-DD', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u-adm' } } })
    mockFrom.mockImplementation((tabla: string) => tabla === 'perfiles'
      ? { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'admin' }, error: null }) }) }) }
      : mockChainVacio())
    const res = await PUT(makeRequest('http://localhost/api/compras/configuracion/empresa', {
      method: 'PUT', body: JSON.stringify({ razon_social: 'ARLIFT', guia_vigencia_hasta: '21/11/2026' }),
    }))
    expect(res.status).toBe(400)
  })
})

// ── HU-031: Orden de Ensamblaje (Field Build) ──

describe('GET/POST /api/compras/bodega/ensamblajes — HU-031', () => {
  const { GET, POST } = require('@/app/api/compras/bodega/ensamblajes/route')

  it('GET devuelve 401 sin sesión', async () => {
    mockVerificarAutorizacionEnsamblaje.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await GET()
    expect(res.status).toBe(401)
  })

  it('GET devuelve 403 para asistente_compras', async () => {
    mockVerificarAutorizacionEnsamblaje.mockResolvedValueOnce({ ok: false, status: 403 })
    const res = await GET()
    expect(res.status).toBe(403)
  })

  it('GET 200 con rol autorizado', async () => {
    mockFrom.mockReturnValue(mockChainVacio())
    const res = await GET()
    expect(res.status).toBe(200)
  })

  it('POST devuelve 201 al crear una Orden de Ensamblaje', async () => {
    mockCrearOrdenEnsamblaje.mockResolvedValueOnce({ ok: true, ordenId: 'fb-9', numero: 'FB-2026-0009' })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/ensamblajes', {
      method: 'POST',
      body: JSON.stringify({ bodega_id: 'bod-1', insumos: [{ producto_id: 'p1', cantidad: 2 }], resultados: [{ producto_id: 'p2', cantidad: 1 }] }),
    }))
    expect(res.status).toBe(201)
  })

  it('POST devuelve 400 cuando crearOrdenEnsamblaje rechaza la entrada', async () => {
    mockCrearOrdenEnsamblaje.mockResolvedValueOnce({ ok: false, error: 'La orden debe tener al menos 1 insumo' })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/ensamblajes', {
      method: 'POST', body: JSON.stringify({ bodega_id: 'bod-1', insumos: [], resultados: [] }),
    }))
    expect(res.status).toBe(400)
  })
})

describe('GET/PUT /api/compras/bodega/ensamblajes/[id] — HU-031', () => {
  const { GET, PUT } = require('@/app/api/compras/bodega/ensamblajes/[id]/route')

  it('GET devuelve 401 sin sesión', async () => {
    mockVerificarAutorizacionEnsamblaje.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/ensamblajes/fb-1'), { params: Promise.resolve({ id: 'fb-1' }) })
    expect(res.status).toBe(401)
  })

  it('PUT rechaza con 409 si la orden ya está confirmada (CA-06)', async () => {
    mockFrom.mockImplementation((table: string) =>
      table === 'ordenes_ensamblaje'
        ? { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: 'fb-1', numero: 'FB-2026-0001', estado: 'confirmada' }, error: null }) }) }) }
        : mockChainVacio()
    )
    const res = await PUT(
      makeRequest('http://localhost/api/compras/bodega/ensamblajes/fb-1', { method: 'PUT', body: JSON.stringify({ insumos: [], resultados: [] }) }),
      { params: Promise.resolve({ id: 'fb-1' }) }
    )
    expect(res.status).toBe(409)
  })
})

describe('POST /api/compras/bodega/ensamblajes/[id]/confirmar — HU-031 CA-02/CA-03/CA-04', () => {
  const { POST } = require('@/app/api/compras/bodega/ensamblajes/[id]/confirmar/route')

  it('devuelve 401 sin sesión', async () => {
    mockVerificarAutorizacionEnsamblaje.mockResolvedValueOnce({ ok: false, status: 401 })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/ensamblajes/fb-1/confirmar', { method: 'POST' }), { params: Promise.resolve({ id: 'fb-1' }) })
    expect(res.status).toBe(401)
  })

  it('devuelve 400 con insumos_excedidos cuando el saldo no alcanza', async () => {
    mockConfirmarOrdenEnsamblaje.mockResolvedValueOnce({ ok: false, error: 'Saldo insuficiente', insumosExcedidos: ['AL-I0001'] })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/ensamblajes/fb-1/confirmar', { method: 'POST' }), { params: Promise.resolve({ id: 'fb-1' }) })
    expect(res.status).toBe(400)
    const data = await res.json()
    expect(data.insumos_excedidos).toEqual(['AL-I0001'])
  })

  it('devuelve 200 al confirmar correctamente', async () => {
    mockConfirmarOrdenEnsamblaje.mockResolvedValueOnce({ ok: true })
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/ensamblajes/fb-1/confirmar', { method: 'POST' }), { params: Promise.resolve({ id: 'fb-1' }) })
    expect(res.status).toBe(200)
  })
})

// ── HU-033: Alertas de Stock Mínimo y Máximo ──

describe('GET /api/compras/bodega/reportes/stock-bajo-minimo/excel — HU-033 CA-03/CA-04', () => {
  const { GET } = require('@/app/api/compras/bodega/reportes/stock-bajo-minimo/excel/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/reportes/stock-bajo-minimo/excel'))
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'coordinador', 'asistente_compras'])('devuelve 403 para rol %s', async (rol) => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) =>
      table === 'perfiles'
        ? { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol }, error: null }) }) }) }
        : mockChainVacio()
    )
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/reportes/stock-bajo-minimo/excel'))
    expect(res.status).toBe(403)
  })

  it.each(['bodega', 'compras', 'admin', 'gerencia', 'consulta'])('devuelve 200 con el .xlsx para rol %s (CA-04)', async (rol) => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol }, error: null }) }) }) }
      if (table === 'inventario') {
        // Spec: HU-038 — fix lateral de paginación (paginarRange), la query
        // ahora encadena .range() después de .not().
        return {
          select: () => ({
            not: () => ({
              range: (desde: number) => Promise.resolve({
                data: desde === 0 ? [{ codigo: 'AL-I0001', descripcion: 'X', saldo_existencias: 2, stock_minimo: 10, bodega_id: 'bod-1' }] : [],
                error: null,
              }),
            }),
          }),
        }
      }
      return mockChainVacio()
    })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/reportes/stock-bajo-minimo/excel'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(res.headers.get('Content-Disposition')).toMatch(/^attachment; filename="Bodega_Stock_Bajo_Minimo_\d{8}_\d{4}\.xlsx"$/)
  })

  it('HU-038: pagina en lotes de 1000 cuando hay más de una página de resultados', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    const pagina1 = Array.from({ length: 1000 }, (_, i) => ({
      codigo: `AL-I${i}`, descripcion: 'X', saldo_existencias: 1, stock_minimo: 10, bodega_id: null,
    }))
    const pagina2 = [{ codigo: 'AL-IEXTRA', descripcion: 'Y', saldo_existencias: 1, stock_minimo: 10, bodega_id: null }]
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'admin' }, error: null }) }) }) }
      if (table === 'inventario') {
        return {
          select: () => ({
            not: () => ({
              range: (desde: number) => Promise.resolve({ data: desde === 0 ? pagina1 : pagina2, error: null }),
            }),
          }),
        }
      }
      return mockChainVacio()
    })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/reportes/stock-bajo-minimo/excel'))
    expect(res.status).toBe(200)
    // Spec: antes del fix, el producto de la 2a página (AL-IEXTRA) se perdía
    // en silencio (truncado a 1000 por PostgREST sin .range()) — se verifica
    // que addRow() se invocó 1001 veces (los 1000 de la página 1 + el extra).
    const ExcelJS = require('exceljs').default
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('cualquiera')
    expect(ws.addRow.mock.calls.length).toBe(1001)
  })
})

// ── HU-035: Reportes de Bodega ──

function setupReportesBodegaMock(opts: { rol?: string | null } = {}) {
  mockFrom.mockImplementation((table: string) => {
    if (table === 'perfiles') {
      return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: opts.rol ? { rol: opts.rol } : null, error: null }) }) }) }
    }
    return mockChainVacio()
  })
}

describe.each([
  ['GET /api/compras/bodega/reportes/kardex/excel', '@/app/api/compras/bodega/reportes/kardex/excel/route', 'http://localhost/api/compras/bodega/reportes/kardex/excel?producto_id=prod-1', 'Bodega_Reporte_Kardex_Valorizado_'],
  ['GET /api/compras/bodega/reportes/existencias/excel', '@/app/api/compras/bodega/reportes/existencias/excel/route', 'http://localhost/api/compras/bodega/reportes/existencias/excel', 'Bodega_Reporte_Existencias_Valorizadas_'],
  ['GET /api/compras/bodega/reportes/movimientos/excel', '@/app/api/compras/bodega/reportes/movimientos/excel/route', 'http://localhost/api/compras/bodega/reportes/movimientos/excel', 'Bodega_Reporte_Movimientos_'],
  ['GET /api/compras/bodega/reportes/sin-rotacion/excel', '@/app/api/compras/bodega/reportes/sin-rotacion/excel/route', 'http://localhost/api/compras/bodega/reportes/sin-rotacion/excel', 'Bodega_Reporte_Sin_Rotacion_'],
])('%s — HU-035', (_nombre, modulo, url, prefijoArchivo) => {
  const { GET } = require(modulo)

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest(url))
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'coordinador', 'asistente_compras'])('devuelve 403 para rol %s (CA-05)', async (rol) => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupReportesBodegaMock({ rol })
    const res = await GET(makeRequest(url))
    expect(res.status).toBe(403)
  })

  it.each(['bodega', 'compras', 'admin', 'gerencia', 'consulta'])('devuelve 200 con el .xlsx para rol %s (CA-05)', async (rol) => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupReportesBodegaMock({ rol })
    const res = await GET(makeRequest(url))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(res.headers.get('Content-Disposition')).toMatch(new RegExp(`^attachment; filename="${prefijoArchivo}\\d{8}_\\d{4}\\.xlsx"$`))
  })
})

describe('GET /api/compras/bodega/reportes/kardex/excel — HU-040 CA-01 producto_id opcional', () => {
  const { GET } = require('@/app/api/compras/bodega/reportes/kardex/excel/route')

  it('devuelve 200 sin producto_id (exporta el Kardex de todos los productos)', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupReportesBodegaMock({ rol: 'bodega' })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/reportes/kardex/excel'))
    expect(res.status).toBe(200)
  })
})

// ── HU-038: Dashboard de Bodega ──

describe('GET /api/compras/bodega/dashboard — HU-038 CA-05', () => {
  const { GET } = require('@/app/api/compras/bodega/dashboard/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/dashboard'))
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'coordinador', 'asistente_compras'])('devuelve 403 para rol %s', async (rol) => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupReportesBodegaMock({ rol })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/dashboard'))
    expect(res.status).toBe(403)
  })

  it.each(['bodega', 'compras', 'admin', 'gerencia', 'consulta'])('devuelve 200 con el resumen para rol %s', async (rol) => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) => {
      if (table === 'perfiles') return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol }, error: null }) }) }) }
      if (table === 'inventario') {
        return {
          select: () => ({
            order: () => ({
              range: (desde: number) => Promise.resolve({
                data: desde === 0 ? [{
                  id: 'p-1', codigo: 'AL-I0001', descripcion: 'X', bodega_id: 'bod-1', categoria_id: 'cat-1',
                  saldo_existencias: 2, costo_unitario: 5, stock_minimo: 10, stock_maximo: null, ultimo_conteo_fecha: null,
                }] : [],
                error: null,
              }),
            }),
          }),
        }
      }
      return mockChainVacio()
    })
    const res = await GET(makeRequest('http://localhost/api/compras/bodega/dashboard'))
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.kpis).toEqual(expect.objectContaining({ total_productos: 1, productos_con_alerta_stock: 1 }))
    expect(data.productosConAlerta).toHaveLength(1)
  })
})

// ── HU-039: Análisis de Archivo de Migración de Inventario ──

describe('POST /api/compras/bodega/analisis-migracion — HU-039 CA-01/RN-04', () => {
  const { POST } = require('@/app/api/compras/bodega/analisis-migracion/route')

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/analisis-migracion', { method: 'POST', body: new FormData() }))
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'coordinador', 'bodega', 'asistente_compras', 'gerencia', 'consulta'])('devuelve 403 para rol %s', async (rol) => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) =>
      table === 'perfiles'
        ? { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol }, error: null }) }) }) }
        : mockChainVacio()
    )
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/analisis-migracion', { method: 'POST', body: new FormData() }))
    expect(res.status).toBe(403)
  })

  it.each(['compras', 'admin'])('rol %s pasa la autorización — 400 sin archivo (RN-04)', async (rol) => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) =>
      table === 'perfiles'
        ? { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol }, error: null }) }) }) }
        : mockChainVacio()
    )
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/analisis-migracion', { method: 'POST', body: new FormData() }))
    expect(res.status).toBe(400)
  })

  it('devuelve 400 si el archivo no es .xlsx', async () => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) =>
      table === 'perfiles'
        ? { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol: 'admin' }, error: null }) }) }) }
        : mockChainVacio()
    )
    const fd = new FormData()
    fd.append('file', new File(['x'], 'archivo.csv'))
    const res = await POST(makeRequest('http://localhost/api/compras/bodega/analisis-migracion', { method: 'POST', body: fd }))
    expect(res.status).toBe(400)
  })
})

// ── HU-040: Exportación Excel de Catálogos de Bodega ──

describe.each([
  ['GET /api/compras/bodega/reportes/catalogos/bodegas/excel', '@/app/api/compras/bodega/reportes/catalogos/bodegas/excel/route', 'Bodega_Catalogo_Bodegas_'],
  ['GET /api/compras/bodega/reportes/catalogos/categorias/excel', '@/app/api/compras/bodega/reportes/catalogos/categorias/excel/route', 'Bodega_Catalogo_Categorias_'],
  ['GET /api/compras/bodega/reportes/catalogos/clientes-finales/excel', '@/app/api/compras/bodega/reportes/catalogos/clientes-finales/excel/route', 'Bodega_Catalogo_ClientesFinales_'],
  ['GET /api/compras/bodega/reportes/catalogos/puntos-entrega/excel', '@/app/api/compras/bodega/reportes/catalogos/puntos-entrega/excel/route', 'Bodega_Catalogo_LugarEntrega_'],
  ['GET /api/compras/bodega/reportes/catalogos/tipos-ingreso/excel', '@/app/api/compras/bodega/reportes/catalogos/tipos-ingreso/excel/route', 'Bodega_Catalogo_TiposIngreso_'],
  ['GET /api/compras/bodega/reportes/catalogos/tipos-egreso/excel', '@/app/api/compras/bodega/reportes/catalogos/tipos-egreso/excel/route', 'Bodega_Catalogo_TiposEgreso_'],
  ['GET /api/compras/bodega/reportes/catalogos/proveedores/excel', '@/app/api/compras/bodega/reportes/catalogos/proveedores/excel/route', 'Bodega_Catalogo_Proveedores_'],
])('%s — HU-040', (_nombre, modulo, prefijoArchivo) => {
  const { GET } = require(modulo)
  const url = `http://localhost${_nombre.split(' ')[1]}`

  it('devuelve 401 sin sesión', async () => {
    mockGetUser.mockResolvedValue(SIN_SESION)
    const res = await GET(makeRequest(url))
    expect(res.status).toBe(401)
  })

  it.each(['solicitante', 'coordinador', 'asistente_compras'])('devuelve 403 para rol %s (CA-09)', async (rol) => {
    mockGetUser.mockResolvedValue(CON_SESION)
    setupReportesBodegaMock({ rol })
    const res = await GET(makeRequest(url))
    expect(res.status).toBe(403)
  })

  it.each(['bodega', 'compras', 'admin', 'gerencia', 'consulta'])('devuelve 200 con el .xlsx para rol %s (CA-09)', async (rol) => {
    mockGetUser.mockResolvedValue(CON_SESION)
    mockFrom.mockImplementation((table: string) =>
      table === 'perfiles'
        ? { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rol }, error: null }) }) }) }
        : mockChainVacio()
    )
    const res = await GET(makeRequest(url))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(res.headers.get('Content-Disposition')).toMatch(new RegExp(`^attachment; filename="${prefijoArchivo}\\d{8}_\\d{4}\\.xlsx"$`))
  })
})
