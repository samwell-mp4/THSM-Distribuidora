import { capPhotoSize } from './image.js'

class SupabaseQueryBuilder {
  constructor(table) {
    this.table = table;
    this.method = null;
    this.args = null;
    this.selectColumns = null;
    this.filters = [];
    this.orders = [];
    this.rangeVal = null;
    this.singleVal = false;
    this.maybeSingleVal = false;
    this.countVal = null;
    this.headVal = false;
  }

  select(columns = '*', options = {}) {
    // If a mutation method is already set (insert, upsert, update, delete), do NOT overwrite method or args!
    if (this.method && ['insert', 'upsert', 'update', 'delete'].includes(this.method)) {
      this.selectColumns = columns;
      if (options.count) this.countVal = options.count;
      if (options.head) this.headVal = options.head;
      return this;
    }
    this.method = 'select';
    this.args = columns;
    if (options.count) this.countVal = options.count;
    if (options.head) this.headVal = options.head;
    return this;
  }

  insert(values) {
    this.method = 'insert';
    this.args = values;
    return this;
  }

  upsert(values, options = {}) {
    this.method = 'upsert';
    this.args = { values, options };
    return this;
  }

  update(values) {
    this.method = 'update';
    this.args = values;
    return this;
  }

  delete() {
    this.method = 'delete';
    return this;
  }

  eq(column, value) {
    this.filters.push({ type: 'eq', column, value });
    return this;
  }

  in(column, value) {
    this.filters.push({ type: 'in', column, value });
    return this;
  }

  ilike(column, value) {
    this.filters.push({ type: 'ilike', column, value });
    return this;
  }

  gte(column, value) {
    this.filters.push({ type: 'gte', column, value });
    return this;
  }

  gt(column, value) {
    this.filters.push({ type: 'gt', column, value });
    return this;
  }

  or(queryString) {
    this.filters.push({ type: 'or', value: queryString });
    return this;
  }

  order(column, options = {}) {
    this.orders.push({ column, ascending: options.ascending !== false });
    return this;
  }

  range(from, to) {
    this.rangeVal = { from, to };
    return this;
  }

  single() {
    this.singleVal = true;
    return this;
  }

  maybeSingle() {
    this.maybeSingleVal = true;
    return this;
  }

  async then(onfulfilled, onrejected) {
    try {
      const result = await this.execute();
      return onfulfilled ? onfulfilled(result) : result;
    } catch (err) {
      if (onrejected) return onrejected(err);
      throw err;
    }
  }

  async execute() {
    try {
      const res = await fetch('/api/db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: this.method,
          table: this.table,
          args: this.args,
          select: this.selectColumns,
          filters: this.filters,
          orders: this.orders,
          range: this.rangeVal,
          single: this.singleVal,
          maybeSingle: this.maybeSingleVal,
          count: this.countVal,
          head: this.headVal
        })
      });
      if (!res.ok) {
        const errText = await res.text();
        return { data: null, error: { message: errText } };
      }
      return await res.json();
    } catch (err) {
      console.error('Database query network error:', err);
      return { data: null, error: { message: err.message } };
    }
  }
}

export const supabase = {
  from(table) {
    return new SupabaseQueryBuilder(table);
  },
  rpc(fnName, args = {}) {
    return {
      async then(onfulfilled, onrejected) {
        try {
          const res = await fetch('/api/db', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'rpc',
              name: fnName,
              args
            })
          });
          if (!res.ok) {
            const errText = await res.text();
            const ret = { data: null, error: { message: errText } };
            return onfulfilled ? onfulfilled(ret) : ret;
          }
          const data = await res.json();
          return onfulfilled ? onfulfilled(data) : data;
        } catch (err) {
          if (onrejected) return onrejected(err);
          throw err;
        }
      }
    };
  }
};

function toDateInput(val) {
  if (!val) return new Date().toISOString()
  if (typeof val === 'number') return new Date(val).toISOString()
  return val
}

export function normalizePhoneDigits(phone) {
  if (!phone) return ''
  let digits = String(phone).replace(/\D/g, '')
  if (!digits) return ''

  // 1. Remove repetições anômalas de 55 no início (ex: 5555...)
  while (digits.startsWith('5555')) {
    digits = digits.slice(2)
  }

  // 2. Se tiver mais de 11 dígitos e começar com 55, remove o DDI 55
  while (digits.startsWith('55') && digits.length > 11) {
    digits = digits.slice(2)
  }

  // 3. Caso especial: se tem 11 dígitos começando com 55 e em seguida um DDD válido (11 a 99) + 9 (celular)
  if (digits.length === 11 && digits.startsWith('55')) {
    const nextDdd = parseInt(digits.slice(2, 4), 10)
    if (nextDdd >= 11 && nextDdd <= 99 && digits.slice(4, 5) === '9') {
      digits = digits.slice(2)
    }
  }

  // 4. Se tiver 10 dígitos (DDD + 8 dígitos de celular), insere o '9' obrigatório
  if (digits.length === 10) {
    digits = digits.slice(0, 2) + '9' + digits.slice(2)
  }

  // 5. Retorna SEMPRE com o DDI '55' único
  return digits.startsWith('55') ? digits : '55' + digits
}

export function formatPhone(v) {
  if (!v) return ''
  let digits = String(v).replace(/\D/g, '')
  if (!digits) return ''

  while (digits.startsWith('5555')) {
    digits = digits.slice(2)
  }
  while (digits.startsWith('55') && digits.length > 11) {
    digits = digits.slice(2)
  }
  if (digits.length === 11 && digits.startsWith('55')) {
    const nextDdd = parseInt(digits.slice(2, 4), 10)
    if (nextDdd >= 11 && nextDdd <= 99 && digits.slice(4, 5) === '9') {
      digits = digits.slice(2)
    }
  }

  const nums = digits.slice(0, 11)
  if (nums.length <= 2) return nums ? `(${nums}` : ''
  if (nums.length <= 6) return `(${nums.slice(0, 2)}) ${nums.slice(2)}`
  if (nums.length <= 10) return `(${nums.slice(0, 2)}) ${nums.slice(2, 6)}-${nums.slice(6)}`
  return `(${nums.slice(0, 2)}) ${nums.slice(2, 7)}-${nums.slice(7)}`
}

export function normTel(t) {
  return normalizePhoneDigits(t)
}

export function samePhone(a, b) {
  if (!a || !b) return false
  const na = normalizePhoneDigits(a)
  const nb = normalizePhoneDigits(b)
  if (na && nb && na === nb) return true

  let da = String(a).replace(/\D/g, '')
  let db = String(b).replace(/\D/g, '')
  while (da.startsWith('5555')) da = da.slice(2)
  while (db.startsWith('5555')) db = db.slice(2)
  while (da.startsWith('55') && da.length > 11) da = da.slice(2)
  while (db.startsWith('55') && db.length > 11) db = db.slice(2)
  if (da.length === 11 && da.startsWith('55') && parseInt(da.slice(2, 4), 10) >= 11) da = da.slice(2)
  if (db.length === 11 && db.startsWith('55') && parseInt(db.slice(2, 4), 10) >= 11) db = db.slice(2)

  if (da.length === 10) da = da.slice(0, 2) + '9' + da.slice(2)
  if (db.length === 10) db = db.slice(0, 2) + '9' + db.slice(2)

  if (da === db && da.length >= 10) return true
  // Se um número foi truncado anteriormente, mas coincide com o início do outro
  if (da.length >= 9 && db.length >= 11 && db.startsWith(da)) return true
  if (db.length >= 9 && da.length >= 11 && da.startsWith(db)) return true
  return false
}

export async function saveUserViaWebhook(userPayload) {
  if (!userPayload || !userPayload.telefone) return null
  const normUserPhone = normalizePhoneDigits(userPayload.telefone)
  const payload = {
    ...userPayload,
    id: userPayload.id || null,
    nome: userPayload.nome || '',
    email: userPayload.email || '',
    telefone: normUserPhone,
    cpf: userPayload.cpf || userPayload.endereco?.cpf || '',
    endereco: {
      ...(userPayload.endereco || {}),
      cpf: userPayload.cpf || userPayload.endereco?.cpf || '',
      senha: userPayload.senha || userPayload.endereco?.senha || ''
    }
  }

  // 1. Post to Webhook att-user with 5s timeout to prevent hanging the checkout
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5000)
    const response = await fetch('https://plug-sales-dispatch-app-n8n-2.hx8235.easypanel.host/webhook/att-user', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    })
    clearTimeout(timer)
    if (response.ok) {
      const responseData = await response.json().catch(() => ({}))
      if (responseData.status === 'erro' || responseData.status === 'error') {
        console.error('[saveUserViaWebhook] Erro retornado pelo webhook:', responseData)
      }
    }
  } catch (err) {
    console.error('[saveUserViaWebhook] Exceção no webhook att-user:', err.message)
  }

  // 2. Also persist in database via upsertUser, but DO NOT overwrite payload with a mismatched user record
  try {
    const saved = await upsertUser(payload)
    if (saved && (saved.id === payload.id || samePhone(saved.telefone, payload.telefone))) {
      return { ...payload, ...saved }
    }
  } catch (e) {
    console.error('[saveUserViaWebhook] db upsert error:', e)
  }

  return payload
}
export async function upsertUser(user) {
  const raw = (user.telefone || '').replace(/@.*$/, '')
  if (!raw) { console.error('upsertUser: telefone vazio'); return null }
  const telefone = normalizePhoneDigits(raw)

  // Ensure CPF is stored inside endereco
  const endereco = { ...(user.endereco || {}) }
  if (user.cpf && !endereco.cpf) {
    endereco.cpf = user.cpf
  }

  // Construct valid database columns only
  const dbUser = {
    telefone,
    nome: user.nome || '',
    email: user.email || '',
    endereco
  }
  if (user.id) dbUser.id = user.id

  const onConflict = 'telefone'

  let lastError = null
  try {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const { data, error } = await supabase.from('usuarios').upsert(dbUser, { onConflict }).select().single()
      if (!error && data && samePhone(data.telefone, telefone)) return { ...user, ...data }
      lastError = error
      if (attempt < 3) await new Promise(r => setTimeout(r, 600 * attempt))
    }
  } catch (e) {
    lastError = e
  }
  console.error('Erro upsertUser:', lastError)
  // Sem rede: guarda pendente para reprocessar quando voltar
  try {
    const pendentes = JSON.parse(localStorage.getItem('thsm_pending_users') || '[]')
    pendentes.push({ ...dbUser, savedAt: Date.now() })
    localStorage.setItem('thsm_pending_users', JSON.stringify(pendentes))
  } catch { }
  return null
}

export async function checkPhoneExists(phone) {
  if (!phone) return { exists: false, user: null }
  const digits = String(phone).replace(/\D/g, '')
  if (digits.length < 10) return { exists: false, user: null }

  const norm = normalizePhoneDigits(phone)
  const rawOnly = norm.replace(/^55/, '')

  try {
    const res = await fetch('/api/check-phone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone })
    })
    if (res.ok) {
      const data = await res.json()
      if (data && typeof data.exists === 'boolean') return data
    }
  } catch (e) {
    console.warn('API /api/check-phone error, falling back to /api/db:', e)
  }

  try {
    const { data } = await supabase
      .from('usuarios')
      .select('id, nome, email, telefone, endereco')
      .or(`telefone.eq.${norm},telefone.eq.${rawOnly},telefone.eq.55${rawOnly}`)
      .maybeSingle()

    if (data) {
      return {
        exists: true,
        user: {
          id: data.id,
          nome: data.nome || '',
          email: data.email || '',
          telefone: data.telefone,
          hasSenha: Boolean(data.endereco?.senha && data.endereco.senha.trim()),
          endereco: data.endereco || {},
          cpf: data.endereco?.cpf || data.cpf || ''
        }
      }
    }
  } catch (err) {
    console.warn('Fallback checkPhoneExists error:', err)
  }

  return { exists: false, user: null }
}

export async function findUserByPhone(telefone) {
  const { data } = await supabase.from('usuarios').select('*').eq('telefone', telefone).single()
  return data || null
}

async function paginateAll(table, pageSize = 2000, orderCol = null) {
  let all = []
  let offset = 0
  const col = orderCol !== undefined ? orderCol : (table === 'produtos' ? 'id' : 'created_at')
  while (true) {
    let q = supabase.from(table).select('*')
    if (col) {
      q = q.order(col, { ascending: false })
    }
    const { data, error } = await q.range(offset, offset + pageSize - 1)
    if (error) {
      if (col && error.message && error.message.includes(col)) {
        console.warn(`[paginateAll] Fallback on "${table}" without ordering by "${col}"`);
        const fallback = await supabase.from(table).select('*').range(offset, offset + pageSize - 1)
        if (fallback.data && fallback.data.length > 0) {
          all = all.concat(fallback.data)
          if (fallback.data.length < pageSize) break
          offset += pageSize
          continue
        }
      }
      break
    }
    if (!data || data.length === 0) break
    all = all.concat(data)
    if (data.length < pageSize) break
    offset += pageSize
  }
  return all
}

export async function getAllUsers(sinceIso = null) {
  if (sinceIso) {
    try {
      const { data, error } = await supabase.from('usuarios').select('*').gte('updated_at', sinceIso)
      if (!error && Array.isArray(data)) {
        return data.sort((a, b) => (a.nome || '').localeCompare(b.nome || ''))
      }
    } catch {}
  }
  const data = await paginateAll('usuarios')
  return data.sort((a, b) => (a.nome || '').localeCompare(b.nome || ''))
}

// ---- ORDERS ----
export async function getAllOrders(sinceIso = null) {
  let data = null
  if (sinceIso) {
    try {
      const res = await supabase.from('pedidos').select('*').gte('updated_at', sinceIso).order('updated_at', { ascending: false })
      if (res && !res.error && Array.isArray(res.data)) {
        data = res.data
      }
    } catch {}
  }
  if (!data) {
    try {
      const res = await supabase.from('pedidos').select('*').order('created_at', { ascending: false })
      if (res && !res.error && Array.isArray(res.data)) {
        data = res.data
      }
    } catch { }
  }

  if (!data) {
    data = await paginateAll('pedidos', 2000)
  }

  // Filter out any tombstoned / deleted orders
  let deletedSet = new Set()
  try {
    const localDel = JSON.parse(localStorage.getItem('thsm_deleted_order_ids') || '[]')
    localDel.forEach(id => deletedSet.add(Number(id)))
  } catch { }

  return (data || [])
    .filter(r => r && r.id != null && !deletedSet.has(Number(r.id)))
    .map(fixOrder)
    .sort((a, b) => new Date(b.created_at || b.createdAt || 0) - new Date(a.created_at || a.createdAt || 0))
}

export async function getOrdersCount() {
  const { count } = await supabase.from('pedidos').select('*', { count: 'exact', head: true })
  return count || 0
}

export async function getOrdersPage(page = 1, pageSize = 100) {
  const from = (page - 1) * pageSize
  const to = from + pageSize - 1
  const { data, count } = await supabase.from('pedidos').select('*', { count: 'exact' }).order('created_at', { ascending: false }).range(from, to)
  return { orders: (data || []).map(fixOrder), count: count || 0 }
}

export async function getUserOrders(userId) {
  const { data } = await supabase.from('pedidos').select('*').eq('user_id', userId).order('created_at', { ascending: false })
  return (data || []).map(fixOrder)
}

const PENDING_ORDERS_KEY = 'thsm_pending_orders'

function readPendingOrders() {
  try { return JSON.parse(localStorage.getItem(PENDING_ORDERS_KEY)) || [] } catch { return [] }
}

function writePendingOrders(list) {
  try {
    if (list.length) localStorage.setItem(PENDING_ORDERS_KEY, JSON.stringify(list))
    else localStorage.removeItem(PENDING_ORDERS_KEY)
  } catch { }
}

function orderRecord(o) {
  let uid = o.user_id || o.userId || null
  if (typeof uid !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uid)) {
    uid = null
  }
  const st = o.status || 'pendente'

  return {
    id: Number(o.id),
    user_id: uid,
    status: st,
    created_at: toDateInput(o.created_at || o.createdAt),
    data: {
      ...o,
      status: st,
      identityPhoto: capPhotoSize(o.identityPhoto),
      addressProof: capPhotoSize(o.addressProof)
    }
  }
}

async function upsertOrderBatch(records, attempts = 3) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const { error } = await supabase.from('pedidos').upsert(records, { onConflict: 'id' })
      if (!error) return true
      console.error('Erro upsert pedidos:', attempt, error)
      if (error && (error.code === '23503' || error.message?.includes('foreign key constraint') || error.message?.includes('pedidos_user_id_fkey'))) {
        // user_id FK constraint failed (e.g. user id not registered); retry with user_id = null so order is safely saved
        const fallback = records.map(r => ({ ...r, user_id: null }))
        const { error: err2 } = await supabase.from('pedidos').upsert(fallback, { onConflict: 'id' })
        if (!err2) return true
      }
    } catch (e) {
      console.error('Exceção upsert pedidos:', attempt, e)
    }
    if (attempt < attempts) await new Promise(r => setTimeout(r, 700 * attempt))
  }
  return false
}

const STATUS_RANK = {
  'cancelado': 100,
  'concluido': 70,
  'acerto': 60,
  'entregue': 50,
  'em-rota': 40,
  'em-andamento': 30,
  'confirmado': 20,
  'pendente': 10,
  'pre-pedido': 0
}

function queueOrderWrite(order) {
  if (!order || order.id == null) return
  const numId = Number(order.id)
  try {
    const stored = JSON.parse(localStorage.getItem('thsm_deleted_order_ids') || '[]')
    if (stored.includes(numId)) return
  } catch { }

  const compact = { ...order, identityPhoto: capPhotoSize(order.identityPhoto, 8000), addressProof: capPhotoSize(order.addressProof, 8000) }
  const pending = readPendingOrders()
  const idx = pending.findIndex(p => String(p.id) === String(order.id))
  if (idx >= 0) {
    pending[idx] = { ...pending[idx], ...compact }
  } else {
    pending.push(compact)
  }
  writePendingOrders(pending)
  setTimeout(() => { flushPendingOrders() }, 800)
}

function removePendingOrder(id) {
  const pending = readPendingOrders().filter(p => String(p.id) !== String(id))
  writePendingOrders(pending)
}

let flushingOrders = false
export async function flushPendingOrders() {
  if (flushingOrders) return
  const pending = readPendingOrders()
  if (pending.length === 0) return
  flushingOrders = true
  try {
    let deletedSet = new Set()
    try {
      const localDel = JSON.parse(localStorage.getItem('thsm_deleted_order_ids') || '[]')
      localDel.forEach(id => {
        deletedSet.add(String(id))
        const n = Number(id)
        if (!isNaN(n)) deletedSet.add(n)
      })
    } catch { }

    const validPending = pending.filter(p => !deletedSet.has(String(p.id)) && !deletedSet.has(Number(p.id)))
    if (validPending.length !== pending.length) {
      writePendingOrders(validPending)
    }

    const remaining = []
    for (const o of validPending) {
      if (deletedSet.has(String(o.id)) || deletedSet.has(Number(o.id))) continue
      const ok = await upsertOrderBatch([orderRecord(o)], 2)
      if (!ok) remaining.push(o)
    }
    writePendingOrders(remaining)
  } finally {
    flushingOrders = false
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { flushPendingOrders() })
  window.addEventListener('focus', () => { flushPendingOrders() })
}

const recentOrderWriteMap = new Map()
function getOrderWriteFingerprint(o) {
  return `${o.status || ''}|${o.total || 0}|${o.lastModified || o.updatedAt || ''}|${(o.items || []).length}|${(o.returnedItems || []).length}|${o.dataVencimento || ''}|${o.customer?.endereco?.rota || ''}`
}

export async function upsertOrder(order) {
  if (!order || order.id == null) return true
  const numId = Number(order.id)
  // Refuse to upsert if order was marked deleted
  try {
    const stored = JSON.parse(localStorage.getItem('thsm_deleted_order_ids') || '[]')
    if (stored.includes(numId)) {
      removePendingOrder(numId)
      return true
    }
  } catch { }

  const now = Date.now()
  const cleanOrder = {
    ...order,
    lastModified: order.lastModified || now,
    updatedAt: order.updatedAt || now
  }
  const fp = getOrderWriteFingerprint(cleanOrder)
  const prevWrite = recentOrderWriteMap.get(String(numId))
  if (prevWrite && prevWrite.fp === fp && (now - prevWrite.ts) < 5000) {
    return true
  }
  recentOrderWriteMap.set(String(numId), { fp, ts: now })

  const pending = readPendingOrders()
  const idx = pending.findIndex(p => String(p.id) === String(cleanOrder.id))
  if (idx >= 0) {
    pending[idx] = { ...pending[idx], ...cleanOrder }
    writePendingOrders(pending)
  }
  const ok = await upsertOrderBatch([orderRecord(cleanOrder)])
  if (ok) removePendingOrder(cleanOrder.id)
  else {
    recentOrderWriteMap.delete(String(numId))
    queueOrderWrite(cleanOrder)
  }
  return ok
}

async function upsertChunked(table, records, mapFn) {
  if (records.length === 0) return
  const seen = new Map()
  records.forEach(r => seen.set(r.id, r))
  const mapped = [...seen.values()].map(mapFn)
  // Deterministic sorting to prevent deadlocks across concurrent requests
  mapped.sort((a, b) => String(a.id).localeCompare(String(b.id)))
  const CHUNK = 80
  for (let i = 0; i < mapped.length; i += CHUNK) {
    const slice = mapped.slice(i, i + CHUNK)
    for (let attempt = 1; attempt <= 4; attempt++) {
      const { error } = await supabase.from(table).upsert(slice, { onConflict: 'id' })
      if (!error) break
      // 23503 = FK violation, 40P01 = Deadlock detected, 57014 = Query cancel/timeout
      if ((error.code === '23503' || error.code === '40P01' || error.message?.includes('deadlock') || error.code === '57014' || !error.code) && attempt < 4) {
        await new Promise(r => setTimeout(r, 300 * attempt + Math.floor(Math.random() * 200)))
        continue
      }
      console.error(`Erro upsert ${table}:`, error)
      break
    }
  }
}

export async function upsertOrders(orders) {
  let deletedSet = new Set()
  try {
    const localDel = JSON.parse(localStorage.getItem('thsm_deleted_order_ids') || '[]')
    localDel.forEach(id => deletedSet.add(Number(id)))
  } catch { }

  const now = Date.now()
  const seen = new Map()
  orders.forEach(o => {
    if (o && o.id != null && !deletedSet.has(Number(o.id))) {
      const idStr = String(o.id)
      const fp = getOrderWriteFingerprint(o)
      const prevWrite = recentOrderWriteMap.get(idStr)
      if (prevWrite && prevWrite.fp === fp && (now - prevWrite.ts) < 5000) {
        return
      }
      recentOrderWriteMap.set(idStr, { fp, ts: now })
      seen.set(o.id, o)
    }
  })
  const list = [...seen.values()]
  if (list.length === 0) return
  const CHUNK = 100
  for (let i = 0; i < list.length; i += CHUNK) {
    const slice = list.slice(i, i + CHUNK)
    const ok = await upsertOrderBatch(slice.map(orderRecord))
    if (ok) slice.forEach(o => removePendingOrder(o.id))
    else slice.forEach(o => queueOrderWrite(o))
  }
  flushPendingOrders()
}

export async function deleteOrder(id) {
  try {
    const numId = Number(id)
    const strId = String(id)
    removePendingOrder(numId)
    removePendingOrder(strId)

    // Store in persistent deleted orders
    try {
      const stored = JSON.parse(localStorage.getItem('thsm_deleted_order_ids') || '[]')
      if (!stored.includes(strId)) stored.push(strId)
      if (!isNaN(numId) && !stored.includes(numId)) stored.push(numId)
      localStorage.setItem('thsm_deleted_order_ids', JSON.stringify(stored))
    } catch { }

    // Record in pedidos_deletados table in DB so all clients and sync know it was deleted
    try {
      if (!isNaN(numId)) {
        await supabase.from('pedidos_deletados').upsert({ id: numId })
      }
    } catch { }

    // Call RPC which deletes from pedidos and financeiro
    try {
      if (!isNaN(numId)) {
        await supabase.rpc('admin_delete_order', { ord_id: numId })
      }
    } catch { }

    // Direct delete guarantee
    try {
      if (!isNaN(numId)) {
        await supabase.from('financeiro').delete().eq('order_id', numId)
        await supabase.from('pedidos').delete().eq('id', numId)
      } else {
        await supabase.from('pedidos').delete().eq('id', strId)
      }
    } catch { }

    return { error: null }
  } catch (e) {
    console.error('Exceção deleteOrder:', e)
    return { error: e }
  }
}

export async function getDeletedOrderIds() {
  try {
    const { data } = await supabase.from('pedidos_deletados').select('id')
    return (data || []).map(r => Number(r.id)).filter(Boolean)
  } catch (e) {
    return []
  }
}

export async function deleteUserByTelefone(telefone) {
  const { data, error } = await supabase.rpc('admin_delete_user', { user_phone: telefone })
  if (error) console.error('Erro deleteUserByTelefone:', error)
  return { error, deletedOrders: data === 'ok' ? 1 : 0 }
}

function fixOrder(row) {
  if (!row) return row
  const raw = row.data && typeof row.data === 'object' ? { ...row.data, user_id: row.user_id, status: row.status } : row
  const rawItems = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.itens) ? raw.itens : []
  const items = rawItems.map(i => ({
    ...i,
    id: i.id != null ? i.id : Math.random(),
    nome: i.nome || i.displayName || 'Item',
    qty: Number(i.qty || i.quantidade || 1),
    preco: Number(i.preco || i.price || 0),
    tipo: i.tipo || 'aprazo'
  }))
  return {
    ...raw,
    items,
    itens: items,
    total: Number(raw.total != null ? raw.total : items.reduce((s, i) => s + i.preco * i.qty, 0))
  }
}

// ---- FINANCIAL ----
export async function getAllFinancial(sinceIso = null) {
  if (sinceIso) {
    try {
      const { data, error } = await supabase.from('financeiro').select('*').gte('updated_at', sinceIso)
      if (!error && Array.isArray(data)) {
        return data.map(f => f.data || f)
      }
    } catch {}
  }
  const data = await paginateAll('financeiro')
  return (data || []).map(f => f.data || f)
}

export async function upsertFinancial(records) {
  await upsertChunked('financeiro', records, r => ({
    id: r.id,
    order_id: r.orderId || r.order_id || null,
    status: r.status || 'pendente',
    data: r
  }))
  // FK race: se um pedido acabou de ser criado, o financeiro pode chegar antes do pedidos.
  // Erros de FK (23503) são tolerados aqui; o effect re-sincroniza quando o pedido existir.
}

export async function deleteFinancialByOrder(orderId) {
  await supabase.rpc('admin_delete_order', { ord_id: orderId })
}

export async function deleteOnlyFinancialByOrder(orderId) {
  const { error } = await supabase.from('financeiro').delete().eq('order_id', orderId)
  if (error) console.error('Erro ao deletar financeiro:', error)
}

// ---- ROTAS ----3
export async function getRotasContatos() {
  const { data } = await supabase.from('rotas_contatos').select('*')
  return data || []
}

// ---- ROTAS EDITS (edições feitas pelo admin que sobrevivem à sincronização do webhook) ----
export async function getAllRotaEdits() {
  const { data } = await supabase.from('rotas_edits').select('*')
  return data || []
}

export async function upsertRotaEdits(records) {
  if (!records || records.length === 0) return
  const seen = new Map()
  records.forEach(r => seen.set(r.id, r))
  const mapped = [...seen.values()].map(r => ({
    id: r.id,
    rota: r.rota || '',
    acao: r.acao || 'adicionar',
    contato: r.contato || {},
    created_at: r.created_at || new Date().toISOString()
  }))
  const { error } = await supabase.from('rotas_edits').upsert(mapped, { onConflict: 'id' })
  if (error) console.error('Erro upsertRotaEdits:', error)
}

export async function deleteRotaEdit(id) {
  const { error } = await supabase.from('rotas_edits').delete().eq('id', id)
  if (error) console.error('Erro deleteRotaEdit:', error)
}

// ---- SYNC CONTATOS -> USUARIOS (upsert all: insert new + update existing nome/cidade/rota) ----
export async function syncContatosToUsuarios(contatos) {
  if (!contatos || contatos.length === 0) return 0

  // Fetch existing users' endereco in one query
  const telefones = contatos.map(ct => {
    const phone = ct.remoteJid?.replace(/@.*/, '').replace(/\D/g, '')
    if (!phone || phone.length < 10) return null
    const normalized = phone.startsWith('55') ? phone : `55${phone}`
    return normalized
  }).filter(Boolean)

  if (telefones.length === 0) return 0

  const { data: existing } = await supabase.from('usuarios').select('telefone, endereco').in('telefone', telefones)
  const existingMap = {}
  if (existing) existing.forEach(u => { existingMap[u.telefone] = u.endereco || {} })

  const batch = contatos.map(ct => {
    const phone = ct.remoteJid?.replace(/@.*/, '').replace(/\D/g, '')
    if (!phone || phone.length < 10) return null
    const normalized = phone.startsWith('55') ? phone : `55${phone}`
    const mergedEndereco = { ...(existingMap[normalized] || {}), cidade: ct.cidade || '', rota: ct.rota || '', origem: existingMap[normalized]?.origem || 'Importado WhatsApp' }
    return {
      telefone: normalized,
      nome: ct.pushName || 'Contato',
      endereco: mergedEndereco
    }
  }).filter(Boolean)

  if (batch.length === 0) return 0

  const { error } = await supabase.from('usuarios').upsert(batch, { onConflict: 'telefone', ignoreDuplicates: false })

  if (error) {
    console.error('Erro syncContatosToUsuarios:', error)
    return 0
  }

  return batch.length
}

// ---- RECONCILIAÇÃO DE PEDIDOS COM USUÁRIOS ----
export async function reconcileOrdersUsers() {
  try {
    // 0. Tentar fast-path via endpoint no servidor
    try {
      const res = await fetch('/api/reconcile-orders')
      if (res.ok) {
        const json = await res.json()
        if (json.success && json.result && !json.result.error) {
          return json.result
        }
      }
    } catch { }

    // 1. Buscar todos os pedidos sem user_id
    const { data: rawOrders } = await supabase.from('pedidos').select('*')
    const allUsers = await getAllUsers()

    // Mapear telefones normalizados para usuários existentes
    const userByPhone = new Map()
    allUsers.forEach(u => {
      const p = normalizePhoneDigits(u.telefone)
      if (p) userByPhone.set(p, u)
    })

    const semUserId = (rawOrders || []).filter(o => !o.user_id)
    if (semUserId.length === 0) {
      return { totalSemId: 0, vinculados: 0, novosUsuarios: 0, pedidosAtualizados: 0 }
    }

    let vinculados = 0
    let novosUsuarios = 0
    let pedidosAtualizados = 0

    // Agrupar pedidos por telefone normalizado
    for (const ord of semUserId) {
      const d = ord.data || {}
      const rawTel = d.customer?.telefone || d.telefone || d.phone || d.whatsapp
      const normTel = normalizePhoneDigits(rawTel)

      if (!normTel) continue

      let user = userByPhone.get(normTel)
      if (!user) {
        // Criar usuário no banco se ainda não existir
        const nomeCliente = d.customer?.nome || d.nome || 'Cliente'
        const enderecoCliente = d.customer?.endereco || d.endereco || {}
        const cpfCliente = d.customer?.cpf || d.cpf || ''

        const newUserPayload = {
          telefone: normTel,
          nome: nomeCliente,
          email: d.customer?.email || d.email || '',
          cpf: cpfCliente,
          endereco: {
            ...enderecoCliente,
            cpf: cpfCliente,
            origem: 'Importado de Pedido'
          }
        }

        const createdUser = await upsertUser(newUserPayload)
        if (createdUser && createdUser.id) {
          user = createdUser
          userByPhone.set(normTel, user)
          novosUsuarios++
        }
      } else {
        vinculados++
      }

      if (user && user.id) {
        // Atualizar pedido no banco com user_id
        const updatedData = {
          ...d,
          user_id: user.id,
          customer: {
            ...(d.customer || {}),
            user_id: user.id
          }
        }

        const { error: errUpdate } = await supabase.from('pedidos').update({
          user_id: user.id,
          data: updatedData
        }).eq('id', ord.id)

        if (!errUpdate) {
          pedidosAtualizados++
        }
      }
    }

    return {
      totalSemId: semUserId.length,
      vinculados,
      novosUsuarios,
      pedidosAtualizados
    }
  } catch (err) {
    console.error('Erro na conciliação de pedidos com usuários:', err)
    return { error: err.message }
  }
}

// ---- LEADS ----
export async function getAllLeads() {
  const { data } = await supabase.from('leads').select('*').order('created_at', { ascending: false })
  return data || []
}

function makeToken() {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 10) + Math.random().toString(36).substring(2, 6)
}

// ---- LOGIN TOKENS ----
export async function generateLoginToken(telefone) {
  const token = makeToken()
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  const { error } = await supabase.from('login_tokens').insert({
    telefone,
    token,
    expires_at: expiresAt
  })
  if (error) { console.error('Erro generateLoginToken:', error); return null }
  return token
}

export async function consumeLoginToken(token) {
  if (!token) return null
  const { data, error } = await supabase.from('login_tokens').select('*').eq('token', token).maybeSingle()
  if (error || !data) return null
  if (data.used) return null
  if (new Date(data.expires_at) < new Date()) return null
  await supabase.from('login_tokens').update({ used: true }).eq('token', token)
  return data.telefone
}
// ---- PRODUCTS ----
export async function getAllProducts() {
  const { data } = await supabase.from('produtos').select('*')
  return data || []
}

// ---- DESPESAS ----
export async function getAllDespesas(sinceIso = null) {
  if (sinceIso) {
    try {
      const { data, error } = await supabase.from('despesas').select('*').gte('updated_at', sinceIso)
      if (!error && Array.isArray(data)) {
        return data.map(f => f.data || f)
      }
    } catch {}
  }
  const data = await paginateAll('despesas')
  return (data || []).map(f => f.data || f)
}

export async function upsertDespesas(records) {
  if (records.length === 0) return
  const seen = new Map()
  records.forEach(r => seen.set(r.id, r))
  const mapped = [...seen.values()].map(r => ({
    id: r.id,
    status: r.status || 'pendente',
    data: r
  }))
  try {
    const { error } = await supabase.from('despesas').upsert(mapped, { onConflict: 'id' })
    if (error) console.error('Erro upsertDespesas:', error)
  } catch (e) {
    console.error('Exceção upsertDespesas:', e)
  }
}

export async function upsertProducts(products) {
  let records = Object.entries(products).map(([id, changes]) => {
    const { variantes, _new, ...rest } = changes
    const rec = {
      id: Number(id),
      nome: rest.nome != null ? String(rest.nome) : '',
      descricao: rest.descricao != null ? String(rest.descricao) : '',
      preco: rest.preco != null ? Number(rest.preco) : 0,
      preco_custo: rest.preco_custo != null && rest.preco_custo !== '' ? Number(rest.preco_custo) : null,
      estoque: rest.estoque != null ? Number(rest.estoque) : 0,
      imagem: rest.imagem != null ? String(rest.imagem) : '',
      categoria: rest.categoria != null ? String(rest.categoria) : '',
      semDevolucao: !!rest.semDevolucao,
      updated_at: new Date().toISOString()
    }
    // Only include variants column if it is explicitly being modified
    if (variantes !== undefined) {
      rec.variantes = variantes || {}
    }
    return rec
  })
  if (records.length === 0) return
  for (let attempt = 1; attempt <= 4; attempt++) {
    const { error } = await supabase.from('produtos').upsert(records, { onConflict: 'id' })
    if (!error) return
    console.error('Erro upsertProducts:', error)
    const msg = error.message || ''
    const m = /Could not find the ['"]([^'"]+)['"] column/.exec(msg) || /column [\'\"]?([^\'\"]+)[\'\"]? does not exist/i.exec(msg) || /column "([^"]+)"/i.exec(msg)
    if (m && attempt < 4) {
      const col = m[1]
      records = records.map(r => { const { [col]: _omit, ...rest } = r; return rest })
      continue
    }
    return
  }
}

export async function deleteProducts(ids) {
  if (!ids || ids.length === 0) return
  const mapped = [...new Set(ids)].map(Number)
  try {
    const { error: err1 } = await supabase.from('produtos').delete().in('id', mapped)
    if (err1) {
      console.warn('Erro deleteProducts fallback para rpc:', err1)
      const { error } = await supabase.rpc('admin_delete_products', { product_ids: mapped })
      if (error) console.error('Erro deleteProducts (rpc):', error)
    }
  } catch (e) {
    console.error('Erro deleteProducts:', e)
  }
}

export async function getOrderById(orderId) {
  if (orderId == null) return null
  try {
    const { data, error } = await supabase.from('pedidos').select('*').eq('id', Number(orderId)).maybeSingle()
    if (error || !data) return null
    return fixOrder(data)
  } catch {
    return null
  }
}

export async function getSyncStatus() {
  try {
    const res = await fetch('/api/sync-version', { cache: 'no-store' })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

export async function syncAllForAdmin(options = {}) {
  const onlyTables = options?.tables ? new Set(options.tables) : null
  const sinceMap = options?.sinceMap || {}
  const need = (name) => !onlyTables || onlyTables.has(name)

  const [orders, financial, users, rotas, products, despesas, rotaEdits, deletedOrderIds] = await Promise.allSettled([
    need('pedidos') ? getAllOrders(sinceMap.pedidos || null) : Promise.resolve(null),
    need('financeiro') ? getAllFinancial(sinceMap.financeiro || null) : Promise.resolve(null),
    need('usuarios') ? getAllUsers(sinceMap.usuarios || null) : Promise.resolve(null),
    need('rotas_contatos') ? getRotasContatos() : Promise.resolve(null),
    need('produtos') ? getAllProducts() : Promise.resolve(null),
    need('despesas') ? getAllDespesas(sinceMap.despesas || null) : Promise.resolve(null),
    need('rotas_edits') ? getAllRotaEdits() : Promise.resolve(null),
    need('pedidos_deletados') ? getDeletedOrderIds() : Promise.resolve(null)
  ])
  return {
    orders: orders.status === 'fulfilled' ? orders.value : null,
    financial: financial.status === 'fulfilled' ? financial.value : null,
    users: users.status === 'fulfilled' ? users.value : null,
    rotas: rotas.status === 'fulfilled' ? rotas.value : null,
    products: products.status === 'fulfilled' ? products.value : null,
    despesas: despesas.status === 'fulfilled' ? despesas.value : null,
    rotaEdits: rotaEdits.status === 'fulfilled' ? rotaEdits.value : null,
    deletedOrderIds: deletedOrderIds.status === 'fulfilled' ? deletedOrderIds.value : null
  }
}

export function formatImageUrl(url) {
  if (!url || typeof url !== 'string') return ''
  const trimmed = url.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('data:')) return trimmed
  if (trimmed.includes('minharota.net/controller/fotos/')) {
    const filename = trimmed.substring(trimmed.lastIndexOf('/') + 1)
    return `/fotos/${filename}`
  }
  return trimmed
}


export async function getAllJornadas() {
  try {
    const { data, error } = await supabase.from('jornadas_entrega').select('*').order('created_at', { ascending: false })
    if (error) {
      console.warn('Erro ao carregar jornadas_entrega:', error)
      return []
    }
    return data || []
  } catch (err) {
    console.warn('Falha na requisição de jornadas_entrega:', err)
    return []
  }
}

export async function upsertJornada(jornada) {
  if (!jornada || !jornada.id) return null
  const payload = {
    ...jornada,
    updated_at: new Date().toISOString()
  }
  try {
    const { data, error } = await supabase.from('jornadas_entrega').upsert(payload, { onConflict: 'id' }).select()
    if (error) {
      console.error('Erro ao salvar jornada:', error)
      return null
    }
    return data
  } catch (err) {
    console.error('Falha de rede ao salvar jornada:', err)
    return null
  }
}

export async function deleteJornada(id) {
  if (!id) return false
  try {
    const { error } = await supabase.from('jornadas_entrega').delete().eq('id', id)
    if (error) {
      console.error('Erro ao deletar jornada:', error)
      return false
    }
    return true
  } catch (err) {
    console.error('Falha ao deletar jornada:', err)
    return false
  }
}
